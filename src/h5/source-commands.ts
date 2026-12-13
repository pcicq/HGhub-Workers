/**
 * H5 视频源命令实现：把 source_* RPC 接到浏览器端插件存储与沙箱。
 * 由 transport.LOCAL_COMMANDS 调用，返回 Promise（invokeCompat 是 async，会自动展开）。
 */
import { createSandbox, type SourceSandbox } from "./source-sandbox";
import { sourceStore, toInstalledSummary, validatePackage, type H5SourcePackage } from "./source-store";

const H5_MEDIA = "/hg";

/** 与 Worker 端同一套解析规则：只接受源广场导入链接 / JSON 地址 */
function parseSourceImportUrl(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  const scheme = /^hghubx(?:-src)?:\/\//i.exec(value);
  if (scheme) {
    try {
      const u = new URL(value);
      value = u.searchParams.get("url") ?? value.slice(scheme[0].length);
    } catch { return null; }
  }
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.origin !== "https://hub.zxsos.codes") return null;
    if (!/^\/s\/[A-Za-z0-9._-]+\.json$/.test(u.pathname)) return null;
    return u.toString();
  } catch { return null; }
}

/** 沙箱实例缓存：同一源 + 同一当前线路只初始化一次（切换线路后需重建，baseUrl 才会更新） */
const sandboxes = new Map<string, Promise<SourceSandbox>>();

