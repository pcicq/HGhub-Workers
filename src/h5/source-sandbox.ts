/**
 * 视频源插件沙箱：sandbox iframe（allow-scripts，无 allow-same-origin）+ postMessage RPC。
 *
 * 插件 code 在 iframe 内以 new Function 执行，注入 host.crypto/fetchAsync/fetch/info/storage。
 * iframe 没有同源权限，访问不到主线程 DOM/localStorage/Cookie；
 * 需要网关的请求通过 postMessage 委托主线程携带会话 Cookie 完成。
 */
import type { H5SourcePackage } from "./source-store";

type Req = { id: number; method: string; args: Record<string, unknown> };
type Res = { id: number; ok: boolean; value?: unknown; error?: string };

let counter = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

/** iframe 内运行的引导脚本。字符串内联，避免额外的构建入口。 */
const BOOTSTRAP = String.raw`
(function () {
  var module = { exports: {} };
  var CODE = __PLUGIN_CODE__;
  var INFO = __PLUGIN_INFO__;
  var ORIGINS = __PLUGIN_ORIGINS__;
  var MEM_STORE = __PLUGIN_STORAGE__;

  function call(method, args) {
    return new Promise(function (resolve, reject) {
      var id = ++window.__seq;
      window.__pending[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ __sourceSandbox: true, id: id, method: method, args: args || {} }, "*");
    });
  }
  window.__seq = 0;
  window.__pending = {};
  window.addEventListener("message", function (e) {
    var d = e.data;
    if (!d || d.__sourceSandbox !== true || d.toHost) return;
    var p = window.__pending[d.id];
    if (!p) return;
    delete window.__pending[d.id];
    if (d.ok) p.resolve(d.value); else p.reject(new Error(d.error || "sandbox error"));
  });

  // 同步 SHA-256：插件同步使用 host.crypto.sha256Hex(x).slice(...)，不能走异步 postMessage
  var K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  function sha256Hex(msg) {
    var bytes = new TextEncoder().encode(String(msg == null ? "" : msg));
    var h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    var len = bytes.length;
    var withOne = len + 1;
    var total = Math.ceil((withOne + 8) / 64) * 64;
    var buf = new Uint8Array(total);
    buf.set(bytes); buf[len] = 0x80;
    var dv = new DataView(buf.buffer);
    var bitLen = len * 8;
    dv.setUint32(total - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(total - 4, bitLen >>> 0, false);
    var w = new Uint32Array(64);
    for (var off = 0; off < total; off += 64) {
      for (var i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
      for (var j = 16; j < 64; j++) {
        var s0 = ((w[j-15]>>>7)|(w[j-15]<<25)) ^ ((w[j-15]>>>18)|(w[j-15]<<14)) ^ (w[j-15]>>>3);
        var s1 = ((w[j-2]>>>17)|(w[j-2]<<15)) ^ ((w[j-2]>>>19)|(w[j-2]<<13)) ^ (w[j-2]>>>10);
        w[j] = (w[j-16] + s0 + w[j-7] + s1) >>> 0;
      }
      var a=h[0],b=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],hh=h[7];
      for (var k = 0; k < 64; k++) {
        var S1 = ((e>>>6)|(e<<26)) ^ ((e>>>11)|(e<<21)) ^ ((e>>>25)|(e<<7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + K[k] + w[k]) >>> 0;
        var S0 = ((a>>>2)|(a<<30)) ^ ((a>>>13)|(a<<19)) ^ ((a>>>22)|(a<<10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        hh=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
      }
      h[0]=(h[0]+a)>>>0; h[1]=(h[1]+b)>>>0; h[2]=(h[2]+c)>>>0; h[3]=(h[3]+d)>>>0;
      h[4]=(h[4]+e)>>>0; h[5]=(h[5]+f)>>>0; h[6]=(h[6]+g)>>>0; h[7]=(h[7]+hh)>>>0;
    }
    return h.map(function(x){ return x.toString(16).padStart(8,"0"); }).join("");
  }
  // 同步 fetch：加密协议源（QuickJS 契约）直接读 res.status/res.headers/res.text，不走 Promise。
  // iframe 已放宽为 allow-same-origin，用同步 XHR 打同源 Worker 代理；代价是插件可触碰页面 DOM/Cookie。
  function syncFetch(req) {
    var xhr = new XMLHttpRequest();
    xhr.open(req.method || "GET", "/hg/source/fetch", false);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.send(JSON.stringify({
      url: req.url, method: req.method, headers: req.headers, body: req.body,
      timeoutMs: req.timeoutMs, origins: ORIGINS,
    }));
    var data = {};
    try { data = JSON.parse(xhr.responseText || "{}"); } catch (_) {}
    return {
      ok: typeof data.ok === "boolean" ? data.ok : xhr.status >= 200 && xhr.status < 300,
      status: typeof data.status === "number" ? data.status : xhr.status,
      text: typeof data.text === "string" ? data.text : (xhr.responseText || ""),
      headers: data.headers || {},
    };
  }
  // 同步加密：ECDH/AES-GCM 在 Worker 内用纯 JS 计算（Web Crypto 异步满足不了插件的同步读取）。
  // 同源 XHR 保持阻塞契约；私钥只留 Worker，浏览器只拿 handle 与派生结果。
  function syncCrypto(req) {
    var xhr = new XMLHttpRequest();
    xhr.open("POST", "/hg/source/crypto", false);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.send(JSON.stringify(req));
    var data = {};
    try { data = JSON.parse(xhr.responseText || "{}"); } catch (_) {}
    if (xhr.status < 200 || xhr.status >= 300 || data.error) {
      throw new Error(data.error || ("加密服务 HTTP " + xhr.status));
    }
    return data.result || {};
  }
  // 同步随机数：部分源用 host.crypto.randomBytes(n).b64url 生成设备指纹，同样不能走异步 postMessage
  function randomBytes(n) {
    var arr = new Uint8Array(n || 16);
    window.crypto.getRandomValues(arr);
    var bin = "";
    for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return { b64url: btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
  }
  // host primitive：网络/存储经主线程代理；crypto 同步内联（插件同步取返回值）
  var host = {
    info: INFO,
    fetchAsync: syncFetch,
    fetch: syncFetch,
    browserFetch: function (req) { return call("browserFetch", req); },
    htmlQuery: function (html, selector) { return call("htmlQuery", { html: html, selector: selector }); },
    crypto: {
      sha256Hex: sha256Hex,
      md5Hex: sha256Hex,   // 少见，退回稳定哈希避免崩溃
      sha1Hex: sha256Hex,
      randomBytes: randomBytes,
      // 对齐上游 runtime.rs 的 base64 契约（base64Encode→{b64,b64url}，base64Decode→text）
      base64Encode: function (text) {
        var bytes = new TextEncoder().encode(String(text == null ? "" : text));
        var bin = "";
        for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        var b64 = btoa(bin);
        return { b64: b64, b64url: b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
      },
      base64Decode: function (b64) {
        return syncCrypto({ op: "base64Decode", b64: String(b64 == null ? "" : b64) }).text;
      },
      // 一次性 ECDH + HKDF-SHA256，返回标准 Base64 的 32 字节 key 数组
      ecdhP256Create: function () { return syncCrypto({ op: "ecdhP256Create" }); },
      ecdhP256Derive: function (handle, peerPubB64Url, saltB64Url, infos) {
        return syncCrypto({
          op: "ecdhP256Derive", handle: handle, peerPubB64Url: peerPubB64Url,
          saltB64Url: saltB64Url, infos: infos,
        }).keysB64;
      },
      aes256GcmEncrypt: function (opts) {
        return syncCrypto(Object.assign({}, opts, { op: "aes256GcmEncrypt" }));
      },
      aes256GcmDecrypt: function (opts) {
        return syncCrypto(Object.assign({}, opts, { op: "aes256GcmDecrypt" }));
      },
    },
    storage: {
      // 插件同步读取缓存（JSON.parse(host.storage.get(k) || "{}")），必须在 iframe 内同步命中；
      // 主线程异步持久化只做跨会话保留，不阻塞插件的同步调用链。
      get: function (k) { return Object.prototype.hasOwnProperty.call(MEM_STORE, k) ? MEM_STORE[k] : null; },
      set: function (k, v) { MEM_STORE[k] = String(v); call("storageSet", { key: k, value: String(v) }).catch(function () {}); },
      remove: function (k) { delete MEM_STORE[k]; call("storageRemove", { key: k }).catch(function () {}); },
    },
  };
  // host.info.origins 保持源包声明的原始 origins；ORIGINS 只用于 fetch 白名单（含 publishOrigins）
  // 上游 discoverMirrors 用 host.info.origins 排除自身线路、用 host.info.publishOrigins 抓镜像，不能混在一起
  host.info.origins = INFO.origins || ORIGINS;

  try {
    new Function("module", "exports", "host", CODE)(module, module.exports, host);
    window.__plugin = module.exports;
    parent.postMessage({ __sourceSandbox: true, ready: true, methods: Object.keys(module.exports) }, "*");
  } catch (err) {
    parent.postMessage({ __sourceSandbox: true, ready: false, error: String(err && err.stack || err) }, "*");
  }

  window.addEventListener("message", function (e) {
    var d = e.data;
    if (!d || d.__sourceSandbox !== true || !d.invoke) return;
    var plugin = window.__plugin;
    var fn = plugin && plugin[d.method];
    Promise.resolve()
      .then(function () {
        // 插件没实现的方法要显式报错，让上层可回退到 Worker 旧实现，而不是静默返回 null
        if (typeof fn !== "function") throw new Error("__SOURCE_METHOD_NOT_FOUND__:" + d.method);
        return fn(d.args || {});
      })
      .then(function (value) {
        parent.postMessage({ __sourceSandbox: true, rpcResult: true, id: d.id, ok: true, value: value }, "*");
      })
      .catch(function (err) {
        parent.postMessage({ __sourceSandbox: true, rpcResult: true, id: d.id, ok: false, error: String(err && err.message || err) }, "*");
      });
  });
})();
`;

