/**
 * 源插件运行时（Web Worker + QuickJS WASM）。
 *
 * 上游 HGhubX 用 Rust + rquickjs 执行源插件，host primitive 由 Rust 同步注入。
 * H5 用 quickjs-emscripten（同为 QuickJS 引擎）在 Worker 内执行插件 code，
 * host 用真正的 JS 函数同步注入——不再是 iframe + postMessage 模拟层。
 *
 * 为什么必须在 Worker：插件的 host.fetch 是同步阻塞契约（直接读 resp.status/text），
 * 浏览器主线程禁止同步 XHR；Worker 内同步 XHR 可用，满足契约。
 */
import { getQuickJS, type QuickJSContext, type QuickJSWASMModule } from "quickjs-emscripten";
import { runCrypto, sha256Hex, md5Hex, randomBytes, base64Encode, base64Decode } from "./source-crypto-core";

type InitMsg = {
  type: "init";
  code: string;
  info: Record<string, unknown>;
  origins: string[];
  storage: Record<string, string>;
};
type InvokeMsg = { type: "invoke"; id: number; method: string; args: Record<string, unknown> };
type StorageMsg = { type: "storage"; op: "set" | "remove"; key: string; value?: string };
type Msg = InitMsg | InvokeMsg | StorageMsg;

let wasm: QuickJSWASMModule | null = null;
let ctx: QuickJSContext | null = null;
let moduleHandle: ReturnType<QuickJSContext["newObject"]> | null = null;
let methodNames: string[] = [];
const memStore = new Map<string, string>();
let origins: string[] = [];

/** Worker 内同步 XHR：打同源网关（SSRF 白名单 / Cookie 由 Worker 侧负责）。 */
function syncFetch(req: Record<string, any>): Record<string, unknown> {
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/hg/source/fetch", false);
  xhr.setRequestHeader("Content-Type", "application/json");
  try {
    xhr.send(JSON.stringify({
      url: req.url,
      method: req.method,
      headers: req.headers,
      body: req.body,
      timeoutMs: req.timeoutMs,
      origins,
    }));
  } catch (err) {
    return { ok: false, status: 0, text: "", headers: {}, error: String(err) };
  }
  let data: Record<string, any> = {};
  try { data = JSON.parse(xhr.responseText || "{}"); } catch { /* 忽略 */ }
  return {
    ok: typeof data.ok === "boolean" ? data.ok : xhr.status >= 200 && xhr.status < 300,
    status: typeof data.status === "number" ? data.status : xhr.status,
    // 补齐 SDK HostFetchResponse 字段：H5 网关不管理 Cookie，留空但保持形状完整
    url: typeof data.url === "string" ? data.url : String(req.url ?? ""),
    cookies: data.cookies && typeof data.cookies === "object" ? data.cookies : {},
    cookieHeader: typeof data.cookieHeader === "string" ? data.cookieHeader : "",
    text: typeof data.text === "string" ? data.text : (xhr.responseText || ""),
    headers: data.headers || {},
    ...(data.error ? { error: String(data.error) } : {}),
  };
}

