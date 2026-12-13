/**
 * 源插件运行时包装器（主线程侧）：管理一个 Web Worker，插件 code 在 Worker 内的
 * QuickJS WASM 运行时中执行（见 source-worker.ts）。
 *
 * 对齐上游 HGhubX：源插件在独立 JS 引擎里运行，host primitive 由宿主同步注入。
 * 相比旧的 iframe + postMessage 模拟层，host.fetch/crypto/storage 都是 Worker 内真正的
 * 同步 JS 调用，删掉了同步 SHA-256、异步 crypto 桥接等所有 hack。
 */
import type { H5SourcePackage } from "./source-store";

type WorkerReady = { type: "ready"; ok?: boolean; methods?: string[]; error?: string };
type WorkerInvokeResult = { type: "invokeResult"; id: number; ok: boolean; value?: unknown; error?: string };
type WorkerStorage = { type: "storage"; op: "set" | "remove"; key: string; value?: string };
type WorkerMsg = WorkerReady | WorkerInvokeResult | WorkerStorage;

/** 读取该源已持久化的 storage 快照，启动时注入 Worker，避免刷新后丢 slug→id 映射 */
function readStorageSnapshot(id: string): Record<string, string> {
  const prefix = `hghub_h5_source_${id}_`;
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) out[key.slice(prefix.length)] = localStorage.getItem(key) ?? "";
    }
  } catch { /* localStorage 不可用时退回空快照 */ }
  return out;
}

function persistStorage(id: string, msg: WorkerStorage): void {
  const key = `hghub_h5_source_${id}_${msg.key}`;
  try {
    if (msg.op === "set") localStorage.setItem(key, String(msg.value ?? ""));
    else localStorage.removeItem(key);
  } catch { /* 隐私模式忽略 */ }
}

/** 创建一个已初始化的插件运行时实例 */
export async function createSandbox(pkg: H5SourcePackage, lineBase = ""): Promise<SourceSandbox> {
  const origins = Array.isArray(pkg.manifest.network?.origins)
    ? pkg.manifest.network.origins.map(String) : [];
  const publishOrigins = Array.isArray(pkg.manifest.network?.publishOrigins)
    ? pkg.manifest.network.publishOrigins.map(String) : [];
  const mediaOrigins = Array.isArray(pkg.manifest.network?.mediaOrigins)
    ? pkg.manifest.network.mediaOrigins.map(String) : [];
  // 对齐上游 runtime.rs 的 host.info：黄果 discoverMirrors 依赖 publishOrigins 抓 GitLab README；
  // baseUrl 必须是当前线路（上游 runtime.rs 的 active_line），否则切线路无效。
  // 字段名严格按 sdk/source-plugin/v1/index.d.ts（sourceId，不是 id）；保留 id 兼容旧源。
  const info = {
    id: pkg.manifest.id,
    sourceId: pkg.manifest.id,
    name: pkg.manifest.name,
    version: pkg.manifest.version,
    baseUrl: lineBase || origins[0] || "",
    origins,
    mediaOrigins,
    publishOrigins,
    networkMode: pkg.manifest.network?.mode === "browser" ? "browser" : "http",
    limits: { maxHtmlBytes: 2 * 1024 * 1024, maxResponseBytes: 2 * 1024 * 1024, timeoutMs: 12_000 },
  };
  // 对齐上游 runtime.rs:4929-4951 的 allowed_origins：origins + publishOrigins + 可信镜像 + active_line。
  // 之前漏了 active_line，插件按 host.info.baseUrl 打当前线路域名，网关白名单只认主域名 → 全部 403，
  // 表现为「客户端能用同一源、H5 内容为空」。当前线路必须一起注入 fetch 白名单。
  const fetchOrigins = [...origins, ...publishOrigins, ...(lineBase ? [lineBase] : [])];

  const worker = new Worker(new URL("./source-worker.ts", import.meta.url), { type: "module" });
  const sourceId = String(pkg.manifest.id);

  return new Promise((resolve, reject) => {
    let sandbox: SourceSandbox | null = null;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error("插件运行时初始化超时"));
    }, 15_000);

    worker.onmessage = (e: MessageEvent<WorkerMsg>) => {
      const msg = e.data;
      if (msg.type === "storage") {
        persistStorage(sourceId, msg);
        return;
      }
      if (msg.type === "invokeResult") {
        sandbox?.resolveCall(msg);
        return;
      }
      if (msg.type === "ready") {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (msg.ok === false || !msg.methods) {
          worker.terminate();
          reject(new Error(msg.error || "插件初始化失败"));
          return;
        }
        sandbox = new SourceSandbox(worker, sourceId, fetchOrigins);
        resolve(sandbox);
        return;
      }
    };

    worker.onerror = (e) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`插件运行时错误: ${e.message || "unknown"}`));
      }
      worker.terminate();
    };

    worker.postMessage({
      type: "init",
      code: pkg.code,
      info,
      origins: fetchOrigins,
      storage: readStorageSnapshot(sourceId),
    });
  });
}

/** 一个已初始化的插件运行时，提供 invoke(method, args) 调用插件导出函数 */
export class SourceSandbox {
  private seq = 0;
  private calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(
    private worker: Worker,
    private sourceId: string,
    private origins: string[],
  ) {}

  /** Worker 回传的 invoke 结果分发到等待中的 Promise */
  resolveCall(msg: WorkerInvokeResult): void {
    const p = this.calls.get(msg.id);
    if (!p) return;
    this.calls.delete(msg.id);
    if (msg.ok) p.resolve(msg.value);
    else p.reject(new Error(msg.error || "插件调用失败"));
  }

  /** 调用插件导出的方法（home/search/detail/playback...） */
  invoke<T = unknown>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ type: "invoke", id, method, args });
      setTimeout(() => {
        if (this.calls.delete(id)) reject(new Error(`插件调用 ${method} 超时`));
      }, 20_000);
    });
  }

  destroy(): void {
    this.calls.clear();
    this.worker.terminate();
  }
}