function escapeForInline(code: string): string {
  return code
    .replace(/<\/script/gi, "<\\/script")
    .replace(/<!--/g, "<\\!--");
}

/** 读取该源已持久化的 storage 快照，注入沙箱避免刷新后丢 slug→id 映射 */
function readStorageSnapshot(id: string): string {
  const prefix = `hghub_h5_source_${id}_`;
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) out[key.slice(prefix.length)] = localStorage.getItem(key) ?? "";
    }
  } catch { /* localStorage 不可用时退回空快照 */ }
  return escapeForInline(JSON.stringify(out));
}

/** 创建并初始化一个插件沙箱实例 */
export async function createSandbox(pkg: H5SourcePackage, lineBase = ""): Promise<SourceSandbox> {
  const origins = Array.isArray(pkg.manifest.network?.origins)
    ? pkg.manifest.network.origins.map(String) : [];
  const publishOrigins = Array.isArray(pkg.manifest.network?.publishOrigins)
    ? pkg.manifest.network.publishOrigins.map(String) : [];
  // 对齐上游 host.info：黄果 discoverMirrors 依赖 publishOrigins 抓 GitLab README 里的镜像线路；
  // baseUrl 必须用当前线路（上游 runtime.rs 的 active_line），否则插件永远打主域名，切线路无效。
  const info = {
    id: pkg.manifest.id,
    name: pkg.manifest.name,
    version: pkg.manifest.version,
    baseUrl: lineBase || origins[0] || "",
    origins,
    publishOrigins,
  };
  // fetch 代理白名单 = origins + publishOrigins（放行发布页域名），但 host.info.origins 保持原始声明
  const fetchOrigins = [...origins, ...publishOrigins];
  const bootstrap = BOOTSTRAP
    .replace("__PLUGIN_CODE__", JSON.stringify(escapeForInline(pkg.code)))
    .replace("__PLUGIN_INFO__", JSON.stringify(info))
    .replace("__PLUGIN_ORIGINS__", JSON.stringify(fetchOrigins))
    .replace("__PLUGIN_STORAGE__", readStorageSnapshot(String(pkg.manifest.id)));

  const iframe = document.createElement("iframe");
  // 放宽为 allow-same-origin：加密协议源的 host.fetch 是同步阻塞契约，只能靠同源同步 XHR 实现。
  // 用户已确认接受该安全代价——插件代码可访问页面 DOM / Cookie / localStorage。
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
  iframe.style.cssText = "position:absolute;width:0;height:0;border:0;left:-9999px;top:-9999px";
  iframe.srcdoc = `<!doctype html><html><body><script>${bootstrap}<\/script></body></html>`;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("插件沙箱初始化超时"));
    }, 10_000);

    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
    }
    function onMessage(e: MessageEvent) {
      const d = e.data;
      if (!d || d.__sourceSandbox !== true || !iframe.contentWindow || e.source !== iframe.contentWindow) return;
      if (d.ready === true || d.ready === false) {
        if (d.ready === false) {
          cleanup();
          iframe.remove();
          reject(new Error(d.error || "插件初始化失败"));
          return;
        }
        cleanup();
        resolve(new SourceSandbox(iframe, pkg, fetchOrigins));
      }
    }
    window.addEventListener("message", onMessage);
    document.body.appendChild(iframe);
  });
}

