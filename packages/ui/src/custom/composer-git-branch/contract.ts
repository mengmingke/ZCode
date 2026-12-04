import type { ReactNode } from "react";
import type { GitRepositorySummary } from "@zcode/shared";

/** 聊天框下方底栏：左侧展示当前 Git 分支与快捷操作，右侧承接模型状态栏。 */
export interface ComposerGitBranchDockProps {
  /** 实际执行 Git 命令的工作目录（worktree 会话为 sessionCwd，普通会话为 workspacePath）。 */
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  /** 会话作用域键，用于切换会话/工作树时隔离分支弹窗状态与异步回包。 */
  scopeKey: string;
  gitSummary?: GitRepositorySummary | null;
  dirtyFileCount: number;
  /** 当前会话是否运行在受管 worktree 目录中。 */
  isWorktree: boolean;
  /** 当前会话是否正在执行任务；为 true 时禁用切换与新建分支操作。 */
  isRunning: boolean;
  isDraft: boolean;
  /** 草稿态输入框顶部是否已展示草稿上下文头（内含分支选择器，避免重复展示）。 */
  hasDraftComposerHeader: boolean;
  isOfficeMode: boolean;
  compactForRemoteControl?: boolean;
  /** 窗格当前是否真实可见；隐藏的 forceMount 标签不启动额外的 .git/HEAD 监听。 */
  visible?: boolean;
  onRefreshGit?: () => void;
  /** 右侧指标槽渲染器；embedded 为 true 时表示与左侧 Git 胶囊同行排布。 */
  renderMetrics?: (embedded: boolean) => ReactNode;
}
