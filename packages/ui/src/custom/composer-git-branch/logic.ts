import type {
  FileWatchEvent,
  GitHeadRefType,
  GitLocalBranchListResult,
  GitRepositorySummary,
} from "@zcode/shared";
import type { ComposerGitBranchMessages } from "./messages.js";

export interface ComposerGitBranchVisibilityInput {
  isDraft: boolean;
  hasDraftComposerHeader: boolean;
  isOfficeMode: boolean;
  gitSummary?: Pick<GitRepositorySummary, "isGitAvailable" | "isRepository"> | null;
}

/**
 * 聊天框下方左侧 Git 分支栏的展示条件：
 * - 非 Git 仓库或 Git 不可用时隐藏；
 * - 办公模式隐藏（与官方 Git 胶囊规则一致）；
 * - 带顶部上下文头的草稿态隐藏，避免与 draftComposerHeader 里的分支选择器重复；
 * - 其余会话（无论工作区干净或有改动）常驻展示。
 */
export function shouldShowComposerGitBranchBar(input: ComposerGitBranchVisibilityInput): boolean {
  if (input.isOfficeMode) return false;
  if (input.isDraft && input.hasDraftComposerHeader) return false;
  return Boolean(input.gitSummary?.isGitAvailable && input.gitSummary?.isRepository);
}

export interface ComposerGitBranchModel {
  branchLabel: string;
  copyableBranchName: string | null;
  headRefType: GitHeadRefType;
  isDetached: boolean;
  isWorktree: boolean;
  ahead: number;
  behind: number;
  aheadBehindText: string | null;
  dirtyFileCount: number;
  isRunning: boolean;
  mutationsDisabled: boolean;
  triggerTooltip: string;
}

export function formatAheadBehind(ahead: number, behind: number): string | null {
  const parts: string[] = [];
  if (ahead > 0) parts.push(`↑${ahead}`);
  if (behind > 0) parts.push(`↓${behind}`);
  return parts.length > 0 ? parts.join(" ") : null;
}

export function resolveComposerGitBranchModel(params: {
  gitSummary: Pick<GitRepositorySummary, "branchName" | "headRefType" | "ahead" | "behind">;
  branchesResult?: Pick<GitLocalBranchListResult, "currentBranchName" | "headRefType"> | null;
  dirtyFileCount: number;
  isWorktree: boolean;
  isRunning: boolean;
  messages: ComposerGitBranchMessages;
}): ComposerGitBranchModel {
  const headRefType = params.branchesResult?.headRefType ?? params.gitSummary.headRefType;
  const rawBranchName = (
    params.branchesResult?.currentBranchName ??
    params.gitSummary.branchName ??
    ""
  ).trim();
  const isDetached = headRefType === "detached";
  const branchLabel = isDetached
    ? params.messages.detachedHead
    : rawBranchName.length > 0
      ? rawBranchName
      : params.messages.fallbackBranch;
  const copyableBranchName = !isDetached && rawBranchName.length > 0 ? rawBranchName : null;
  const ahead = Math.max(0, Math.trunc(params.gitSummary.ahead || 0));
  const behind = Math.max(0, Math.trunc(params.gitSummary.behind || 0));
  const aheadBehindText = formatAheadBehind(ahead, behind);
  const dirtyFileCount = Math.max(0, Math.trunc(params.dirtyFileCount || 0));

  const tooltipParts = [branchLabel];
  if (params.isWorktree) tooltipParts.push(params.messages.worktreeLabel);
  if (aheadBehindText) tooltipParts.push(aheadBehindText);
  if (dirtyFileCount > 0) tooltipParts.push(params.messages.dirtySummary(dirtyFileCount));
  if (params.isRunning) tooltipParts.push(params.messages.runningBadgeTitle);

  return {
    branchLabel,
    copyableBranchName,
    headRefType,
    isDetached,
    isWorktree: params.isWorktree,
    ahead,
    behind,
    aheadBehindText,
    dirtyFileCount,
    isRunning: params.isRunning,
    mutationsDisabled: params.isRunning,
    triggerTooltip: tooltipParts.join(" · "),
  };
}

/** 仅允许直接反映 HEAD / 变基 / 合并分支变化的元数据文件触发快速刷新，忽略 .git/index 防自激。 */
const GIT_HEAD_METADATA_FILES = new Set([
  "HEAD",
  "HEAD.lock",
  "MERGE_HEAD",
  "REBASE_HEAD",
  "CHERRY_PICK_HEAD",
]);

export type GitHeadWatchEventKind = "head" | "unknown" | "ignore";

export function isGitHeadWatchEvent(
  event: Pick<FileWatchEvent, "changedPath">,
): GitHeadWatchEventKind {
  const changedPath = event.changedPath?.trim();
  if (!changedPath) {
    return "unknown";
  }
  const normalized = changedPath.replace(/[\\/]+$/, "");
  const segments = normalized.split(/[\\/]/);
  const basename = segments[segments.length - 1] ?? "";
  return GIT_HEAD_METADATA_FILES.has(basename) ? "head" : "ignore";
}

/** `autoRefreshWatchPaths[0]` 由 gitCliRepo 按 `rev-parse --absolute-git-dir` 生成，主仓与 worktree 均直接包含 HEAD。 */
export function resolveGitHeadWatchDir(
  gitSummary?: Pick<
    GitRepositorySummary,
    "isGitAvailable" | "isRepository" | "autoRefreshWatchPaths"
  > | null,
): string | null {
  if (!gitSummary?.isGitAvailable || !gitSummary.isRepository) return null;
  const firstPath = gitSummary.autoRefreshWatchPaths?.[0]?.path?.trim() ?? "";
  return firstPath.length > 0 ? firstPath : null;
}

export const HEAD_EVENT_DEBOUNCE_MS = 600;
export const HEAD_POST_REFRESH_COOLDOWN_MS = 1_500;
export const UNKNOWN_EVENT_COOLDOWN_MS = 4_000;
export const TURN_END_REFRESH_COOLDOWN_MS = 2_000;
export const FOCUS_REFRESH_COOLDOWN_MS = 5_000;

export function shouldTriggerHeadRefresh(params: {
  kind: GitHeadWatchEventKind;
  now: number;
  lastRefreshAt: number;
  postRefreshCooldownMs?: number;
  unknownCooldownMs?: number;
}): boolean {
  if (params.kind === "ignore") return false;
  const elapsed = params.now - params.lastRefreshAt;
  const requiredCooldown =
    params.kind === "unknown"
      ? (params.unknownCooldownMs ?? UNKNOWN_EVENT_COOLDOWN_MS)
      : (params.postRefreshCooldownMs ?? HEAD_POST_REFRESH_COOLDOWN_MS);
  return elapsed >= requiredCooldown;
}

export function hasBranchSnapshotDrifted(
  summary: Pick<GitRepositorySummary, "branchName" | "headRefType">,
  branchesResult?: Pick<GitLocalBranchListResult, "currentBranchName" | "headRefType"> | null,
): boolean {
  if (!branchesResult) return false;
  return (
    branchesResult.headRefType !== summary.headRefType ||
    (branchesResult.currentBranchName ?? null) !== (summary.branchName ?? null)
  );
}