/** 读取 Worker 保存的当前线路；不复用 invokeCompat，避免与业务调用互相递归 */
async function currentLineBase(): Promise<string> {
  try {
    const res = await fetch(`${H5_MEDIA}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ cmd: "line_state", args: {} }),
    });
    if (!res.ok) return "";
    const payload = await res.json() as { data?: { base?: unknown } };
    const base = payload.data?.base;
    if (typeof base !== "string" || !/^https?:\/\//i.test(base)) return "";
    const parsed = new URL(base);
    if (parsed.username || parsed.password || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) return "";
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "";
  }
}

function getSandbox(pkg: H5SourcePackage, lineBase: string): Promise<SourceSandbox> {
  const key = `${String(pkg.manifest.id)}@${lineBase || "default"}`;
  let p = sandboxes.get(key);
  if (!p) {
    p = createSandbox(pkg, lineBase).catch((err) => {
      sandboxes.delete(key);
      throw err;
    });
    sandboxes.set(key, p);
  }
  return p;
}

function snapshot() {
  return {
    activeSourceId: sourceStore.getActiveId(),
    allowUntrusted: true, // H5 沙箱已隔离，允许自签名源
    sources: sourceStore.list().map(toInstalledSummary),
  };
}

/** 首次启动默认订阅的源。内置同源副本，避免 Worker 出口被源广场 403 时订阅失败。 */
// 用户指定的黄果源提供 discoverMirrors，能从 publishOrigins（gitlab README）解析出当前可用线路；
// 旧版固定 4 条线路里的 afy3/yya4 已失效。主域名 huangguoai.com 的 307 由 baseUrl 跟随当前镜像线路绕开。
const DEFAULT_SOURCE_PATH = "/huangguo-default.json";
const DEFAULT_SOURCE_ID = "com.hghubx.huangguo";
const LEGACY_DEFAULT_ID = "com.hghubx.hongguo-redfruit";
// 换源必须同时换 key，否则已装旧源的用户会被 done 标记挡住，永远切不过来
const DEFAULT_DONE_KEY = "hghub_h5_default_source_v4";
let defaultTask: Promise<void> | null = null;
let lastDefaultFailAt = 0;

function markDefaultDone(): void {
  try { localStorage.setItem(DEFAULT_DONE_KEY, "done"); } catch { /* 隐私模式忽略 */ }
}

/** 从同源静态副本读取默认源包：不依赖源广场可用性 */
async function fetchBundledPackage(): Promise<H5SourcePackage> {
  const res = await fetch(DEFAULT_SOURCE_PATH, { credentials: "same-origin" });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(data.error || `HTTP ${res.status}`));
  if (!validatePackage(data)) throw new Error("内置默认源包结构不合法");
  return { ...data, importedAt: Date.now() };
}

/** 无源或只有旧默认源时导入新源；失败冷却 60 秒，避免 source_state 频繁调用反复拉包 */
async function ensureDefaultSource(): Promise<void> {
  try { if (localStorage.getItem(DEFAULT_DONE_KEY) === "done") return; } catch { /* 隐私模式忽略 */ }
  const installed = sourceStore.list();
  // 已装新源，或用户自己装了其它源 → 不覆盖用户选择
  if (installed.some((p) => String(p.manifest.id) === DEFAULT_SOURCE_ID)) { markDefaultDone(); return; }
  if (installed.some((p) => String(p.manifest.id) !== LEGACY_DEFAULT_ID)) { markDefaultDone(); return; }
  if (Date.now() - lastDefaultFailAt < 60_000) return;
  if (defaultTask) return defaultTask;
  defaultTask = (async () => {
    try {
      const pkg = await fetchBundledPackage();
      sourceStore.add(pkg);
      sourceStore.remove(LEGACY_DEFAULT_ID); // 替换旧默认源，避免两个源并存
      sourceStore.setActiveId(String(pkg.manifest.id));
      markDefaultDone();
    } catch (error) {
      lastDefaultFailAt = Date.now();
      console.warn("[H5] 默认视频源订阅失败：", error);
    } finally {
      defaultTask = null;
    }
  })();
  return defaultTask;
}

/** 从源广场 URL 拉取并校验源包 */
export async function fetchPackage(url: string): Promise<H5SourcePackage> {
  const parsed = parseSourceImportUrl(url);
  if (!parsed) throw new Error("不是合法的源广场导入地址（支持 hghubx://import?url=... 或 hub.zxsos.codes/s/*.json）");
  const res = await fetch(`${H5_MEDIA}/source?url=${encodeURIComponent(parsed)}`, {
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(data.error || `HTTP ${res.status}`));
  if (!validatePackage(data)) throw new Error("源包结构不合法（需要 schemaVersion/manifest/code）");
  return { ...data, importedAt: Date.now() };
}

export const sourceCommands: Record<string, (args: Record<string, any>) => Promise<unknown>> = {
  async source_state() {
    await ensureDefaultSource();
    return snapshot();
  },

  /** 导入源包：input 是 JSON 字符串或 hghubx://import 链接 */
  async source_import(args) {
    const input = typeof args.input === "string" ? args.input : "";
    let pkg: H5SourcePackage;
    if (/^https?:\/\//i.test(input) || /^hghubx/i.test(input)) {
      pkg = await fetchPackage(input);
    } else {
      let value: unknown;
      try { value = JSON.parse(input); } catch { throw new Error("导入内容不是合法 JSON"); }
      if (!validatePackage(value)) throw new Error("不是合法的 HGhubX 视频源包");
      pkg = { ...value, importedAt: Date.now() };
    }
    sourceStore.add(pkg);
    if (args.activate !== false) sourceStore.setActiveId(String(pkg.manifest.id));
    return snapshot();
  },

  /** 预演导入：返回预览信息，不写入 */
  async source_resolve_import(args) {
    const input = typeof args.input === "string" ? args.input : "";
    const pkg = /^https?:\/\//i.test(input) || /^hghubx/i.test(input)
      ? await fetchPackage(input)
      : (() => {
          let v: unknown;
          try { v = JSON.parse(input); } catch { throw new Error("导入内容不是合法 JSON"); }
          if (!validatePackage(v)) throw new Error("不是合法的视频源包");
          return { ...v, importedAt: Date.now() };
        })();
    const m = pkg.manifest as Record<string, any>;
    return {
      kind: "imported",
      summary: {
        id: String(m.id), name: String(m.name), version: String(m.version || "1.0.0"),
        description: String(m.description || ""), author: String(m.author || ""),
        apiVersion: String(m.apiVersion || "1"), runtimeKind: String(m.runtime?.kind || "quickjs"),
        origins: Array.isArray(m.network?.origins) ? m.network.origins : [],
        capabilities: m.capabilities ?? {}, updateUrls: [],
        signature: m.signature ?? { status: "self_signed", keyId: "", fingerprint: "" },
        installedAt: Date.now(), active: false,
      },
    };
  },

  async source_activate(args) {
    const id = String(args.id ?? "");
    if (!sourceStore.get(id)) throw new Error("源不存在");
    sourceStore.setActiveId(id);
    return snapshot();
  },

  async source_remove(args) {
    const id = String(args.id ?? "");
    sandboxes.get(id)?.then((s) => s.destroy()).catch(() => {});
    sandboxes.delete(id);
    sourceStore.remove(id);
    return snapshot();
  },

  async source_remove_many(args) {
    const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
    for (const id of ids) {
      sandboxes.get(id)?.then((s) => s.destroy()).catch(() => {});
      sandboxes.delete(id);
      sourceStore.remove(id);
    }
    return snapshot();
  },

  /** 测试源：调插件 init()，再调 home(page=1) 看能否返回条目 */
  async source_test(args) {
    const id = String(args.id ?? "");
    const pkg = sourceStore.get(id);
    if (!pkg) throw new Error("源不存在");
    const started = Date.now();
    try {
      const sandbox = await getSandbox(pkg, await currentLineBase());
      await sandbox.invoke("init", {});
      const res = await sandbox.invoke<{ items?: unknown[] }>("home", { page: 1, size: 1 });
      const items = Array.isArray(res?.items) ? res.items : [];
      return {
        ok: true, ms: Date.now() - started, method: "home", itemCount: items.length,
        sampleTitle: null, error: null,
      };
    } catch (error) {
      return {
        ok: false, ms: Date.now() - started, method: "home", itemCount: 0,
        sampleTitle: null, error: error instanceof Error ? error.message : String(error),
      };
    }
  },

  async source_check_update() {
    return { updated: false, fromVersion: "", toVersion: "", summary: null };
  },

  async source_rollback() {
    throw new Error("H5 渠道不支持版本回滚（仅保留当前导入版本）");
  },

  async source_set_allow_untrusted(args) {
    // H5 沙箱已隔离，固定允许自签名源；接受参数但不改变行为
    return snapshot();
  },

  async source_create_share_link() {
    throw new Error("H5 渠道不支持生成分享链接，请从源广场复制一键导入链接");
  },

  async source_cookie_list_all() {
    return [];
  },

  async source_cookie_status() {
    return { cookieCount: 0, manualCount: 0, clearanceCount: 0, hasClearance: false, hasLearnedUa: false, preferBrowser: false, updatedAt: null, origins: [] };
  },

  async source_take_deep_link() {
    return null;
  },

  async source_lan_push_status() {
    return { active: false };
  },
};

/** 供业务层调用插件（home/search/detail/playback 等） */
export async function invokeSource(method: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const id = sourceStore.getActiveId();
  if (!id) throw new Error("尚未导入并激活视频源");
  const pkg = sourceStore.get(id);
  if (!pkg) throw new Error("已激活的视频源不存在");
  // 对齐上游 runtime.rs：host.info.baseUrl 取当前线路，切线路后沙箱按 baseUrl 重建
  const lineBase = await currentLineBase();
  const sandbox = await getSandbox(pkg, lineBase);
  return sandbox.invoke(method, args);
}
