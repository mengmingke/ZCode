// 自定义 UI 的静态预览：用仓库真实的 Tailwind 构建管线编译 packages/ui/src/styles.css，
// 配一份仿照官方组件类名的页面，并把状态栏组件用 SSR 渲染成真实标记。
// 本机装不了 Electron、起不了桌面端时，用它核对主题与状态栏的观感。
// 运行：node custom/tools/preview-custom-ui.mjs   → 打印生成的页面路径（在 node_modules/.cache 下，不入库）
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toolPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(toolPath), "../..");

// 状态栏组件是 TSX，需要 tsx 与 ui 的 tsconfig（JSX 运行时、@/ 别名）。用 tsx 重新执行自己，命令保持最短。
if (!process.execArgv.includes("--import") && !process.execArgv.includes("--import=tsx")) {
  const rerun = spawnSync(process.execPath, ["--import", "tsx", toolPath], {
    stdio: "inherit",
    cwd: repoRoot,
    env: { ...process.env, TSX_TSCONFIG_PATH: "packages/ui/tsconfig.json" },
  });
  process.exit(rerun.status ?? 1);
}

const { build } = await import("vite");
const { default: tailwindcss } = await import("@tailwindcss/vite");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { StatusBarView } =
  await import("../../packages/ui/src/custom/model-status-bar/StatusBarView.tsx");
const { ComposerFooterRowView, ComposerGitBranchTriggerView } =
  await import("../../packages/ui/src/custom/composer-git-branch/ComposerGitBranchTriggerView.tsx");
const { resolveComposerGitBranchModel } =
  await import("../../packages/ui/src/custom/composer-git-branch/logic.ts");
const { getComposerGitBranchMessages } =
  await import("../../packages/ui/src/custom/composer-git-branch/messages.ts");

const outDir = path.join(repoRoot, "node_modules", ".cache", "zcode-custom-preview");
await mkdir(outDir, { recursive: true });

// 1. 用 @tailwindcss/vite 编译官方样式表（含自定义主题的 @import）。
const entryFile = path.join(outDir, "entry.js");
await writeFile(
  entryFile,
  `import ${JSON.stringify(path.join(repoRoot, "packages", "ui", "src", "styles.css"))};\n`,
);
const built = await build({
  configFile: false,
  envFile: false,
  root: outDir,
  logLevel: "warn",
  plugins: [tailwindcss()],
  build: { write: false, minify: false, rollupOptions: { input: entryFile } },
});
const outputs = (Array.isArray(built) ? built : [built]).flatMap((result) => result.output);
const css = outputs.find(
  (output) => output.type === "asset" && output.fileName.endsWith(".css"),
)?.source;
if (typeof css !== "string") throw new Error("没有产出 CSS，Tailwind 构建失败");
// 自定义主题靠 @import 进样式表，状态栏靠容器查询收放分段；两者都必须真的进了产物。
const requiredRules = [
  ["液态玻璃样式", "html.theme-liquid-glass.dark"],
  ["状态栏容器查询", "@container not (min-width: 27rem)"],
  ["底栏分支容器查询", "@container composer-footer not (min-width: 30rem)"],
];
const missing = requiredRules.filter(([, rule]) => !css.includes(rule)).map(([name]) => name);
if (missing.length > 0) throw new Error(`构建出的 CSS 缺少：${missing.join("、")}`);

// 2. 状态栏用真实组件渲染。
const LABELS = {
  firstToken: "首 token",
  output: "out",
  round: (rounds) => `第 ${rounds} 轮`,
  input: "输入",
  cacheHit: "命中",
  averageHitRate: "平均命中",
  totalOutput: "累出",
};
const RUNNING = {
  running: true,
  ttftMs: 3200,
  tokensPerSecond: 110,
  turnOutputTokens: 2100,
  rounds: 3,
  inputTokens: 15_000_000,
  cacheReadTokens: 15_000_000,
  cacheHitRate: 0.9701,
  outputTokens: 119_000,
  empty: false,
};
const GIT_MESSAGES = getComposerGitBranchMessages("zh-CN");
const footerRow = (
  model,
  {
    branchName = "custom/main",
    headRefType = "branch",
    isWorktree = false,
    isRunning = model.running,
    dirtyFileCount = 0,
  } = {},
) => {
  const gitModel = resolveComposerGitBranchModel({
    gitSummary: { branchName, headRefType, ahead: 1, behind: 0 },
    dirtyFileCount,
    isWorktree,
    isRunning,
    messages: GIT_MESSAGES,
  });
  return renderToStaticMarkup(
    createElement(ComposerFooterRowView, {
      left: createElement(ComposerGitBranchTriggerView, {
        model: gitModel,
        messages: GIT_MESSAGES,
      }),
      right: createElement(StatusBarView, { model, labels: LABELS, embedded: true }),
    }),
  );
};
const statusBar = (model) => footerRow(model);

