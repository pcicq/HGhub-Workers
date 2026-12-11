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

/* 1. api.ts：吸收上游版本后，重新注入 H5 的 /hg 同源网关分支 */
edit("src/shared/api/api.ts", (s) => {
  if (!s.includes('from "../../transport"')) {
    s = s.replace(
      'import { invoke } from "@tauri-apps/api/core";',
      'import { invoke } from "@tauri-apps/api/core";\nimport { isH5 } from "../../transport";',
    );
  }
  if (!/isH5\s*\n?\s*\?\s*"\/hg"/.test(s)) {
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
 *    扫一扫依赖仅移动端渲染的 TvQrSyncModal，保持 isMobile 条件。 */
edit("src/features/account/Profile.tsx", (s) => {
  if (!s.includes('from "../../transport"')) {
    s = s.replace(
      'import { api, APP_VERSION, fmt, isMobile, platform } from "../../shared/api/api";',
      'import { api, APP_VERSION, fmt, isMobile, platform } from "../../shared/api/api";\nimport { isH5 } from "../../transport";',
    );
  }
  const mobileScanBlock = `        {isMobile && (
          <div className="ml-auto flex items-center gap-2">
            <Button onClick={() => setScanOpen(true)} aria-label={tr("扫一扫")}
              className="ios-icon-button">
              <IScan size={17} strokeWidth={1.7} />
            </Button>
            <Button onClick={() => push({ kind: "settings" })} aria-label={tr("设置")}
              className="ios-icon-button">
              <ISettingsF size={19} />
            </Button>
          </div>
        )}`;
  const h5Block = `        {/* H5 桌面无 DesktopRail，设置入口放在「我的」页；扫一扫依赖移动弹层 */}
        {(isMobile || isH5) && (
          <div className="ml-auto flex items-center gap-2">
            {isMobile && (
              <Button onClick={() => setScanOpen(true)} aria-label={tr("扫一扫")}
                className="ios-icon-button">
                <IScan size={17} strokeWidth={1.7} />
              </Button>
            )}
            <Button onClick={() => push({ kind: "settings" })} aria-label={tr("设置")}
              className="ios-icon-button">
              <ISettingsF size={19} />
            </Button>
          </div>
        )}`;
  return s.replace(mobileScanBlock, h5Block);
});

/* 5. examples 资源：上游 demoSource.ts 依赖，同步脚本只搬 src/ */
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

/* 6. 依赖提示：jsqr 被 qrDecode.ts 引用，需手工安装（避免脚本联网） */
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (!pkg.dependencies?.jsqr && existsSync(join(root, "src/shared/lib/qrDecode.ts"))) {
  console.warn("依赖缺失：src/shared/lib/qrDecode.ts 需要 jsqr，请执行 corepack pnpm add jsqr");
}

console.log(changed.length
  ? `H5 适配注入完成，改动：${changed.join("、")}`
  : "H5 适配已就位，无需改动。");
