import { sourceCommands, invokeSource } from "./h5/source-commands";
import { sourceStore } from "./h5/source-store";

/**
 * 渠道判断走运行时：同一份 dist 既被 Tauri 打包（frontendDist），也被 Workers 托管（assets），
 * 不能用构建期常量区分。Tauri WebView 注入 __TAURI_INTERNALS__，浏览器没有。
 */
export const isH5 = typeof window !== "undefined"
  && typeof (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ === "undefined";

/** H5 媒体代理前缀，必须与 workers/src/config.ts 的 MEDIA_PREFIX 一致 */
export const H5_MEDIA = "/hg";
/** 能力探针版本，必须与 workers/src/config.ts 的 API_CONTRACT 一致 */
const API_CONTRACT = 1;

/** 不需要发到 Worker 的命令：平台专属能力在浏览器里降级为空操作或本地实现 */
export const LOCAL_COMMANDS: Record<string, (args: Record<string, unknown>) => unknown> = {
  "debug_log": () => null,
  "set_orientation": () => null,
  "set_text_interaction": () => null,
  "cache_clear": () => null,
  "playback_log_status": () => ({ enabled: false, path: null, error: null }),
  "playback_log_set": () => ({ enabled: false, path: null, error: null }),
  "playback_log_write": () => null,
  "playback_log_read": () => "",
  "plugin:app|exit": () => null,
  "open_url": (args) => {
    const url = typeof args.url === "string" ? args.url : "";
    // 只允许 http(s)，避免正文链接借 window.open 打开危险协议
    if (/^https?:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer");
    return null;
  },
  // 上游新增的原生媒体/电视迁移命令，H5 不涉及本地文件与 TV 数据。
  "media_http_origin": () => null,
  "tv_migration_complete": () => null,
  // 上游新增的日志导出/返回键拦截命令：H5 无原生落地能力，返回空形状避免前端解构报错
  "playback_log_export_full": () => ({ filename: "", path: null, content: "", bytes: 0, lineCount: 0, truncated: false, nativeOpened: false }),
  "playback_log_reveal_export": () => false,
  "playback_log_clear": () => ({ freedBytes: 0, remainingBytes: 0, status: { enabled: false, path: null, error: null, limitMb: 0, unlimited: false, usedBytes: 0, limitBytes: 0 } }),
  "playback_log_set_limit": () => ({ enabled: false, path: null, error: null, limitMb: 0, unlimited: false, usedBytes: 0, limitBytes: 0 }),
  "set_back_intercept": () => null,
  // 平台沉浸态/状态栏主题：H5 由浏览器 viewport 接管，纯本地 no-op
  "set_immersive": () => null,
  "set_system_bar_theme": () => null,
  // 源插件增强能力：H5 无对应实现，返回空结果避免功能入口报错
  "api_hot_tags": () => ({ items: [] }),
  "api_popular_authors": () => ({ items: [], supported: false }),
  "api_categories": () => ({ items: [], supported: false }),
  "api_auth_captcha": () => { throw "H5 渠道不支持验证码（需要 source 插件的账号能力）"; },
  "api_auth_send_code": () => { throw "H5 渠道不支持发送验证码（需要 source 插件的账号能力）"; },
  // 社区语言包：H5 只有 zh-CN/zh-TW/en 三个内置包（前端 JSON 直载，不走 RPC），社区包能力不支持
  "i18n_list_installed": () => [],
  "i18n_fetch_registry": () => ({ revision: 0, generatedAt: "", sourceKeyCount: 0, packs: [], stale: false, verifiedSignature: false, fetchedAt: 0 }),
  "i18n_read_pack": () => { throw "H5 渠道不支持社区语言包（仅内置简体/繁体/英文）"; },
  "i18n_download_pack": () => { throw "H5 渠道不支持下载社区语言包"; },
  "i18n_remove_pack": () => { throw "H5 渠道不支持社区语言包管理"; },
  // 视频源插件体系：Web Worker 内 QuickJS WASM 运行时 + localStorage 存储，真实可用
  "source_state": (a) => sourceCommands.source_state(a),
  "source_import": (a) => sourceCommands.source_import(a),
  "source_resolve_import": (a) => sourceCommands.source_resolve_import(a),
  "source_activate": (a) => sourceCommands.source_activate(a),
  "source_remove": (a) => sourceCommands.source_remove(a),
  "source_remove_many": (a) => sourceCommands.source_remove_many(a),
  "source_test": (a) => sourceCommands.source_test(a),
  "source_check_update": (a) => sourceCommands.source_check_update(a),
  "source_rollback": (a) => sourceCommands.source_rollback(a),
  "source_set_allow_untrusted": (a) => sourceCommands.source_set_allow_untrusted(a),
  "source_create_share_link": (a) => sourceCommands.source_create_share_link(a),
  "source_cookie_list_all": (a) => sourceCommands.source_cookie_list_all(a),
  "source_cookie_status": (a) => sourceCommands.source_cookie_status(a),
  "source_take_deep_link": (a) => sourceCommands.source_take_deep_link(a),
  "source_lan_push_status": (a) => sourceCommands.source_lan_push_status(a),
  // 以下为桌面专属能力：H5 沙箱无对应宿主，明确抛错，前端均有 catch。
  "source_preview_import": (a) => sourceCommands.source_preview_import(a),
  "source_commit_preview": (a) => sourceCommands.source_commit_preview(a),
  "source_discard_preview": (a) => sourceCommands.source_discard_preview(a),
  "source_import_subscription": (a) => sourceCommands.source_import_subscription(a),
  "source_probe_subscription": (a) => sourceCommands.source_probe_subscription(a),
  // 本地文件导入：浏览器 File API 在主线程，H5 改为直接用粘贴/链接导入（见 SourceImportPrompt 的文件分支回退）
  "source_resolve_file_import": () => { throw "H5 渠道请用粘贴或导入链接，不支持本地文件导入"; },
  "source_ack_file_import": () => { throw "H5 渠道不支持本地文件导入"; },
  "source_peek_file_import": () => { throw "H5 渠道不支持本地文件导入"; },
  "source_import_cookies": () => { throw "H5 渠道不支持视频源 Cookie 管理"; },
  "source_clear_cookies": () => { throw "H5 渠道不支持视频源 Cookie 管理"; },
  "source_clear_all_cookies": () => { throw "H5 渠道不支持视频源 Cookie 管理"; },
  "source_verify_site": () => { throw "H5 渠道不支持站点验证"; },
  "source_browser_fetch_complete": () => { throw "H5 渠道不支持浏览器 Fetch 桥接"; },
  "source_lan_push_start": () => { throw "H5 渠道不支持局域网推送"; },
  "source_lan_push_stop": () => { throw "H5 渠道不支持局域网推送"; },
  "source_lan_push_to_tv": () => { throw "H5 渠道不支持局域网推送"; },
};

/* ── 能力探针 ─────────────────────────────────────────────
 * 发请求前先确认对端是预期版本的 H5 网关：缺 channel/api 标记就刹停，
 * 不能把静态页或旧版网关的响应当成 RPC 成功继续走真实写入。 */

async function checkH5Health(): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${H5_MEDIA}/health`, { credentials: "same-origin" });
  } catch (error) {
    throw `H5 网关不可达：${error instanceof Error ? error.message : String(error)}`;
  }
  if (!response.ok) throw `H5 网关返回 HTTP ${response.status}`;
  let info: Record<string, unknown>;
  try { info = await response.json() as Record<string, unknown>; }
  catch { throw "H5 网关探针响应不是 JSON"; }
  if (info.channel !== "h5" || info.api !== API_CONTRACT) {
    throw "H5 网关版本不匹配，请重新部署 Worker 后刷新页面";
  }
}

let health: Promise<void> | null = null;
export const probeH5 = (): Promise<void> => (health ??= checkH5Health());

/**
 * 上游 v3.8.2 的 api_* 命令 100% 由活跃源插件驱动（src-tauri/src/api/feed.rs 的 source_call）。
 * H5 没有 Rust 侧 source_call 路由，在这里按同一映射拦截；未装/未激活源时仍回退到 Worker 的固定线路实现。
 * 参数名与上游插件 method 完全同名（page/size/q/id/kind/...），无需转换。
 */
const SOURCE_API_METHODS: Record<string, string> = {
  api_feed: "home",
  api_original_videos: "originalVideos",
  api_topics: "topics",
  api_topic: "topic",
  api_tags: "tags",
  api_hot_tags: "hotTags",
  api_tag_videos: "tagVideos",
  api_post_tag: "postTag",
  api_category: "category",
  api_rank: "rank",
  api_search: "search",
  api_search_hot: "searchHot",
  api_posts: "posts",
  api_post: "post",
  api_post_playback: "postPlayback",
  api_post_categories: "postCategories",
  api_post_category: "postCategory",
  api_related: "related",
  api_following: "following",
  api_user: "user",
  api_user_stats: "userStats",
  api_user_videos: "userVideos",
  api_post_comments: "postComments",
  api_video: "detail",
  api_play: "playback",
  api_comments: "comments",
  api_comment_send: "commentSend",
};

/**
 * 复刻上游 src-tauri/src/lines/mirror.rs 的镜像规整：
 * 只保留 http(s) 根 origin、去重、最多 20 条，name 缺失时用 host 兜底。
 */
function normalizeMirrorItems(value: unknown): Array<{ name: string; host: string; url: string }> {
  const arr = Array.isArray(value) ? value : [];
  const items: Array<{ name: string; host: string; url: string }> = [];
  const seen = new Set<string>();
  for (const entry of arr) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.url !== "string") continue;
    let url: string;
    try {
      const parsed = new URL(item.url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      if (parsed.username || parsed.password) continue;
      url = `${parsed.protocol}//${parsed.host}`;
    } catch { continue; }
    if (seen.has(url)) continue;
    seen.add(url);
    const host = new URL(url).host;
    const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : host;
    items.push({ name, host, url });
    if (items.length >= 20) break;
  }
  return items;
}