// 3. 仿照官方组件类名的页面骨架：侧栏、对话区、消息、输入卡片、浮层。
const COMPOSER_CARD =
  "rounded-2xl border-[0.5px] border-input-border bg-input backdrop-blur-md p-3 shadow-(--shadow-composer-soft)";
const PILL =
  "inline-flex h-8 items-center gap-1.5 rounded-full border-[0.5px] border-input-border bg-input px-3 text-ui-base text-foreground";
const TOOL_ROW =
  "mt-2 inline-flex items-center gap-2 rounded-md bg-surface px-2 py-1 text-ui-xs text-foreground-subtle";
function shell({ blank = false, statusHtml = statusBar(RUNNING) } = {}) {
  return `
<div class="relative flex h-full min-h-0 w-full overflow-hidden" data-workspace-shell="true">
  <aside class="flex w-64 flex-none flex-col overflow-hidden border-r border-border/50" data-workspace-sidebar-panel="true">
    <div class="flex h-12 shrink-0 items-center px-4 text-ui-base font-medium text-foreground">工作区</div>
    <nav class="flex flex-col gap-0.5 px-2 text-ui-sm">
      <button class="flex w-full items-center gap-2 rounded-lg bg-selected px-2 py-1.5 text-left text-foreground">排查接口超时</button>
      <button class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-foreground-subtle hover:bg-hover">整理周报素材</button>
      <button class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-foreground-subtle hover:bg-hover">重构登录流程</button>
      <div class="mt-3 flex items-center rounded-lg border-[0.5px] border-border bg-card px-2 py-1.5 text-foreground-subtle">卡片：今日用量 42%</div>
    </nav>
    <div class="mt-auto flex items-center justify-between p-3 text-ui-sm text-foreground-subtle">
      <span>main</span>
      <span class="rounded-full bg-tag px-2 py-0.5 text-foreground">GLM-5.4</span>
    </div>
  </aside>
  <main class="flex h-full min-h-0 flex-1 flex-col bg-background">
    <section class="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background border-[0.5px] border-border" data-workspace-conversation-frame="true">
      <header class="flex h-12 w-full shrink-0 items-center justify-between border-b border-border/50 px-4 text-ui-base text-foreground">
        <span class="font-medium">排查接口超时</span>
        <span class="text-foreground-subtle">3 轮 · 12 个文件</span>
      </header>
      ${
        blank
          ? ""
          : `
      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-8 py-5">
        <div class="flex justify-end">
          <div class="max-w-[70%] rounded-2xl bg-user-message-bubble px-3 py-2 text-ui-base text-foreground">帮我看看这个接口为什么超时</div>
        </div>
        <div class="max-w-[86%] text-ui-base leading-6 text-foreground">
          我先读一下实现，再对照网关的日志。
          <pre class="mt-2 overflow-hidden rounded-lg border border-border bg-card p-3 text-ui-sm text-foreground">await fetch(url, { signal: AbortSignal.timeout(5000) });</pre>
          <div class="mt-2 flex flex-wrap gap-2">
            <span class="${TOOL_ROW}">Read · src/api/client.ts</span>
            <span class="${TOOL_ROW}">Grep · timeout</span>
          </div>
        </div>
        <div class="rounded-xl border border-border bg-card p-3 text-ui-base text-foreground">
          <div class="font-medium">已定位</div>
          <div class="mt-1 text-ui-sm text-foreground-subtle">网关 30 秒才返回，客户端 5 秒就超时了。</div>
        </div>
      </div>
      <div class="pointer-events-none sticky bottom-0 z-20 flex w-full justify-center">
        <div class="pointer-events-auto relative z-10 w-full shrink-0 px-2 pb-2">
          <div class="@container/composer w-full">
            <div class="${COMPOSER_CARD}">
              <div class="min-h-10 text-ui-base text-foreground-subtle">继续输入以排队后续修改</div>
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2"><span class="${PILL}">完全访问</span><span class="${PILL}">电脑操作</span></div>
                <div class="flex items-center gap-2 text-ui-base"><span class="size-2 rounded-full bg-success"></span><span class="text-foreground">GLM-5.4 高</span></div>
              </div>
            </div>
            ${statusHtml}
          </div>
        </div>
      </div>`
      }
    </section>
  </main>
</div>
${
  blank
    ? ""
    : `
<div class="absolute z-30 w-60 rounded-lg border border-border bg-popover p-1 text-ui-base text-popover-foreground shadow-md" style="right:32px;top:64px">
  <div class="rounded-sm bg-menu-hover px-2 py-1.5">GLM-5.4</div>
  <div class="px-2 py-1.5 text-foreground-subtle">GLM-5.4 Air</div>
  <div class="mx-1 my-1 border-t border-border"></div>
  <div class="px-2 py-1.5">管理模型…</div>
</div>
<div class="absolute z-30 rounded-md bg-tooltip px-2 py-1 text-ui-xs text-tooltip-foreground" style="left:600px;bottom:120px">提示：这是浮层</div>`
}
`;
}

