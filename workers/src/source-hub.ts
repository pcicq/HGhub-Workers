// 源广场 JSON 中转：浏览器跨域拿不到 hub.zxsos.codes 的 CORS 头，由 Worker 同源代取。
// 只放行固定域名 + 固定路径形态，限制体积，避免把 Worker 变成任意 URL 代理。
import { allowedBases, fetchGuarded, json, parseTarget, readLine, type Env } from "./policy";

const HUB_ORIGIN = "https://hub.zxsos.codes";
const MAX_BYTES = 256 * 1024;

/** 解析 hghubx://import?url=... 与直接 JSON 地址，返回源广场内合法的 JSON URL。 */
export function parseSourceImportUrl(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  // 自定义协议：hghubx://import?url=<encoded> 或 hghubx-src://<encoded>
  const scheme = /^hghubx(?:-src)?:\/\//i.exec(value);
  if (scheme) {
    try {
      const u = new URL(value);
      const embedded = u.searchParams.get("url");
      if (embedded) value = embedded;
      else value = value.slice(scheme[0].length);
    } catch {
      return null;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.origin !== HUB_ORIGIN) return null;
  // 只允许 /s/<id>.json，避免代理任意路径
  if (!/^\/s\/[A-Za-z0-9._-]+\.json$/.test(parsed.pathname)) return null;
  if (parsed.username || parsed.password || parsed.hash) return null;
  return parsed.toString();
}

/** GET /hg/source?url=<源广场 JSON 地址>：返回原样 JSON，带短缓存。 */
export async function fetchSourcePackage(rawUrl: string): Promise<Response> {
  const target = parseSourceImportUrl(rawUrl);
  if (!target) return json({ error: "不是合法的源广场导入地址（仅支持 hub.zxsos.codes/s/*.json）" }, 400);

  let response: Response;
  try {
    response = await fetchGuarded(target, {
      headers: { Accept: "application/json" },
      cf: { cacheTtl: 300, cacheEverything: true },
    } as RequestInit);
  } catch (error) {
    return json({ error: `拉取源失败：${error instanceof Error ? error.message : String(error)}` }, 502);
  }
  if (!response.ok) return json({ error: `源广场返回 HTTP ${response.status}` }, 502);

  const declared = response.headers.get("content-length");
  if (declared && Number(declared) > MAX_BYTES) return json({ error: "源文件过大" }, 413);

  const buf = await response.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) return json({ error: "源文件过大" }, 413);

  // 结构校验：必须是上游 source 包（schemaVersion + manifest + code）
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>;
  } catch {
    return json({ error: "源文件不是合法 JSON" }, 502);
  }
  if (value.schemaVersion !== 1 || !value.manifest || typeof value.code !== "string") {
    return json({ error: "源文件不是合法的 HGhubX 视频源包" }, 502);
  }

  return new Response(buf, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}

/** 插件 fetchAsync 参数 */
export type SourceFetchReq = {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** 源包声明的 origins 白名单，URL 必须属于其中之一 */
  origins?: string[];
};

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** POST /hg/source/fetch：插件的 host.fetchAsync/fetch 走这里，按源包 origins 白名单 + SSRF 防护放行。 */
export async function proxySourceFetch(request: Request, env?: Env): Promise<Response> {
  let req: SourceFetchReq;
  try {
    req = await request.json() as SourceFetchReq;
  } catch {
    return json({ error: "请求不是合法 JSON" }, 400);
  }
  if (!req || typeof req.url !== "string" || !req.url) return json({ error: "缺少 url" }, 400);

  const method = (req.method ?? "GET").toUpperCase();
  if (!["GET", "POST"].includes(method)) return json({ error: "不支持的请求方法" }, 400);

  // 目标必须属于源包声明的 origin；解析前先做 SSRF 防护
  let target: URL;
  try {
    parseTarget(req.url);
    target = new URL(req.url);
  } catch (error) {
    return json({ error: `目标地址被拒绝：${error instanceof Error ? error.message : String(error)}` }, 400);
  }
  const origins = Array.isArray(req.origins) ? req.origins : [];
  if (!origins.length && !env) return json({ error: "源包未声明可信 origin" }, 403);
  // 对齐上游 runtime.rs:4929-4951：allowed_origins 还包含 trusted mirrors 与 active_line。
  // 服务端用密封 Cookie 读取当前线路、加上固定线路作为兜底，避免浏览器端漏传线路时源整体 403。
  let serverOrigins: string[] = [];
  if (env) {
    try {
      const line = await readLine(request, env);
      serverOrigins = [...allowedBases(env), line.base].filter((v): v is string => Boolean(v));
    } catch { serverOrigins = allowedBases(env); }
  }
  const allowed = [...origins, ...serverOrigins].some((o) => {
    try {
      const base = new URL(o);
      return base.protocol === target.protocol && base.host === target.host
        && (target.pathname === "/" || target.pathname.startsWith(base.pathname.replace(/\/$/, "")));
    } catch { return false; }
  });
  if (!allowed) return json({ error: `目标 origin 不在源包白名单：${target.origin}` }, 403);

  // 只转发安全的请求头，剔除可能伪造身份的敏感头（cookie/authorization 一律不发）。
  // 上游 runtime.rs:1974-1985 会把插件 headers 全量透传；H5 之前漏了 x-hg-*，
  // 导致黄果源的 X-HG-Public-JSON: 1 请求头被吞，服务器不返回公开 JSON，源误入加密握手。
  const headers = new Headers({ Accept: "application/json, text/html, */*" });
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    if (!/^(accept|accept-language|content-type|referer|user-agent|x-requested-with|origin|x-hg-[a-z0-9-]+)$/i.test(k)) continue;
    headers.set(k, String(v).slice(0, 500));
  }
  if (!headers.has("user-agent")) {
    headers.set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36");
  }

  const timeoutMs = Math.min(30_000, Math.max(1000, Number(req.timeoutMs) || 15_000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchGuarded(req.url, {
      method,
      headers,
      body: method === "POST" && typeof req.body === "string" ? req.body : undefined,
      signal: controller.signal,
    });
  } catch (error) {
    return json({ error: `上游请求失败：${error instanceof Error ? error.message : String(error)}` }, 502);
  } finally {
    clearTimeout(timer);
  }

  const buf = await response.arrayBuffer();
  if (buf.byteLength > MAX_RESPONSE_BYTES) return json({ error: "上游响应过大" }, 413);
  const text = new TextDecoder().decode(buf);
  // 插件靠 x-hg-public-json 判断走公开 JSON 还是加密握手，必须把这类头透传回去
  const responseHeaders: Record<string, string> = {};
  for (const [key, value] of response.headers.entries()) {
    if (/^(content-type|x-hg-[a-z0-9-]+|etag|last-modified|cache-control)$/i.test(key)) responseHeaders[key] = value;
  }
  return json({ ok: response.ok, status: response.status, text, headers: responseHeaders });
}
