// 聊天框下方 Git 分支状态栏的回归检查。规则见 docs/custom/composer-git-branch.md。
// 运行：TSX_TSCONFIG_PATH=packages/ui/tsconfig.json node --import tsx --test custom/tests/composer-git-branch.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import {
  HEAD_POST_REFRESH_COOLDOWN_MS,
  UNKNOWN_EVENT_COOLDOWN_MS,
  formatAheadBehind,
  hasBranchSnapshotDrifted,
  isGitHeadWatchEvent,
  resolveComposerGitBranchModel,
  resolveGitHeadWatchDir,
  shouldShowComposerGitBranchBar,
  shouldTriggerHeadRefresh,
} from "../../packages/ui/src/custom/composer-git-branch/logic.ts";
import { getComposerGitBranchMessages } from "../../packages/ui/src/custom/composer-git-branch/messages.ts";
import {
  ComposerFooterRowView,
  ComposerGitBranchTriggerView,
} from "../../packages/ui/src/custom/composer-git-branch/ComposerGitBranchTriggerView.tsx";
import { StatusBarView } from "../../packages/ui/src/custom/model-status-bar/StatusBarView.tsx";

const repoSummary = (overrides = {}) => ({
  workspacePath: "/repo",
  repoRoot: "/repo",
  workspaceInRepoPath: "",
  autoRefreshWatchPaths: [{ path: "/repo/.git", recursive: true }],
  branchName: "custom/main",
  trackingBranchName: "mine/custom/main",
  headRefType: "branch",
  ahead: 0,
  behind: 0,
  isDirty: false,
  isGitAvailable: true,
  isRepository: true,
  ...overrides,
});

const ZH = getComposerGitBranchMessages("zh-CN");
const EN = getComposerGitBranchMessages("en-US");

test("显示条件：干净工作区的会话常驻显示；非 Git / 办公模式 / 带顶部头的草稿态隐藏", () => {
  assert.equal(
    shouldShowComposerGitBranchBar({
      isDraft: false,
      hasDraftComposerHeader: true,
      isOfficeMode: false,
      gitSummary: repoSummary({ isDirty: false }),
    }),
    true,
  );
  assert.equal(
    shouldShowComposerGitBranchBar({
      isDraft: true,
      hasDraftComposerHeader: false,
      isOfficeMode: false,
      gitSummary: repoSummary(),
    }),
    true,
  );
  assert.equal(
    shouldShowComposerGitBranchBar({
      isDraft: true,
      hasDraftComposerHeader: true,
      isOfficeMode: false,
      gitSummary: repoSummary(),
    }),
    false,
  );
  assert.equal(
    shouldShowComposerGitBranchBar({
      isDraft: false,
      hasDraftComposerHeader: false,
      isOfficeMode: true,
      gitSummary: repoSummary(),
    }),
    false,
  );
  assert.equal(
    shouldShowComposerGitBranchBar({
      isDraft: false,
      hasDraftComposerHeader: false,
      isOfficeMode: false,
      gitSummary: repoSummary({ isRepository: false }),
    }),
    false,
  );
  assert.equal(
    shouldShowComposerGitBranchBar({
      isDraft: false,
      hasDraftComposerHeader: false,
      isOfficeMode: false,
      gitSummary: null,
    }),
    false,
  );
});