const SETTINGS = `
<div class="mx-auto" style="position:absolute;left:50%;top:40px;width:640px;max-width:calc(100% - 48px);transform:translateX(-50%)">
  <h3 class="text-ui-lg font-semibold text-foreground">自定义</h3>
  <h4 class="mt-4 text-ui-base font-semibold text-foreground">外观</h4>
  <div class="mt-3 rounded-xl border border-border bg-card">
    <div class="grid grid-cols-[minmax(0,1fr)_192px] items-center gap-4 border-t border-border px-4 py-3">
      <div class="min-w-0"><div class="text-ui-base text-foreground">液态玻璃</div><div class="text-ui-sm text-foreground-subtle">在深色主题上叠加半透明玻璃表面与极光背景</div></div>
      <div class="flex justify-end">
        <button type="button" role="switch" aria-checked="true" data-state="checked" data-slot="switch" data-size="default" class="p-px peer group/switch relative inline-flex shrink-0 items-center rounded-full transition-all outline-none data-checked:bg-primary data-[size=default]:h-[18px] data-[size=default]:w-[32px]">
          <span data-slot="switch-thumb" data-state="checked" class="pointer-events-none block rounded-full bg-primary-foreground ring-0 transition-transform group-data-[size=default]/switch:size-4 group-data-[size=default]/switch:data-checked:translate-x-[calc(100%-2px)]"></span>
        </button>
      </div>
    </div>
    <div class="grid grid-cols-[minmax(0,1fr)_192px] items-center gap-4 border-t border-border px-4 py-3">
      <div class="min-w-0"><div class="text-ui-base text-foreground">背景图片</div></div>
      <button class="inline-flex h-9 w-full items-center rounded-md border border-input-border bg-input px-3 text-ui-base text-foreground">选择图片…</button>
    </div>
  </div>
  <h4 class="mt-4 text-ui-base font-semibold text-foreground">桌宠</h4>
  <div class="mt-3 rounded-xl border border-border bg-card p-4 text-ui-base text-foreground">请以独立模式启动 dsh-pet，然后重试。</div>
</div>
`;

function statusBarGallery(model, title) {
  return `
<div class="mx-auto mt-10 w-[760px] max-w-full">
  <div class="mb-4 text-ui-base text-foreground">${title}</div>
  ${[720, 420, 320, 240]
    .map(
      (width) => `
  <div class="mb-3 rounded-xl border border-border p-2" style="width:${width}px">
    <div class="mb-1 text-ui-xs text-foreground-subtlest">${width}px</div>
    <div class="${COMPOSER_CARD}"><div class="min-h-6 text-ui-base text-foreground-subtle">继续输入</div></div>
    ${statusBar(model)}
  </div>`,
    )
    .join("")}
</div>`;
}

const page = (htmlClasses, title, body) => `<!doctype html>
<html class="${htmlClasses}" lang="zh-CN" style="color-scheme:${htmlClasses.includes(" dark") || htmlClasses.endsWith("dark") ? "dark" : "light"}">
<head><meta charset="utf-8"><title>${title}</title><style>${css}</style>
<style>html,body{height:100%}body{overflow:hidden}</style></head>
<body><div id="root" class="relative h-full">${body}</div></body></html>`;

const pages = {
  "liquid-glass.html": page("dark theme-zai-dark theme-liquid-glass", "液态玻璃", shell()),
  "zai-dark.html": page("dark theme-zai-dark", "Zai Dark（对照）", shell()),
  "zai-light.html": page("theme-zai-light", "Zai Light（对照）", shell()),
  "settings-liquid-glass.html": page(
    "dark theme-zai-dark theme-liquid-glass",
    "设置 → 自定义",
    shell({ blank: true }) + SETTINGS,
  ),
  "status-bar-dark.html": page(
    "dark theme-zai-dark",
    "状态栏（Zai Dark）",
    statusBarGallery(RUNNING, "生成中") +
      statusBarGallery({ ...RUNNING, running: false }, "已结束"),
  ),
  "status-bar-light.html": page(
    "theme-zai-light",
    "状态栏（Zai Light）",
    statusBarGallery(RUNNING, "生成中") +
      statusBarGallery({ ...RUNNING, running: false }, "已结束"),
  ),
  "status-bar-liquid-glass.html": page(
    "dark theme-zai-dark theme-liquid-glass",
    "状态栏（液态玻璃）",
    statusBarGallery(RUNNING, "生成中") +
      statusBarGallery({ ...RUNNING, running: false }, "已结束"),
  ),
};
for (const [name, html] of Object.entries(pages)) {
  await writeFile(path.join(outDir, name), html);
}
console.log(
  `CSS ${(css.length / 1024).toFixed(0)} KB，液态玻璃样式与状态栏容器查询都在产物里。生成的页面：`,
);
for (const name of Object.keys(pages)) console.log(path.join(outDir, name));
