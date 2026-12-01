/**
 * 上游前端同步工具（一劳永逸版）：
 *   默认 dry-run，只分析并输出报告，不改工作区；
 *   --apply 按 sync.config.json 搬运 src/，保留本地 H5 适配层与显式覆盖文件。
 *
 * 两个前提：
 *   1. 上游 main 会被 force push 重写历史，所以只认 tag，不认分支 HEAD；
 *   2. tauri 调用由 vite.config.ts 的 alias 在构建期替换，源码无需手工适配。
 */
import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const config = JSON.parse(readFileSync(join(root, "sync.config.json"), "utf8"));

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const refArg = args.find((a) => a.startsWith("--ref="));
const ref = refArg ? refArg.slice(6) : config.ref;
const reportArg = args.find((a) => a.startsWith("--report="));
const reportPath = reportArg
  ? reportArg.slice(9)
  : join(tmpdir(), "hghub-upstream-sync-report.md");

// tag 名只允许安全字符，避免拼进 shell 造成注入
if (!/^[A-Za-z0-9._/-]+$/.test(ref)) {
  console.error(`ref 含非法字符: ${ref}`);
  process.exit(1);
}

const git = (...argv) => execFileSync("git", argv, {
  cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
});

/* ── 1. 前置校验 ─────────────────────────────────────────── */
// 拒绝分支 HEAD：上游强推会让分支引用漂移，tag 才是稳定锚点
let tagCommit = "";
try {
  tagCommit = git("rev-parse", "-q", "--verify", `refs/tags/${ref}^{commit}`).trim();
} catch {
  console.error(`ref "${ref}" 不是已存在的本地 tag。请先 git fetch ${config.upstreamRemote} --tags，并改用 tag（禁止用分支 HEAD）。`);
  process.exit(1);
}

// 工作区必须干净，否则 apply 时无法回滚
if (apply) {
  const status = git("status", "--porcelain");
  if (status.trim()) {
    console.error("工作区有未提交改动，--apply 前请先提交或 stash：\n" + status);
    process.exit(1);
  }
}

/* ── 2. 导出上游 src/ 快照 ───────────────────────────────── */
console.log(`上游 tag: ${ref} @ ${tagCommit.slice(0, 8)}`);
// tag 已在本地即可继续；网络抖动不应阻塞同步，本地 tag 不会漂移
try {
  git("fetch", config.upstreamRemote, "--prune", "--tags");
} catch (err) {
  console.warn(`fetch 失败，改用本地已有 tag：${String(err.stderr || err.message).trim()}`);
}

const tmp = mkdtempSync(join(tmpdir(), "hghub-sync-"));
execSync(`git archive "${ref}" "${config.sourceDir}" | tar -x -C "${tmp}"`, {
  cwd: root, stdio: ["ignore", "pipe", "pipe"],
});
const upstreamSrc = join(tmp, config.sourceDir);
const localSrc = join(root, config.sourceDir);

/* ── 3. 分类 ─────────────────────────────────────────────── */
function listFiles(dir, base = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(relative(base, full).split(sep).join("/"));
  }
  return out;
}

const isExcluded = (p) => config.exclude.some((x) => p === x || p.startsWith(x));
const isKept = (p) => config.keepLocal.some((x) => p === x || p.startsWith(x));
const isOverride = (p) => config.localOverrides.some((x) => p === x || p.startsWith(x));
const hash = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

const upFiles = listFiles(upstreamSrc).filter((p) => !isExcluded(p));
const localFiles = listFiles(localSrc);
const upSet = new Set(upFiles);
const localSet = new Set(localFiles);

const diffHash = (p) => {
  const a = join(upstreamSrc, p);
  const b = join(localSrc, p);
  return existsSync(a) && existsSync(b) && hash(a) !== hash(b);
};

