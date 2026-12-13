/**
 * H5 适配注入（幂等）：在 sync-upstream --apply 之后运行。
 * 上游 src/ 是纯桌面端源码，以下几处必须按 H5 渠道重新注入；
 * 全部用特征检测，重复执行不会重复插入。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const config = JSON.parse(readFileSync(join(root, "sync.config.json"), "utf8"));
const changed = [];

const edit = (path, fn) => {
  const full = join(root, path);
  const before = readFileSync(full, "utf8");
  const after = fn(before);
  if (after !== before) {
    writeFileSync(full, after, "utf8");
    changed.push(path);
  }
};

/* 1. api.ts：吸收上游版本后，重新注入 H5 的 /hg 同源网关分支。
 *    上游 import 形如 `invoke, type Channel`，不能只匹配 `invoke }`，用兜底插入。 */
edit("src/shared/api/api.ts", (s) => {
  if (!/import\s*\{[^}]*\bisH5\b[^}]*\}\s*from\s*["']\.\.\/\.\.\/transport["']/.test(s)) {
    s = `import { isH5 } from "../../transport";\n${s}`;
  }
  if (!/export const LOCAL\s*=\s*isH5/.test(s)) {
    s = s.replace(
      /export const LOCAL\s*=\s*[^;]+;/,
      'export const LOCAL = isH5\n  ? "/hg"\n  : isMacos || isIos || isHarmony ? "hg://localhost" : isLinux ? "http://127.0.0.1:17650" : "http://hg.localhost";',
    );
  }
  return s;
});

/* 2. clipboard shim：上游新增 readText 调用，补齐浏览器实现 */
edit("src/h5/clipboard-shim.ts", (s) => {
  if (s.includes("export async function readText")) return s;
  return 'export async function readText(): Promise<string> {\n  try {\n    return await navigator.clipboard.readText();\n  } catch {\n    return "";\n  }\n}\n\n' + s;
});

/* 3. Settings.tsx：上游 SettingsSection 新增必填 group（DOM id 后缀） */
edit("src/features/settings/Settings.tsx", (s) =>
  s.replace(/<SettingsSection title=\{title\}/g, '<SettingsSection group={title} title={title}'),
);

/* 4. Profile.tsx：H5 桌面没有 DesktopRail，设置入口必须放在「我的」页。
 *    v3.8.2 桌面分支只有标题，没有设置按钮，补一个；移动端上游已有，保持不动。 */
edit("src/features/account/Profile.tsx", (s) => {
  if (!/import\s*\{[^}]*\bisH5\b[^}]*\}\s*from\s*["']\.\.\/\.\.\/transport["']/.test(s)) {
    s = s.replace(
      'import { api, APP_VERSION, fmt, fmtTime, isMobile, platform } from "../../shared/api/api";',
      'import { api, APP_VERSION, fmt, fmtTime, isMobile, platform } from "../../shared/api/api";\nimport { isH5 } from "../../transport";',
    );
  }
  // 桌面分支补 H5 设置入口（isMobile=false 的桌面端，含 H5 桌面）
  const marker = `            <h1 className="ios-page-title text-on">{tr("nav.profile")}</h1>
            {compactDesktop && !user && (`;
  const injection = `            <h1 className="ios-page-title text-on">{tr("nav.profile")}</h1>
            {/* H5 桌面无 DesktopRail，设置入口放在「我的」页 */}
            {isH5 && (
              <Button onClick={() => push({ kind: "settings" })} aria-label={tr("nav.settings")}
                className="ml-auto inline-flex items-center justify-center h-9 w-9 rounded-full pressable">
                <ISettingsF size={19} />
              </Button>
            )}
            {compactDesktop && !user && (`;
  if (s.includes(marker) && !s.includes('{isH5 && (\n              <Button onClick={() => push({ kind: "settings" })}')) {
    s = s.replace(marker, injection);
  }
  return s;
});

/* 4b. main.tsx：H5 网关探针失败时给出可见提示，避免只留下空白页面。
 *     v3.8.2 上游 main 用 runtimeDiagnostics 替代了本地的调试日志，但 probeH5 是 H5 独有。 */
