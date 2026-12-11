// H5 渠道与 Tauri 侧共用的常量。版本号直接取根 package.json，避免发版时两处漂移。
import pkg from "../../package.json";

export const APP_VERSION: string = pkg.version;
/** 能力探针版本：前端启动时会校验，防止把 RPC 发到旧版或错误网关 */
export const API_CONTRACT = 1;
export const CHANNEL = "h5";

/** 与 src-tauri/src/net.rs 的 UA 保持一致，上游按浏览器请求处理 */
export const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 与 src-tauri/src/net.rs 的 DEFAULT_BASE 一致；旧主站 huangguoai.com 已失效，改用官方发布页当前入口 */
export const DEFAULT_BASE = "https://afy3.wysqmxmna.cc";
/** 与官方源包 publishOrigins（gitlab.com/huangguotv）README 当前入口一致，均已实测 /api/videos 返回 200 */
export const FIXED_LINES = [
  { name: "固定线路 1", url: "https://afy3.wysqmxmna.cc" },
  { name: "固定线路 2", url: "https://ssppu.pkkeywzc.cc" },
  { name: "固定线路 3", url: "https://yya4.wysqmxmna.cc" },
  { name: "固定线路 4", url: "https://gtkq.pkkeywzc.cc" },
];

/** 媒体代理前缀，必须与前端 src/shared/api/api.ts 在 H5 下的 LOCAL 一致 */
export const MEDIA_PREFIX = "/hg";
export const COOKIE_ACCESS = "hg_access";
export const COOKIE_SESSION = "hg_session";
export const COOKIE_LINE = "hg_line";
export const SESSION_MAX_AGE = 30 * 24 * 3600;