const toAdd = upFiles.filter((p) => !localSet.has(p));
const toUpdate = upFiles.filter((p) => localSet.has(p) && !isKept(p) && !isOverride(p) && diffHash(p));
const toDelete = localFiles.filter((p) => !upSet.has(p) && !isKept(p) && !isOverride(p));
const keptLocal = localFiles.filter((p) => isKept(p) || isOverride(p));
const unchanged = upFiles.filter((p) => localSet.has(p) && !diffHash(p));

/* ── 4. 报告 ─────────────────────────────────────────────── */
const group = (files) => {
  const out = new Map();
  for (const f of files) {
    const parts = f.split("/");
    const g = parts.length > 1 ? parts.slice(0, 2).join("/") : "(root)";
    if (!out.has(g)) out.set(g, []);
    out.get(g).push(f);
  }
  return [...out.entries()].sort((a, b) => a[0].localeCompare(b[0]));
};
const render = (files) => group(files)
  .map(([g, list]) => `  **${g}**（${list.length}）\n` + list.map((f) => `  - \`${f}\``).join("\n"))
  .join("\n\n");

const report = `# 上游同步报告：${ref}

> 基准：本地 \`master\@${git("rev-parse", "--short", "HEAD").trim()}\` vs \`${ref}\@${tagCommit.slice(0, 8)}\`
> 生成：${new Date().toISOString()}　|　配置文件：\`sync.config.json\`

## 结论

- 上游 tag \`${ref}\` 可用（分支 HEAD 因强推被拒）。
- 本次将同步：新增 ${toAdd.length} / 更新 ${toUpdate.length} / 删除 ${toDelete.length} / 未变 ${unchanged.length} / 保留本地 ${keptLocal.length}。
- tauri 调用无需手工处理：\`vite.config.ts\` alias 已在构建期替换为 \`h5/\` shim。

## 将新增（${toAdd.length}）

${render(toAdd) || "  无"}

## 将更新（${toUpdate.length}）

${render(toUpdate) || "  无"}

## 将删除（${toDelete.length}）

${render(toDelete) || "  无"}

## 保留本地版本（${keptLocal.length}）

这些文件不会被上游覆盖。如要吸收上游改动，从 \`sync.config.json\` 的 \`keepLocal\` / \`localOverrides\` 中移除对应项。

${render(keptLocal) || "  无"}

## 未改动（${unchanged.length}）

内容一致，无需搬运。

## 决策点

1. \`exclude\` 是否覆盖所有不要的上游目录（当前：${config.exclude.join("、") || "无"}）？
2. \`localOverrides\` 是否遗漏本地特化文件（当前：${config.localOverrides.join("、") || "无"}）？
3. 上游新增依赖是否需要引入（对照上游 \`package.json\`，本工具不同步依赖）？

## 回滚

\`--apply\` 前会自动打本地 tag \`backup/pre-sync-<时间戳>\`。回滚：\`git reset --hard backup/pre-sync-<时间戳>\`。
`;
mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, report, "utf8");

console.log(`\n新增 ${toAdd.length} / 更新 ${toUpdate.length} / 删除 ${toDelete.length} / 未变 ${unchanged.length} / 保留 ${keptLocal.length}`);
console.log(`报告: ${reportPath}`);

/* ── 5. 应用 ─────────────────────────────────────────────── */
if (!apply) {
  console.log("dry-run 完成，未改动工作区。确认报告后加 --apply 执行。");
  process.exit(0);
}

// 自动打回滚点
const backupTag = `backup/pre-sync-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;
git("tag", backupTag);
console.log(`回滚点: ${backupTag}`);

for (const p of [...toAdd, ...toUpdate]) {
  const dest = join(localSrc, p);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(join(upstreamSrc, p), dest);
}
for (const p of toDelete) {
  rmSync(join(localSrc, p));
}

console.log(`已同步 ${toAdd.length + toUpdate.length} 个文件，删除 ${toDelete.length} 个。`);
console.log("下一步：corepack pnpm h5:ci，然后 git diff 复核。");