/** 根据单段选择器构造元素正则：捕获组 1=标签名，2=内部 HTML。 */
function selectorRegex(seg: string): RegExp {
  const m = /^([a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)((?:\[[^\]]*\])*)?$/.exec(seg.trim());
  if (!m) return /(?!)/;
  const tag = m[1] || "[\\w-]+";
  let attrs = "";
  for (const token of m[2].match(/[.#][\w-]+/g) ?? []) {
    const v = token.slice(1);
    if (token[0] === "#") attrs += `\\s[^>]*\\bid\\s*=\\s*["']${v}["']`;
    else attrs += `\\s[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${v}\\b[^"']*["']`;
  }
  for (const attr of m[3]?.match(/\[[^\]]*\]/g) ?? []) {
    const am = /^\[([\w:-]+)(?:\s*=\s*["']?([^\]"']*)["']?)?\]$/.exec(attr);
    if (!am) continue;
    const escaped = (am[2] ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    attrs += am[2] === undefined
      ? `\\s[^>]*\\b${am[1]}\\b`
      : `\\s[^>]*\\b${am[1]}\\s*=\\s*["']?${escaped}["']?`;
  }
  return new RegExp(`<(${tag})\\b${attrs}[^>]*>([\\s\\S]*?)<\\/\\1>`, "ig");
}

function parseAttrs(open: string): Record<string, string> {
  const out: Record<string, string> = {};
  const ar = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(["'])(.*?)\2/g;
  let am: RegExpExecArray | null;
  while ((am = ar.exec(open)) !== null) out[am[1]] = am[3];
  return out;
}

/**
 * 简易 HTML 查询 shim（Worker 无 DOMParser）。
 * 支持空格分隔的后代选择器，每段支持 tag / .class / #id / [attr] / [attr=value] 组合，
 * 例如 `section.hg-search-hot a.hg-search-hot__item`（页面解析型源常用）。
 * 逐段在父节点内部查找，避免反向引用只能匹配最外层元素的问题。
 */
function htmlQuery(html: string, selector: string): Array<Record<string, string>> {
  const segs = String(selector ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!segs.length) return [];
  type Node = { html: string; open: string };
  let scope: Node[] = [{ html: String(html ?? ""), open: "" }];
  for (const seg of segs) {
    const re = selectorRegex(seg);
    const next: Node[] = [];
    for (const parent of scope) {
      let m: RegExpExecArray | null;
      let guard = 0;
      while ((m = re.exec(parent.html)) !== null && guard++ < 5000) {
        next.push({ html: m[2] || "", open: m[0].slice(0, m[0].indexOf(">") + 1) });
      }
    }
    scope = next;
    if (!scope.length) break;
  }
  return scope.map((el) => {
    const attrs = parseAttrs(el.open);
    return {
      text: el.html.replace(/<[^>]*>/g, "").trim(),
      html: el.html,
      href: attrs.href ?? "",
      src: attrs.src ?? "",
      attrs: JSON.stringify(attrs),
    };
  });
}

/** 把 JS 值同步写入 QuickJS context（递归，支持对象/数组/基本类型）。 */
function toHandle(c: QuickJSContext, value: unknown): ReturnType<QuickJSContext["newObject"]> {
  if (value === null || value === undefined) return c.null;
  if (typeof value === "boolean") return value ? c.true : c.false;
  if (typeof value === "number") return c.newNumber(value);
  if (typeof value === "string") return c.newString(value);
  if (Array.isArray(value)) {
    const arr = c.newArray();
    value.forEach((v, i) => {
      const h = toHandle(c, v);
      c.setProp(arr, i, h);
      h.dispose();
    });
    return arr;
  }
  const obj = c.newObject();
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const h = toHandle(c, v);
    c.setProp(obj, k, h);
    h.dispose();
  }
  return obj;
}

/** 把 QuickJS 值读成 JS 值（递归）。 */
function fromHandle(c: QuickJSContext, h: any): unknown {
  const t = c.typeof(h);
  if (t === "string") return c.getString(h);
  if (t === "number") return c.getNumber(h);
  if (t === "boolean") return c.dump(h) as boolean;
  if (t === "undefined" || t === "null") return null;
  if (t === "object" || t === "array") {
    const parsed = c.dump(h);
    return parsed;
  }
  return c.dump(h);
}

/**
 * host.fetchAsync 的同步 thenable 包装（在 QuickJS 内 eval，紧跟 injectHost 之后）。
 *
 * 上游部分源（已用真实 com.hghubx.rouvideo 源码验证）用 `fetchAsync(...).then(...)`
 * 回调链，完全不使用 async/await。H5 网关是同步 XHR，结果在调用瞬间已就绪，因此用
 * 「同步 thenable」替代真正的 Promise：.then() 立即执行回调并支持嵌套链 / .catch / .finally，
 * 不需要 quickjs-emscripten 缺失的 executePendingJobs / microtask 驱动。
 *
 * __hgUnwrap 供 invokePlugin 把插件返回的 thenable 展平成真实数据（含 rejected 传播）。
 */
const THENABLE_SHIM = `
globalThis.__makeThenable = function(state, value) {
  var t = {
    __hgThenable: true,
    __hgState: state,
    then: function(ok, fail) {
      if (state === 'ok') {
        if (typeof ok !== 'function') return t;
        try {
          var v = ok(value);
          return (v && v.__hgThenable) ? v : globalThis.__makeThenable('ok', v);
        } catch (e) {
          if (typeof fail === 'function') {
            try { var v2 = fail(e); return (v2 && v2.__hgThenable) ? v2 : globalThis.__makeThenable('ok', v2); }
            catch (e2) { return globalThis.__makeThenable('err', e2); }
          }
          return globalThis.__makeThenable('err', e);
        }
      }
      if (typeof fail === 'function') {
        try { var v3 = fail(value); return (v3 && v3.__hgThenable) ? v3 : globalThis.__makeThenable('ok', v3); }
        catch (e3) { return globalThis.__makeThenable('err', e3); }
      }
      return t;
    },
    catch: function(fail) {
      if (state === 'err' && typeof fail === 'function') {
        try { var v = fail(value); return (v && v.__hgThenable) ? v : globalThis.__makeThenable('ok', v); }
        catch (e) { return globalThis.__makeThenable('err', e); }
      }
      return t;
    },
    finally: function(fn) { if (typeof fn === 'function') fn(); return t; }
  };
  if (state === 'ok') t.__hgValue = value; else t.__hgError = value;
  return t;
};
globalThis.__hgUnwrap = function(v) {
  var guard = 0;
  while (v && v.__hgThenable === true && guard++ < 200) {
    if (v.__hgState === 'err') throw v.__hgError;
    v = v.__hgValue;
  }
  return v;
};
host.fetchAsync = function(req) { return globalThis.__makeThenable('ok', host.__fetchAsyncRaw(req)); };
`;

function injectHost(c: QuickJSContext, info: Record<string, unknown>): void {
  const host = c.newObject();

  // host.info（含 baseUrl / origins / publishOrigins）
  const infoH = toHandle(c, info);
  c.setProp(host, "info", infoH);
  infoH.dispose();

  // host.auth：H5 无上游账号系统，token 恒为 null（SDK 契约要求字段存在）
  const auth = c.newObject();
  c.setProp(auth, "token", c.null);
  c.setProp(host, "auth", auth);

  // fetch：同步网关调用，返回带 status/ok/text/headers 的对象（同步风格源用）
  const fetchFn = c.newFunction("fetch", (argH: any) => {
    const req = fromHandle(c, argH) as Record<string, any>;
    return toHandle(c, syncFetch(req));
  });
  c.setProp(host, "fetch", fetchFn);
  // fetchAsync 底层同步取结果：H5 的 /hg/source/fetch 是同步 XHR，调用瞬间数据已就绪。
  // 由 THENABLE_SHIM 把返回值包装成「同步 thenable」，支持插件 fetchAsync(...).then(...)
  // 回调链，避开 quickjs-emscripten 没有 executePendingJobs 的限制。
  const fetchAsyncRawFn = c.newFunction("__fetchAsyncRaw", (argH: any) => {
    const req = fromHandle(c, argH) as Record<string, any>;
    return toHandle(c, syncFetch(req));
  });
  c.setProp(host, "__fetchAsyncRaw", fetchAsyncRawFn);

  // browserFetch：H5 无真实浏览器自动化能力，明确报错
  const browserFetchFn = c.newFunction("browserFetch", () => {
    throw new Error("H5 运行时不支持 browserFetch（需要真实浏览器过检），请换用 HTTP 模式源");
  });
  c.setProp(host, "browserFetch", browserFetchFn);

  // htmlQuery：同步正则 shim
  const htmlQueryFn = c.newFunction("htmlQuery", (htmlH: any, selH: any) => {
    const nodes = htmlQuery(c.getString(htmlH), c.getString(selH));
    return toHandle(c, nodes);
  });
  c.setProp(host, "htmlQuery", htmlQueryFn);

  // crypto：纯 JS 同步计算（noble），对齐上游 runtime.rs 契约
  const crypto = c.newObject();
  const defSync = (name: string, fn: (...args: any[]) => unknown) => {
    const f = c.newFunction(name, (...argsH: any[]) => {
      const args = argsH.map((h) => fromHandle(c, h));
      const result = fn(...args);
      return toHandle(c, result);
    });
    c.setProp(crypto, name, f);
  };
  defSync("sha256Hex", (s) => sha256Hex(String(s ?? "")));
  defSync("md5Hex", (s) => md5Hex(String(s ?? "")));
  defSync("sha1Hex", (s) => (runCrypto({ op: "sha1Hex", text: String(s ?? "") }) as any).hex);
  defSync("sha384Hex", (s) => (runCrypto({ op: "sha384Hex", text: String(s ?? "") }) as any).hex);
  defSync("sha512Hex", (s) => (runCrypto({ op: "sha512Hex", text: String(s ?? "") }) as any).hex);
  defSync("randomBytes", (n) => runCrypto({ op: "randomBytes", len: Number(n) || 16 }));
  defSync("base64Encode", (s) => base64Encode(String(s ?? "")));
  // SDK 契约（sdk/source-plugin/v1/index.d.ts）：base64Decode 直接返回解码后的 UTF-8 字符串。
  // 旧 iframe 沙箱也是取 .text 后回传；这里必须一致，否则黄果源 JSON.parse(dec.plaintextUtf8)
  // 之后的 host.crypto.base64Decode(inner.body) 会拿到对象，整条播放链崩溃。
  defSync("base64Decode", (s) => base64Decode(String(s ?? "")));
  /** 对象参数 op：对齐上游 raw.crypto(assign({}, opts, {op})) */
  const opOpts = (name: string) => defSync(name, (opts) =>
    runCrypto({ ...((opts && typeof opts === "object" ? opts : {}) as object), op: name }));
  /** 位置参数 op：对齐上游 cryptoBytes(name, String(arg))，返回 runCrypto 的整对象 */
  const opArg = (name: string, field: string) => defSync(name, (v) => runCrypto({ [field]: v, op: name }));
  /** 位置参数 op + 从结果对象取单字段：SDK 里这些返回 string / Uint8Array，不是对象。 */
  const opArgField = (name: string, field: string, resultField: string) =>
    defSync(name, (v) => (runCrypto({ [field]: v, op: name }) as any)[resultField]);
  // SDK: base64DecodeBytes/hexDecodeBytes/utf8ToBytes 返回 Uint8Array（QuickJS 用 number[] 承载，
  // 长度与下标访问与 Uint8Array 一致）；hexEncodeBytes/bytesToUtf8/base64ToHex/utf8ToHex/hexToUtf8
  // 返回 string；hashHex 返回 hex string。形状不对会让插件 .slice/.length 报 "not a function"。
  const opOptsField = (name: string, field: string) => defSync(name, (opts) =>
    (runCrypto({ ...((opts && typeof opts === "object" ? opts : {}) as object), op: name }) as any)[field]);
  opArgField("base64DecodeBytes", "b64", "bytes");
  opArgField("hexDecodeBytes", "hex", "bytes");
  opArgField("utf8ToBytes", "text", "bytes");
  opOpts("base64EncodeBytes");
  opOptsField("hexEncodeBytes", "hex");
  opOptsField("bytesToUtf8", "text");
  opArgField("base64ToHex", "b64", "hex");
  opArg("hexToBase64", "hex");
  opArgField("utf8ToHex", "text", "hex");
  opArgField("hexToUtf8", "hex", "text");
  opOpts("hash");
  defSync("hashHex", (alg, data) => {
    const out = typeof data === "string"
      ? runCrypto({ op: "hashHex", alg, text: data })
      : runCrypto({ ...((data && typeof data === "object" ? data : {}) as object), op: "hashHex", alg });
    return (out as any).hex;
  });
  for (const name of ["hmac", "hmacSha256", "hmacSha1", "hmacSha512", "hmacMd5", "pbkdf2", "hkdf"]) opOpts(name);
  defSync("ecdhP256Create", () => runCrypto({ op: "ecdhP256Create" }));
  // ecdhP256Derive 返回 string[]（不是 {keysB64}）。runCrypto 内部用 {keysB64} 传递，
  // 与 worker HTTP 端点保持一致；注入插件时必须拆包成数组，黄果源用
  // const [reqKey, resKey] = host.crypto.ecdhP256Derive(...) 解构。
  defSync("ecdhP256Derive", (handle, peerPubB64Url, saltB64Url, infos) => {
    const out = runCrypto({ op: "ecdhP256Derive", handle, peerPubB64Url, saltB64Url, infos });
    return (out as { keysB64: string[] }).keysB64;
  });
  for (const name of [
    "aes256GcmEncrypt", "aes256GcmDecrypt", "aesGcmEncrypt", "aesGcmDecrypt",
    "aesCbcEncrypt", "aesCbcDecrypt", "aesEcbEncrypt", "aesEcbDecrypt",
    "aesCtrEncrypt", "aesCtrDecrypt",
  ]) opOpts(name);
  // 压缩类在浏览器同步环境无可用实现；注入明确报错函数，避免插件拿到 undefined
  // 时只报 "not a function" 而无法定位缺哪个方法。
  for (const name of [
    "gzipCompress", "gzip", "gzipDecompress", "gunzip", "zlibDeflate", "zlibInflate",
    "deflateRaw", "inflateRaw",
  ]) {
    const f = c.newFunction(name, () => { throw new Error(`H5 运行时暂不支持 crypto.${name}`); });
    c.setProp(crypto, name, f);
  }
  c.setProp(host, "crypto", crypto);

  // storage：Worker 内存 Map 同步命中，变更 postMessage 给主线程持久化
  const storage = c.newObject();
  const getFn = c.newFunction("get", (kH: any) => {
    const k = c.getString(kH);
    return memStore.has(k) ? c.newString(memStore.get(k)!) : c.null;
  });
  const setFn = c.newFunction("set", (kH: any, vH: any) => {
    const k = c.getString(kH);
    const v = c.typeof(vH) === "string" ? c.getString(vH) : String(c.dump(vH));
    memStore.set(k, v);
    self.postMessage({ type: "storage", op: "set", key: k, value: v });
    return c.undefined;
  });
  const removeFn = c.newFunction("remove", (kH: any) => {
    const k = c.getString(kH);
    memStore.delete(k);
    self.postMessage({ type: "storage", op: "remove", key: k });
    return c.undefined;
  });
  c.setProp(storage, "get", getFn);
  c.setProp(storage, "set", setFn);
  c.setProp(storage, "remove", removeFn);
  c.setProp(host, "storage", storage);

  c.setProp(c.global, "host", host);
}

async function initPlugin(msg: InitMsg): Promise<void> {
  if (!wasm) wasm = await getQuickJS();
  if (ctx) {
    ctx.dispose();
    ctx = null;
  }
  ctx = wasm.newContext();
  const c = ctx;
  origins = Array.isArray(msg.origins) ? msg.origins.map(String) : [];
  memStore.clear();
  for (const [k, v] of Object.entries(msg.storage || {})) memStore.set(k, String(v));

  injectHost(c, msg.info);

  const shimR = c.evalCode(THENABLE_SHIM, "thenable-shim.js");
  if (shimR.error) {
    const err = c.dump(shimR.error);
    shimR.error.dispose();
    throw new Error(`Promise shim 注入失败: ${JSON.stringify(err)}`);
  }
  shimR.value.dispose();

  const moduleObj = c.newObject();
  const exportsObj = c.newObject();
  c.setProp(moduleObj, "exports", exportsObj);
  c.setProp(c.global, "module", moduleObj);
  c.setProp(c.global, "exports", exportsObj);
  // 常见全局 shim
  const noop = c.newFunction("setTimeout", () => c.newNumber(0));
  c.setProp(c.global, "setTimeout", noop);
  const clearNoop = c.newFunction("clearTimeout", () => c.undefined);
  c.setProp(c.global, "clearTimeout", clearNoop);
  const consoleObj = c.newObject();
  const logFn = c.newFunction("log", (...args: any[]) => {
    // eslint-disable-next-line no-console
    console.log("[source]", ...args.map((h) => c.dump(h)));
    return c.undefined;
  });
  c.setProp(consoleObj, "log", logFn);
  c.setProp(c.global, "console", consoleObj);

  const result = c.evalCode(msg.code, "source.js");
  if (result.error) {
    const err = c.dump(result.error);
    result.error.dispose();
    throw new Error(`插件加载失败: ${JSON.stringify(err)}`);
  }
  result.value.dispose();

  moduleHandle = moduleObj;
  const finalExports = c.getProp(moduleObj, "exports");
  const dumped = c.dump(finalExports) as unknown;
  methodNames = dumped && typeof dumped === "object" ? Object.keys(dumped as Record<string, unknown>) : [];
  finalExports.dispose();
  self.postMessage({ type: "ready", methods: methodNames });
}

function invokePlugin(msg: InvokeMsg): void {
  if (!ctx || !moduleHandle) {
    self.postMessage({ type: "invokeResult", id: msg.id, ok: false, error: "插件运行时未初始化" });
    return;
  }
  const c = ctx;
  try {
    // 参数挂到 global 后在 QuickJS 内直接调用：native c.callFunction 触发插件内
    // fetchAsync(...).then(...) 时会走 native 函数桥接并抛 "not a function"（已用真实
    // 肉视频源码对比验证：native 调用必失败，eval 调用正常）。同时用 __hgUnwrap
    // 把同步 thenable 展平成真实数据再回传主线程。
    const argH = toHandle(c, msg.args || {});
    c.setProp(c.global, "__hgArg", argH);
    argH.dispose();

    const callR = c.evalCode(`
      (function(){
        delete globalThis.__hgErr;
        delete globalThis.__hgResult;
        var m = module.exports;
        var fn = m[${JSON.stringify(msg.method)}];
        if (typeof fn !== 'function') {
          globalThis.__hgErr = ${JSON.stringify("__SOURCE_METHOD_NOT_FOUND__:" + msg.method)};
          return;
        }
        try {
          // 对齐上游 INVOKE_SCRIPT_JS: fn.call(src, arg, globalThis.host)
          var r = fn.call(m, globalThis.__hgArg, host);
          globalThis.__hgResult = (typeof globalThis.__hgUnwrap === 'function')
            ? globalThis.__hgUnwrap(r) : r;
        } catch (e) {
          // message 必须在前：UI 只显示首行，只看 stack 会丢掉「HTTP 502」这类关键状态
          globalThis.__hgErr = ((e && e.message) ? String(e.message) + " @ " : "")
            + String((e && e.stack) || e || "");
        }
      })()
    `, "invoke.js");
    if (callR.error) {
      const err = c.dump(callR.error);
      callR.error.dispose();
      self.postMessage({ type: "invokeResult", id: msg.id, ok: false, error: JSON.stringify(err) });
      return;
    }
    callR.value.dispose();

    const errH = c.evalCode("typeof globalThis.__hgErr !== 'undefined' ? globalThis.__hgErr : null");
    if (errH.error) {
      const err = c.dump(errH.error);
      errH.error.dispose();
      self.postMessage({ type: "invokeResult", id: msg.id, ok: false, error: JSON.stringify(err) });
      return;
    }
    const errStr = c.dump(errH.value);
    errH.value.dispose();
    if (errStr !== null && errStr !== undefined) {
      self.postMessage({ type: "invokeResult", id: msg.id, ok: false, error: String(errStr) });
      return;
    }
    const resultH = c.getProp(c.global, "__hgResult");
    const value = fromHandle(c, resultH);
    resultH.dispose();
    self.postMessage({ type: "invokeResult", id: msg.id, ok: true, value });
  } catch (err) {
    self.postMessage({ type: "invokeResult", id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

self.onmessage = (e: MessageEvent<Msg>) => {
  const msg = e.data;
  if (msg.type === "init") {
    initPlugin(msg).catch((err) => {
      self.postMessage({ type: "ready", ok: false, error: err instanceof Error ? err.message : String(err) });
    });
    return;
  }
  if (msg.type === "invoke") {
    invokePlugin(msg);
    return;
  }
  if (msg.type === "storage") {
    if (msg.op === "set") memStore.set(msg.key, String(msg.value ?? ""));
    else if (msg.op === "remove") memStore.delete(msg.key);
    return;
  }
};