test("视图模型：正常分支、游离 HEAD、Worktree 与运行中保护字段准确派生", () => {
  assert.equal(formatAheadBehind(0, 0), null);
  assert.equal(formatAheadBehind(2, 0), "↑2");
  assert.equal(formatAheadBehind(0, 3), "↓3");
  assert.equal(formatAheadBehind(2, 3), "↑2 ↓3");

  const normal = resolveComposerGitBranchModel({
    gitSummary: repoSummary({ branchName: "feat/git-bar", ahead: 2, behind: 1 }),
    dirtyFileCount: 3,
    isWorktree: true,
    isRunning: false,
    messages: ZH,
  });
  assert.equal(normal.branchLabel, "feat/git-bar");
  assert.equal(normal.copyableBranchName, "feat/git-bar");
  assert.equal(normal.isDetached, false);
  assert.equal(normal.isWorktree, true);
  assert.equal(normal.aheadBehindText, "↑2 ↓1");
  assert.equal(normal.mutationsDisabled, false);
  assert.ok(normal.triggerTooltip.includes("feat/git-bar"));
  assert.ok(normal.triggerTooltip.includes(ZH.worktreeLabel));
  assert.ok(normal.triggerTooltip.includes("↑2 ↓1"));
  assert.ok(normal.triggerTooltip.includes("3 处未提交改动"));

  const detached = resolveComposerGitBranchModel({
    gitSummary: repoSummary({ branchName: null, headRefType: "detached" }),
    dirtyFileCount: 0,
    isWorktree: false,
    isRunning: true,
    messages: ZH,
  });
  assert.equal(detached.branchLabel, "游离 HEAD");
  assert.equal(detached.copyableBranchName, null);
  assert.equal(detached.isDetached, true);
  assert.equal(detached.mutationsDisabled, true);
  assert.ok(detached.triggerTooltip.includes(ZH.runningBadgeTitle));

  // branchesResult 最新快照优先于较旧的 gitSummary。
  const freshSnapshot = resolveComposerGitBranchModel({
    gitSummary: repoSummary({ branchName: "old-branch" }),
    branchesResult: { currentBranchName: "new-branch", headRefType: "branch" },
    dirtyFileCount: 0,
    isWorktree: false,
    isRunning: false,
    messages: EN,
  });
  assert.equal(freshSnapshot.branchLabel, "new-branch");
  assert.equal(freshSnapshot.copyableBranchName, "new-branch");
});

test(".git/HEAD 快速刷新：仅放行 HEAD 元数据，忽略 .git/index 防止自激并遵守冷却窗口", () => {
  assert.equal(isGitHeadWatchEvent({ changedPath: "/repo/.git/HEAD" }), "head");
  assert.equal(isGitHeadWatchEvent({ changedPath: "G:\\repo\\.git\\HEAD.lock" }), "head");
  assert.equal(isGitHeadWatchEvent({ changedPath: "/repo/.git/worktrees/wt1/HEAD" }), "head");
  assert.equal(isGitHeadWatchEvent({ changedPath: "/repo/.git/MERGE_HEAD" }), "head");
  assert.equal(isGitHeadWatchEvent({ changedPath: "/repo/.git/REBASE_HEAD" }), "head");
  assert.equal(isGitHeadWatchEvent({ changedPath: "/repo/.git/index" }), "ignore");
  assert.equal(isGitHeadWatchEvent({ changedPath: "/repo/.git/index.lock" }), "ignore");
  assert.equal(isGitHeadWatchEvent({ changedPath: "/repo/.git/COMMIT_EDITMSG" }), "ignore");
  assert.equal(isGitHeadWatchEvent({ changedPath: undefined }), "unknown");

  assert.equal(shouldTriggerHeadRefresh({ kind: "ignore", now: 99_999, lastRefreshAt: 0 }), false);
  assert.equal(
    shouldTriggerHeadRefresh({
      kind: "head",
      now: 1000 + HEAD_POST_REFRESH_COOLDOWN_MS - 1,
      lastRefreshAt: 1000,
    }),
    false,
  );
  assert.equal(
    shouldTriggerHeadRefresh({
      kind: "head",
      now: 1000 + HEAD_POST_REFRESH_COOLDOWN_MS,
      lastRefreshAt: 1000,
    }),
    true,
  );
  assert.equal(
    shouldTriggerHeadRefresh({
      kind: "unknown",
      now: 1000 + UNKNOWN_EVENT_COOLDOWN_MS - 1,
      lastRefreshAt: 1000,
    }),
    false,
  );
  assert.equal(
    shouldTriggerHeadRefresh({
      kind: "unknown",
      now: 1000 + UNKNOWN_EVENT_COOLDOWN_MS,
      lastRefreshAt: 1000,
    }),
    true,
  );

  assert.equal(resolveGitHeadWatchDir(repoSummary()), "/repo/.git");
  assert.equal(resolveGitHeadWatchDir(repoSummary({ isRepository: false })), null);
  assert.equal(resolveGitHeadWatchDir(repoSummary({ autoRefreshWatchPaths: [] })), null);
});

test("分支漂移检测与多语言回退", () => {
  assert.equal(
    hasBranchSnapshotDrifted(
      { branchName: "main", headRefType: "branch" },
      { currentBranchName: "main", headRefType: "branch" },
    ),
    false,
  );
  assert.equal(
    hasBranchSnapshotDrifted(
      { branchName: "main", headRefType: "branch" },
      { currentBranchName: "feature/a", headRefType: "branch" },
    ),
    true,
  );
  assert.equal(
    hasBranchSnapshotDrifted(
      { branchName: "main", headRefType: "branch" },
      { currentBranchName: null, headRefType: "detached" },
    ),
    true,
  );
  assert.equal(getComposerGitBranchMessages("ja-JP").createBranchAction, EN.createBranchAction);
});