edit("src/main.tsx", (s) => {
  if (s.includes("showH5Error")) return s;
  if (!/import\s*\{[^}]*\bisH5\b[^}]*\}\s*from\s*["']\.\/transport["']/.test(s)) {
    s = s.replace(
      'import { hasAcceptedAgreement } from "./shared/storage/usageAgreement";',
      'import { hasAcceptedAgreement } from "./shared/storage/usageAgreement";\nimport { isH5, probeH5 } from "./transport";',
    );
  }
  const helper = `
/** H5 网关探针失败时给出可见提示，避免只留下空白页面 */
function showH5Error(message: string) {
  console.error("[h5]", message);
  const box = document.createElement("div");
  box.setAttribute("role", "alert");
  box.style.cssText = "position:fixed;z-index:9999;left:50%;top:16px;transform:translateX(-50%);" +
    "max-width:min(92vw,520px);padding:12px 16px;border-radius:12px;background:#2a1416;color:#ffd9d9;" +
    "border:1px solid #6b2b2b;font:13px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;" +
    "box-shadow:0 8px 30px rgba(0,0,0,.4)";
  box.textContent = \`H5 渠道不可用：\${message}\`;
  document.body.appendChild(box);
}
if (isH5) void probeH5().catch((error: unknown) => showH5Error(String(error)));
`;
  const anchor = "const loadAcceptedApp = () => import(\"./app/AcceptedApp\");";
  if (s.includes(anchor)) s = s.replace(anchor, helper + "\n" + anchor);
  return s;
});

/* 4c. H5 一键导入：站点用 hghubx:// scheme，浏览器无法直接唤起；
 *     用 ?import=<url> 查询参数把链接喂给上游 deep-link 流程。 */
edit("src/main.tsx", (s) => {
  if (s.includes("__HG_DEEP_LINK__")) return s;
  const deepLink = `
/* H5 入口把 ?import= 查询参数转成上游 deep-link，复用站点的一键导入链路 */
if (typeof window !== "undefined") {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("import") || params.get("hghubx");
    if (raw && !window.__HG_DEEP_LINK__) window.__HG_DEEP_LINK__ = raw.trim();
  } catch { /* 忽略非法 URL */ }
}
`;
  const anchor = "const loadAcceptedApp = () => import(\"./app/AcceptedApp\");";
  if (s.includes(anchor)) s = s.replace(anchor, deepLink + "\n" + anchor);
  return s;
});

/* 5. i18n 语言包：上游 packs.ts 从 src/shared/i18n/ 相对引用 ../../../i18n/packs/*.json，
 *    该目录在 src/ 外，同步脚本搬不到，单独从 tag 取。 */
for (const name of ["zh-CN.json", "zh-TW.json", "en.json", "th.json"]) {
  const rel = `i18n/packs/${name}`;
  const full = join(root, rel);
  if (!existsSync(full)) {
    mkdirSync(dirname(full), { recursive: true });
    const data = execFileSync("git", ["show", `${config.ref}:${rel}`], { cwd: root });
    writeFileSync(full, data);
    changed.push(rel);
  }
}

/* 6. examples 资源：上游 demoSource.ts 依赖，同步脚本只搬 src/ */
for (const name of ["manifest.json", "source.js"]) {
  const rel = `examples/sources/demo-offline/${name}`;
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  if (!existsSync(full)) {
    const data = execFileSync("git", ["show", `${config.ref}:${rel}`], { cwd: root });
    writeFileSync(full, data);
    changed.push(rel);
  }
}

/* 7. 依赖提示：上游新增依赖需手工安装（避免脚本联网） */
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
for (const [dep, reason] of [
  ["jsqr", "src/shared/lib/qrDecode.ts"],
  ["@material/material-color-utilities", "src/shared/lib/dynamicColor.ts"],
]) {
  if (!pkg.dependencies?.[dep] && existsSync(join(root, reason))) {
    console.warn(`依赖缺失：${reason} 需要 ${dep}，请执行 corepack pnpm add ${dep}`);
  }
}

console.log(changed.length
  ? `H5 适配注入完成，改动：${changed.join("、")}`
  : "H5 适配已就位，无需改动。");
