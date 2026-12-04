# 聊天框下方 Git 分支状态栏

## 背景与触发场景

- 官方 ZCode 的会话态分支入口折叠在输入框**上方**的 Git 变更胶囊内，且仅在工作区存在未提交改动时渲染；工作区干净时，任务进行过程中界面上看不到当前所在的 Git 分支，也没有快捷分支操作入口。
- 参考竞品惯例（Cursor Agents Window 在输入框下方左下角常驻分支 chip 并点击弹出搜索/切换/新建/复制分支名，Claude Code Desktop / OpenAI Codex App 在输入框下方控制行放置工作区与分支控件），本功能在自定义构建的聊天框正下方左侧常驻展示当前 Git 分支，并与右侧的 `ModelStatusBar` 共用同一行。

## 数据依据

| 数据 | 来源 | 位置 | 说明 |
| --- | --- | --- | --- |
| 当前分支、HEAD 类型、ahead/behind、Git 元数据路径 | `gitSummary`（`GitRepositorySummary`） | `packages/ui/src/hooks/useGitRepository.ts` | 唯一仓库状态事实源，兼容本地与远程 workspace 及 worktree（`sessionCwd`） |
| 工作区脏文件数 | `gitDirtyFileCount` | `packages/ui/src/v4/SessionPane.tsx` | 展示在菜单头部与当前分支行辅助文案 |
| 是否处于受管 Worktree | `Boolean(sessionWorktreeRoot)` | `packages/ui/src/v4/SessionPane.tsx` | 为 true 时展示 worktree 标签并作用于 `sessionCwd` |
| 任务是否运行中 | `isRunning`（`Boolean(snapshot?.control.canStop)`） | `packages/ui/src/v4/SessionPane.tsx` | 运行中冻结切换与新建分支操作 |
| 本地分支列表、切换、新建、脏工作区辅助提交切换 | `useGitBranchSwitcher` + `GitBranchCreateDialog` + `GitBranchSwitchAssistDialog` | `packages/ui/src/hooks/useGitBranchSwitcher.ts` | 直接复用官方 hook 与弹窗，不复制业务规则 |
| 提交图谱 | `GitGraphDialog` | `packages/ui/src/git-graph/GitGraphDialog.tsx` | 只读视图，任务运行中也可打开 |
| Git 元数据快速监听 | `fileWatcherService`（非递归监听 `autoRefreshWatchPaths[0]`） | `packages/ui/src/hooks/useWorkspaceServices.tsx` | 弥补官方 `useGitAutoRefresh` 60s 防抖带来的外部切分支显示延迟 |

## 产品规则

1. **挂载与构建门控**：仅在 `ZCODE_CUSTOM_BUILD && !isFloatingPresentation` 且非只读视图（存在 `{composerNode}`）时挂载于 `SessionPane.tsx` 的 `{composerNode}` 正下方。未注入 `ZCODE_CUSTOM_BUILD` 的构建被编译期摇掉。
2. **显示条件**：满足以下全部条件时显示左侧 Git 分支入口：
   - `gitSummary?.isGitAvailable && gitSummary.isRepository`（非 Git 仓库或 Git 不可用时隐藏）。
   - 非办公模式（`!isOfficeMode`）。
   - 非“带顶部上下文头的草稿态”（`!(isDraft && hasDraftComposerHeader)`），避免与草稿输入框顶部已有的 `GitBranchSwitcher` / `WorktreeBranchPicker` 重复；分屏无 `draftComposerHeader` 的草稿以及所有已创建的会话常驻显示（无论工作区干净还是有改动）。
3. **与模型状态栏同行排布**：
   - 当 Git 分支入口可见时，渲染单行底栏容器（`@container/composer-footer flex w-full min-w-0 items-center justify-between gap-2 px-2 pb-2 pt-1`）：左侧为 Git 分支胶囊，右侧为 `ModelStatusBar`（以 `embedded` 模式右对齐，外层不再叠加内边距，其自身 `@container` 按剩余宽度自适应收起次要指标）。
   - 当 Git 分支入口隐藏时，不渲染多余包装，直接透传 `ModelStatusBar` 保持原有居中展示。
4. **胶囊视觉与主题兼容**：
   - 与 `ModelStatusBar` 共用 `h-7 rounded-full border-[0.5px] border-border bg-card backdrop-blur-md text-ui-caption` 视觉语言，仅使用语义 token（`DESIGN.md`），兼容浅色、深色、Zai 变体与液态玻璃主题。
   - 展示内容：分支图标（游离 HEAD 时使用 `text-warning` 图标配合文字“游离 HEAD”/“Detached HEAD”，不单靠颜色传义）、当前分支名（超长单行截断，hover Tooltip 显示完整信息）、Worktree 徽标（受管 worktree 会话时显示，极窄容器 `<22rem` 下收起文字保留在 Tooltip 中）、尾部下拉箭头或加载图标。
