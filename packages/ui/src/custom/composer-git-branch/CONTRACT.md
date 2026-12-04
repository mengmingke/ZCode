# composer-git-branch

会话输入框正下方左侧的 Git 分支状态与快捷操作胶囊，与右侧 `model-status-bar` 同行排布。规格见 `docs/custom/composer-git-branch.md`。

不变量：

- 仓库摘要事实源仍是 `App.tsx` 的 `useGitRepository`（通过 `gitSummary` / `onRefreshGit` 注入），本模块不持有第二份 Git 仓库状态。
- 分支列表与切换/新建过程态复用官方 `useGitBranchSwitcher` 与 `GitBranchCreateDialog` / `GitBranchSwitchAssistDialog` / `GitGraphDialog`。
- `isRunning === true` 时保持触发胶囊、复制分支名、手动刷新与提交图谱可用，严格禁止切换分支与新建分支并给出可见说明与 Tooltip。
- 快速同步仅非递归监听 `autoRefreshWatchPaths[0]`（`absoluteGitDir`），忽略 `.git/index` 等非 HEAD 文件并对缺省 `changedPath` 施加冷却窗口，防止 `refresh <-> watcher` 自激回路。
- 非 Git 仓库、办公模式、带 `draftComposerHeader` 的草稿态不渲染左侧胶囊，原样透传右侧指标槽。

与官方代码的交集：`SessionPane` 的 `conversationBottomDockContent` 在 `{composerNode}` 之后以 `ZCODE_CUSTOM_BUILD && !isFloatingPresentation` 门控挂载 `<ComposerGitBranchDock>`。