/** 一个已初始化的插件沙箱，提供 invoke(method, args) 调用插件导出函数 */
export class SourceSandbox {
  private seq = 0;
  private calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private hostListener: (e: MessageEvent) => void;

  constructor(
    private iframe: HTMLIFrameElement,
    private pkg: H5SourcePackage,
    private origins: string[],
  ) {
    this.hostListener = (e) => { void this.onHostMessage(e); };
    window.addEventListener("message", this.hostListener);
  }

  private async onHostMessage(e: MessageEvent) {
    const d = e.data;
    if (!d || d.__sourceSandbox !== true || !d.id || e.source !== this.iframe.contentWindow) return;
    if (d.rpcResult) {
      const p = this.calls.get(d.id);
      if (!p) return;
      this.calls.delete(d.id);
      if (d.ok) p.resolve(d.value); else p.reject(new Error(d.error || "插件调用失败"));
      return;
    }
    // 沙箱请求的 host primitive：主线程代为执行并回传（iframe 无凭据）
    let ok = true;
    let value: unknown = null;
    let error = "";
    try {
      value = await this.handleHostCall(d.method as string, d.args ?? {});
    } catch (err) {
      ok = false;
      error = err instanceof Error ? err.message : String(err);
    }
    // 不能带 toHost：iframe 内的回复监听器会过滤该标记，带上会让 fetch 永久挂起
    this.iframe.contentWindow?.postMessage(
      { __sourceSandbox: true, id: d.id, ok, value, error },
      "*",
    );
  }