5. **弹出菜单（Popover）操作集合**：
   - 始终可点击打开（即使任务正在运行），默认向上弹出（`side="top" align="start"`），兼容键盘与窄屏。
   - **头部摘要行**：完整分支名、状态元信息（Worktree / 游离 HEAD / `↑ahead ↓behind` / 未提交改动数）以及两个快捷按钮：
     - **复制分支名**：复制到剪贴板并给出临时勾选态与 toast 反馈；游离 HEAD 无分支名时禁用。
     - **刷新状态**：立即触发 `onRefreshGit()` 并重新拉取本地分支列表，按钮带旋转反馈。
   - **搜索与本地分支列表**：复用 `Command` 搜索过滤与 `matchesGitBranchSearch`，列出全部本地分支并标记当前分支与未提交改动数；空闲时点击即调用 `switchBranch`，若被脏工作区阻塞则走官方 `GitBranchSwitchAssistDialog`（提交后自动重试切换）。
   - **底部操作区**：
     - **新建分支**：打开官方 `GitBranchCreateDialog`，基于当前 HEAD 创建并切换分支。
     - **查看提交图谱**：打开官方 `GitGraphDialog`（只读，任务运行中始终可用）。
6. **任务运行中保护**：
   - `isRunning === true` 时，触发胶囊仍可点击打开，复制分支名、手动刷新与查看提交图谱保持可用。
   - 菜单顶部显示锁定说明条（“任务运行中，暂不可切换或新建分支”），所有本地分支切换项与“新建分支”按钮均禁用并附带 Tooltip 说明原因，同时在事件处理器与 `GitBranchCreateDialog` 提交处做二次代码守卫，防止竞态触发。
7. **更快的 `.git/HEAD` 同步（无自激回路）**：
   - 官方 `useGitAutoRefresh` 为避开 Agent 批量写文件采用 60s 防抖。本模块在可见窗格（`visible !== false`）上仅对 `gitSummary.autoRefreshWatchPaths[0]`（即 `absoluteGitDir`，主仓与 linked worktree 均直接包含 `HEAD`）建立**非递归**监听（`recursive: false`）。
   - 仅当 `FileWatchEvent.changedPath` 命中 `HEAD` / `HEAD.lock` / `MERGE_HEAD` / `REBASE_HEAD` / `CHERRY_PICK_HEAD` 时按 600ms 防抖触发 `onRefreshGit()`；命中 `.git/index` 等普通文件直接忽略，避免 `git status` 刷新索引引发自激回路。
   - 若旧 Host 省略 `changedPath`，启用 4000ms 刷新冷却窗口兜底防自激。
   - 同时在任务结束边沿（`isRunning`: `true -> false`，2000ms 冷却）、窗口恢复聚焦（`window focus` 且可见，5000ms 冷却）以及打开菜单拉取分支列表发现当前分支与 `gitSummary` 不一致时，立即调用 `onRefreshGit()` 同步全局状态。
8. **文案隔离**：所有自定义文案放模块内 `messages.ts`（`zh-CN` / `en-US`，其余语言回退英文），不修改官方语言文件（`CUSTOM.md` §5）。

## 状态所有者与事件顺序

- 仓库摘要的唯一所有者仍是 `App.tsx` 中的 `useGitRepository`（通过 `gitSummary` 与 `onRefreshGit` 下传）。
- 分支切换/新建过程态的唯一所有者是本模块内挂载的 `useGitBranchSwitcher`（按 `scopeKey` 隔离会话并在切换会话时自动丢弃旧异步回包）。
- 本模块不持久化任何数据，不新增 `IGitService` 协议或状态副本。

```text
外部/Agent 改写 .git/HEAD ──(non-recursive watcher, 600ms debounce)──┐
任务结束 isRunning true→false ──(2s cooldown)────────────────────────┤
窗口 focus ──(5s cooldown)───────────────────────────────────────────┼──▶ onRefreshGit() ──▶ useGitRepository ──▶ gitSummary ──▶ 胶囊刷新
菜单打开 loadBranches() 发现分支漂移 ────────────────────────────────┤
用户手动点刷新 / 切分支 / 建分支成功 ────────────────────────────────┘

用户点击切分支/建分支 ──▶ isRunning? ──yes──▶ 禁用 + Tooltip 拦截（仅允许复制/刷新/提交图谱）
                            └──no──▶ useGitBranchSwitcher ──▶ IGitService ──▶ 成功刷新 / 脏阻塞转 AssistDialog
```

## 接口

- `packages/ui/src/custom/composer-git-branch/index.ts` 导出 `ComposerGitBranchDock` 与 `ComposerGitBranchDockProps`。
- `packages/ui/src/custom/model-status-bar/contract.ts` 新增可选属性 `embedded?: boolean`（默认 `false`，为 `true` 时右对齐且去除外层冗余留白）。
- 纯逻辑集中在 `packages/ui/src/custom/composer-git-branch/logic.ts`，纯展示胶囊在 `ComposerGitBranchTriggerView.tsx`，均可被 `custom/tests/` 直接导入验证。

## 接缝

所有官方文件改动均带 `[custom] composer-git-branch` 标记，并登记到 `CUSTOM.md` 第 12 节。

