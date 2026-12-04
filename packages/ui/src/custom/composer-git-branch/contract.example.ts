import type { ComposerGitBranchDockProps } from "./contract.js";

/**
 * 调用方在 SessionPane 的 `{composerNode}` 之后挂载：
 * 左侧渲染 Git 分支胶囊与操作菜单，右侧透传 ModelStatusBar。
 */
export const exampleComposerGitBranchDockProps: ComposerGitBranchDockProps = {
  workspacePath: "/path/to/workspace",
  scopeKey: '["",null,"/path/to/workspace"]',
  gitSummary: null,
  dirtyFileCount: 0,
  isWorktree: false,
  isRunning: false,
  isDraft: false,
  hasDraftComposerHeader: false,
  isOfficeMode: false,
};