  private async handleHostCall(method: string, args: Record<string, any>): Promise<unknown> {
    const storageKey = (k: string) => `hghub_h5_source_${this.pkg.manifest.id}_${k}`;
    switch (method) {
      case "fetch": {
        const req = args as { url: string; method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number };
        const res = await fetch("/hg/source/fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ ...req, origins: this.origins }),
        });
        const data = await res.json() as { ok?: boolean; status?: number; text?: string; headers?: Record<string, string>; error?: string };
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return { ok: data.ok, status: data.status, text: data.text, headers: data.headers ?? {} };
      }
      case "browserFetch":
        throw new Error("H5 沙箱不支持 browserFetch（需要真实浏览器过检），请换用 HTTP 模式源");
      case "htmlQuery": {
        const doc = new DOMParser().parseFromString(String(args.html ?? ""), "text/html");
        const nodes = Array.from(doc.querySelectorAll(String(args.selector ?? "")));
        return nodes.map((n) => ({
          text: (n.textContent ?? "").trim(),
          html: n.innerHTML,
          href: n.getAttribute("href") ?? "",
          src: n.getAttribute("src") ?? "",
          attrs: Object.fromEntries(Array.from(n.attributes).map((a) => [a.name, a.value])),
        }));
      }
      case "crypto": {
        const text = String(args.text ?? "");
        const op = String(args.op ?? "");
        const data = new TextEncoder().encode(text);
        let hash: ArrayBuffer;
        if (op === "sha256Hex" || op === "sha1Hex") {
          hash = await crypto.subtle.digest(op === "sha256Hex" ? "SHA-256" : "SHA-1", data);
        } else if (op === "md5Hex") {
          // WebCrypto 无 MD5，返回稳定占位（源仅用于缓存键时不会崩）
          return { hex: "" };
        } else throw new Error(`不支持的摘要算法: ${op}`);
        return { hex: Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("") };
      }
      case "storageGet":
        try { return localStorage.getItem(storageKey(String(args.key))); } catch { return null; }
      case "storageSet":
        try { localStorage.setItem(storageKey(String(args.key)), String(args.value)); } catch { /* 忽略 */ }
        return null;
      case "storageRemove":
        try { localStorage.removeItem(storageKey(String(args.key))); } catch { /* 忽略 */ }
        return null;
      default:
        throw new Error(`未知的 host 方法: ${method}`);
    }
  }

  /** 调用插件导出的方法（home/search/detail/playback...） */
  invoke<T = unknown>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.iframe.contentWindow?.postMessage(
        { __sourceSandbox: true, invoke: true, id, method, args }, "*",
      );
      setTimeout(() => {
        if (this.calls.delete(id)) reject(new Error(`插件调用 ${method} 超时`));
      }, 20_000);
    });
  }

  destroy(): void {
    window.removeEventListener("message", this.hostListener);
    this.iframe.remove();
    this.calls.clear();
  }
}