| 文件 | 改动 | 用途 |
| --- | --- | --- |
| `packages/ui/src/v4/SessionPane.tsx` | 新增 1 行 import；在 `{composerNode}` 下方既有自定义块中用 `<ComposerGitBranchDock>` 包裹 `<ModelStatusBar>` | 在输入框下方同行挂载 Git 分支栏与模型状态栏 |

## 不在范围内

- 不扩展 `IGitService` RPC：不含 `fetch`、`pull`、`push`、远端分支检出、`stash`、删除/重命名分支。
- 不新增设置页开关，自定义构建中按产品规则常驻。
- 不修改官方 `GitBranchSwitcher.tsx` 与 `useGitAutoRefresh.ts`。

## 验收场景

| 编号 | 场景 | 预期 | 状态 |
| --- | --- | --- | --- |
| G1 | 回归检查 `TSX_TSCONFIG_PATH=packages/ui/tsconfig.json node --import tsx --test custom/tests/composer-git-branch.test.mjs` | 显示条件、视图模型、运行中保护、`.git/HEAD` 事件过滤与冷却防自激、SSR 胶囊/同行布局、接缝检查全部通过 | 已通过，2026-12-04 |
| G2 | 原有模型状态栏回归 `custom/tests/model-status-bar.test.mjs`（含全量 `custom/tests/` 73 项） | 全部用例继续通过（独立模式与嵌入模式兼容） | 已通过，2026-12-04 |
| G3 | 静态预览 `node custom/tools/preview-custom-ui.mjs` + Edge 浏览器截图 | 深色、浅色、液态玻璃三种主题下，1006px/720px/420px 同行整齐对齐，320px/240px 极窄窗自动折行无截断 | 已执行，2026-12-04 |
| G4 | `pnpm typecheck`、`pnpm lint`（含 React Hooks 检查）、`ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed`、`pnpm docs:stale-phrases:check` | 0 错误，0 新增告警，0 架构违规 | 已通过，2026-12-04 |
| G5 | 桌面真实会话验证（开发版 `pnpm dev:desktop` + CDP 9229 实机交互） | 会话态同行展示、非 Git 仓库隐藏、草稿态去重隐藏、Popover 搜索/复制/刷新/新建分支弹窗/提交图谱均正常且控制台 0 报错；干净工作区、外部终端切分支 600ms 自动刷新与真实运行中锁定待进一步实测 | 部分已实测通过，2026-12-04 |

## 验证记录

2026-12-04，分支 `custom/main`（未提交改动）。环境：Windows，Node 26.13.1，pnpm 10.33.2。

| 检查 | 结果 |
| --- | --- |
| G1 + G2 全部自定义回归 `custom/tests/` | 73/73 通过（含本模块 6 项、模型状态栏 19 项等） |
| G3 静态预览与真实 Edge 截图 | `preview-custom-ui.mjs` 编译出 577 KB CSS，含 `@container composer-footer` 规则；Liquid Glass、Zai Dark、Zai Light 与 720/420/320/240px 截图已人工核对：桌面宽屏与 420px 同行高度一致无重叠，320px/240px 自动折行无文字截断（注：720px 容器右侧留给 `ModelStatusBar` 约 536px 时，既有 `StatusBarView` 的 `30rem` 阈值会导致最末段「累出」略微裁切，为 `StatusBarView` 既有断点边界，本次未改其既有测试契约） |
| G5 桌面开发版实机（`pnpm dev:desktop` + CDP 9229） | 已实机核对并截屏确认：① `aiot_simulate`（`master`）、`ZCode`（`custom/main` + `main`）、`taskMng`（`main`）在会话态输入框正下方左侧展示分支胶囊，与右侧 `ModelStatusBar` 同高同行对齐；② Popover 向上展开、自动聚焦搜索框、展示分支名/ahead/脏改动数、搜索空态提示正常；③ 点击「复制分支名」出现勾选态与顶部 Toast；④ 点击手动刷新成功重拉分支；⑤ 点击「查看提交图谱」打开完整 `Git 图谱` 弹窗，点击「新建分支…」打开 `创建并检出新分支` 弹窗；⑥ 点击「新建任务」草稿态仅保留顶部草稿分支选择器、底部不重复渲染；⑦ 非 Git 仓库（`VibeVideo`、`通信vibe科普视频`）正确隐藏；全程渲染进程控制台 0 报错 |
| `pnpm typecheck` | 通过，0 错误 |
| `pnpm lint` 与改动文件专项 `oxlint` | 退出码 0；本次新增与修改的 19 个自定义文件 0 错误 0 警告，`SessionPane.tsx` 改动行 0 新增警告 |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed` | 通过，0 违规 |
| `pnpm docs:stale-phrases:check` | 通过（2371 文件 0 过时词） |
| 格式 `oxfmt --check`（自定义文件） | 通过 |

未执行（避免改写用户真实工作区未提交代码或发起额外付费模型调用）：在真实桌面端执行实际切分支/建分支写入、外部终端切分支 `.git/HEAD` 600ms 实时刷新、干净工作区实机（本次抽查的 Git 项目均有未提交改动）以及真实任务运行态锁定；上述规则已由回归测试 G1 覆盖。
