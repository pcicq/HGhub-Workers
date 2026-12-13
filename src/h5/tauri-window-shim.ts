/**
 * H5 渠道的 @tauri-apps/api/window 兼容层。
 * 桌面壳在浏览器里只作为布局容器：所有原生窗口能力降级为空操作。
 */
const resolved = () => Promise.resolve();
const unlisten = () => Promise.resolve<() => void>(() => {});

/** 显式列出已知的原生能力，便于 IDE 补全；其余交给 Proxy 兜底。 */
const WINDOW = {
  isMaximized: async () => false,
  isFullscreen: async () => false,
  isAlwaysOnTop: async () => false,
  onResized: unlisten,
  onMoved: unlisten,
  toggleMaximize: resolved,
  minimize: resolved,
  close: resolved,
  setFullscreen: (_fullscreen: boolean) => resolved(),
  setAlwaysOnTop: (_pinned: boolean) => resolved(),
  setTitleBarTheme: (_theme: unknown) => resolved(),
  startResizeDragging: (_direction: string) => resolved(),
};

export function getCurrentWindow() {
  // 上游新增的原生窗口能力在 H5 一律降级为返回 Promise 的空操作：
  // 桌面壳是 lazy 加载的，缺方法会在 useEffect 里抛 TypeError 直接打挂整个 app-shell。
  return new Proxy(WINDOW, {
    get(target, prop) {
      if (typeof prop !== "string") return undefined;
      return prop in target ? (target as Record<string, unknown>)[prop] : resolved;
    },
  });
}