test("SSR 视图：同行布局、胶囊语义标记、Worktree/Detached/Running 状态与容器查询字面量完整", () => {
  const model = resolveComposerGitBranchModel({
    gitSummary: repoSummary({ branchName: "custom/main" }),
    dirtyFileCount: 0,
    isWorktree: true,
    isRunning: true,
    messages: ZH,
  });
  const html = renderToStaticMarkup(
    createElement(ComposerFooterRowView, {
      left: createElement(ComposerGitBranchTriggerView, { model, messages: ZH }),
      right: createElement(StatusBarView, {
        embedded: true,
        model: {
          running: true,
          ttftMs: 1200,
          tokensPerSecond: 88,
          turnOutputTokens: 500,
          rounds: 2,
          inputTokens: 10000,
          cacheReadTokens: 8000,
          cacheHitRate: 0.8,
          outputTokens: 1200,
          empty: false,
        },
        labels: {
          firstToken: "首 token",
          output: "out",
          round: (r) => `第 ${r} 轮`,
          input: "输入",
          cacheHit: "命中",
          averageHitRate: "平均命中",
          totalOutput: "累出",
        },
      }),
    }),
  );

  assert.match(html, /data-testid="composer-footer-row"/);
  assert.match(html, /data-testid="composer-git-branch-trigger"/);
  assert.match(html, /data-branch-worktree="true"/);
  assert.match(html, /data-branch-running-locked="true"/);
  // 运行中触发按钮自身保持可点击，方便查看/复制/刷新/看图谱。
  assert.doesNotMatch(
    html,
    /<button[^>]*data-testid="composer-git-branch-trigger"[^>]*\sdisabled(?:=|[\s>])/,
  );
  assert.ok(html.includes("custom/main"));
  assert.ok(html.includes("工作树"));
  // 右侧嵌入模式右对齐且不再额外套外层内边距。
  assert.match(html, /class="@container flex w-full justify-end" data-testid="model-status-bar"/);
  // 容器查询工具类必须是完整字面量。
  for (const literal of [
    "@container/composer-footer",
    "@max-[30rem]/composer-footer:max-w-44",
    "@max-[22rem]/composer-footer:max-w-32",
    "@max-[22rem]/composer-footer:hidden",
  ]) {
    assert.ok(html.includes(literal), `缺少 ${literal}`);
  }

  const detachedHtml = renderToStaticMarkup(
    createElement(ComposerGitBranchTriggerView, {
      model: resolveComposerGitBranchModel({
        gitSummary: repoSummary({ branchName: null, headRefType: "detached" }),
        dirtyFileCount: 0,
        isWorktree: false,
        isRunning: false,
        messages: ZH,
      }),
      messages: ZH,
    }),
  );
  assert.match(detachedHtml, /data-branch-detached="true"/);
  assert.match(detachedHtml, /text-warning/);
  assert.ok(detachedHtml.includes("游离 HEAD"));
});

test("接缝在位：SessionPane 在输入框正下方通过 ComposerGitBranchDock 同行挂载分支栏与模型状态栏", () => {
  const source = readFileSync(
    new URL("../../packages/ui/src/v4/SessionPane.tsx", import.meta.url),
    "utf8",
  );
  const seam = source.indexOf("{composerNode}");
  const dock = source.indexOf("<ComposerGitBranchDock", seam);
  const statusBar = source.indexOf("<ModelStatusBar", dock);
  assert.ok(seam >= 0 && dock > seam && statusBar > dock, "底栏挂载顺序不符合约定");
  assert.match(source, /\[custom\] composer-git-branch/);
  assert.match(source, /workspacePath=\{sessionCwd \?\? workspacePath\}/);
  assert.match(source, /isWorktree=\{Boolean\(sessionWorktreeRoot\)\}/);
  assert.match(source, /isRunning=\{isRunning\}/);
  assert.match(source, /hasDraftComposerHeader=\{Boolean\(draftComposerHeader\)\}/);
  assert.match(source, /embedded=\{embedded\}/);
});