/** invoke 的 H5 等价实现：命令名与参数形状保持与 Tauri 完全一致 */
export async function invokeCompat<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isH5) throw new Error("当前构建仅支持 H5 渠道");
  const local = LOCAL_COMMANDS[cmd];
  if (local) return local(args ?? {}) as T;

  // 镜像线路：对齐上游 Rust line_mirrors -> lines::mirrors -> invoke_active("discoverMirrors")。
  // 当前活跃源实现了 discoverMirrors 就用源返回的线路（"来自当前视频源"），
  // 未装源/源未实现该能力时回退到 Worker 的发布页解析（见下方 RPC）。
  if (cmd === "line_mirrors" && sourceStore.getActiveId()) {
    await probeH5();
    try {
      const raw = await invokeSource("discoverMirrors", {}) as Record<string, unknown>;
      const items = normalizeMirrorItems(raw.items);
      const source = typeof raw.source === "string" && raw.source ? raw.source : "plugin";
      return {
        source,
        script: typeof raw.script === "string" ? raw.script : "",
        items,
        recommended_source: source,
        recommended: items,
      } as T;
    } catch (error) {
      // 插件没实现 discoverMirrors 时回退 Worker 发布页解析；其它错误照常抛出
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("__SOURCE_METHOD_NOT_FOUND__")) throw error;
    }
  }

  // 已激活视频源时，业务读取/播放按上游设计交给插件，不再走 Worker 固定线路
  const method = SOURCE_API_METHODS[cmd];
  if (method && sourceStore.getActiveId()) {
    await probeH5();
    try {
      return await invokeSource(method, args ?? {}) as T;
    } catch (error) {
      // 插件没实现该方法时回退 Worker 旧实现；其它错误（含站点验证）照常抛出
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("__SOURCE_METHOD_NOT_FOUND__")) throw error;
    }
  }

  await probeH5();
  let response: Response;
  try {
    response = await fetch(`${H5_MEDIA}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ cmd, args: args ?? {} }),
    });
  } catch (error) {
    throw `网络连接失败：${error instanceof Error ? error.message : String(error)}`;
  }
  if (response.status === 401) throw "访问口令已失效，请刷新页面重新输入";
  let payload: Record<string, unknown>;
  try { payload = await response.json() as Record<string, unknown>; }
  catch { throw `H5 网关响应无效（HTTP ${response.status}）`; }
  if (!response.ok) throw typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
  // 响应形状同样要校验：没有版本标记或 data 字段，说明走的不是预期网关
  if (payload.channel !== "h5" || payload.api !== API_CONTRACT || !("data" in payload)) {
    throw "H5 网关响应形状异常，已中止请求";
  }
  return payload.data as T;
}
