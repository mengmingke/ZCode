import type { Locale } from "@zcode/shared";

export interface ComposerGitBranchMessages {
  detachedHead: string;
  fallbackBranch: string;
  worktreeBadge: string;
  worktreeLabel: string;
  triggerAriaLabel: string;
  runningBadgeTitle: string;
  runningGuardBanner: string;
  runningGuardSwitchTooltip: string;
  runningGuardCreateTooltip: string;
  copyBranchTooltip: string;
  copyBranchUnavailableTooltip: string;
  copyBranchSuccess: (branchName: string) => string;
  copyBranchFailed: string;
  refreshTooltip: string;
  searchPlaceholder: string;
  localBranchesHeading: string;
  loading: string;
  emptyBranches: string;
  dirtySummary: (count: number) => string;
  createBranchAction: string;
  commitGraphAction: string;
}

// 自定义文案放模块内，按当前语言取值，不合并进官方语言文件（CUSTOM.md 第 5 节）。
const MESSAGES: Partial<Record<Locale, ComposerGitBranchMessages>> = {
  "zh-CN": {
    detachedHead: "游离 HEAD",
    fallbackBranch: "切换分支",
    worktreeBadge: "工作树",
    worktreeLabel: "受管工作树",
    triggerAriaLabel: "当前 Git 分支与分支操作",
    runningBadgeTitle: "任务运行中：可查看、复制、刷新或看图谱，暂不可切换或新建分支",
    runningGuardBanner: "任务运行中，暂不可切换或新建分支",
    runningGuardSwitchTooltip: "任务运行中禁止切换分支，避免污染 Agent 正在修改的工作区",
    runningGuardCreateTooltip: "任务运行中禁止新建并切换分支，请等待当前任务完成",
    copyBranchTooltip: "复制分支名",
    copyBranchUnavailableTooltip: "当前处于游离 HEAD，无分支名可复制",
    copyBranchSuccess: (branchName) => `已复制分支名：${branchName}`,
    copyBranchFailed: "复制分支名失败",
    refreshTooltip: "刷新 Git 分支状态",
    searchPlaceholder: "搜索本地分支…",
    localBranchesHeading: "本地分支",
    loading: "加载中…",
    emptyBranches: "未找到匹配的本地分支",
    dirtySummary: (count) => `${count} 处未提交改动`,
    createBranchAction: "新建分支…",
    commitGraphAction: "查看提交图谱",
  },
  "en-US": {
    detachedHead: "Detached HEAD",
    fallbackBranch: "Switch branch",
    worktreeBadge: "Worktree",
    worktreeLabel: "Managed worktree",
    triggerAriaLabel: "Current Git branch and actions",
    runningBadgeTitle: "Task running: view, copy, refresh or open graph; switching is disabled",
    runningGuardBanner: "Task running — switching or creating branches is disabled",
    runningGuardSwitchTooltip:
      "Switching branches is disabled while the task is running to protect in-progress edits",
    runningGuardCreateTooltip:
      "Creating a branch is disabled while the task is running; wait for completion",
    copyBranchTooltip: "Copy branch name",
    copyBranchUnavailableTooltip: "Detached HEAD — no branch name to copy",
    copyBranchSuccess: (branchName) => `Copied branch name: ${branchName}`,
    copyBranchFailed: "Failed to copy branch name",
    refreshTooltip: "Refresh Git branch status",
    searchPlaceholder: "Search local branches…",
    localBranchesHeading: "Local branches",
    loading: "Loading…",
    emptyBranches: "No matching local branches",
    dirtySummary: (count) => `${count} uncommitted ${count === 1 ? "change" : "changes"}`,
    createBranchAction: "Create branch…",
    commitGraphAction: "View commit graph",
  },
};

export function getComposerGitBranchMessages(locale: Locale | string): ComposerGitBranchMessages {
  return MESSAGES[locale as Locale] ?? MESSAGES["en-US"]!;
}
