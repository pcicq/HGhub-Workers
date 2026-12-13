/**
 * H5 视频源插件存储：浏览器 localStorage 保存从源广场导入的源包。
 * 结构对齐上游 SourceStateSnapshot，但 activeSourceId 存的是本模块内的 id。
 */
export type H5SourcePackage = {
  schemaVersion: number;
  manifest: Record<string, any>;
  code: string;
  updateUrls: string[];
  importedAt: number;
};

const KEY = "hghub_h5_sources_v1";
const ACTIVE_KEY = "hghub_h5_active_source_v1";

function readAll(): H5SourcePackage[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((p) => p && p.manifest && typeof p.code === "string") : [];
  } catch {
    return [];
  }
}

function writeAll(list: H5SourcePackage[]): void {
  localStorage.setItem(KEY, JSON.stringify(list));
}

/** 校验导入的 JSON 是否为合法源包 */
export function validatePackage(value: unknown): value is H5SourcePackage {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  if (p.schemaVersion !== 1) return false;
  if (!p.manifest || typeof p.manifest !== "object") return false;
  if (typeof p.code !== "string" || !p.code.trim()) return false;
  const m = p.manifest as Record<string, unknown>;
  if (typeof m.id !== "string" || !m.id || typeof m.name !== "string") return false;
  // code 必须是 CommonJS 模块，顶层导出 init/home 等
  if (!/module\.exports/.test(p.code)) return false;
  return true;
}

export const sourceStore = {
  list: readAll,
  get(id: string): H5SourcePackage | null {
    return readAll().find((p) => String(p.manifest.id) === id) ?? null;
  },
  add(pkg: Omit<H5SourcePackage, "importedAt">): H5SourcePackage {
    const list = readAll().filter((p) => p.manifest.id !== pkg.manifest.id);
    const item: H5SourcePackage = { ...pkg, importedAt: Date.now() };
    list.push(item);
    writeAll(list);
    if (!this.getActiveId()) this.setActiveId(String(pkg.manifest.id));
    return item;
  },
  remove(id: string): void {
    writeAll(readAll().filter((p) => p.manifest.id !== id));
    if (this.getActiveId() === id) this.setActiveId(null);
  },
  getActiveId(): string | null {
    try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; }
  },
  setActiveId(id: string | null): void {
    try {
      if (id) localStorage.setItem(ACTIVE_KEY, id);
      else localStorage.removeItem(ACTIVE_KEY);
    } catch { /* 隐私模式下忽略 */ }
  },
};

/** 转成上游 InstalledSourceSummary 形状，喂给 SourceManager / store */
export function toInstalledSummary(pkg: H5SourcePackage) {
  const m = pkg.manifest as Record<string, any>;
  return {
    id: String(m.id),
    name: String(m.name || m.id),
    version: String(m.version || "1.0.0"),
    description: String(m.description || ""),
    author: String(m.author || ""),
    apiVersion: String(m.apiVersion || "1"),
    runtimeKind: String(m.runtime?.kind || "quickjs"),
    origins: Array.isArray(m.network?.origins) ? m.network.origins.map(String) : [],
    networkMode: m.network?.mode === "browser" ? "browser" : "http",
    capabilities: m.capabilities ?? {},
    catalog: m.catalog ?? undefined,
    links: m.links ?? undefined,
    account: m.account ?? undefined,
    updateUrls: Array.isArray(pkg.updateUrls) ? pkg.updateUrls.map(String) : [],
    signature: m.signature ?? { status: "self_signed", keyId: "", fingerprint: "" },
    installedAt: pkg.importedAt,
    active: sourceStore.getActiveId() === String(m.id),
  };
}
