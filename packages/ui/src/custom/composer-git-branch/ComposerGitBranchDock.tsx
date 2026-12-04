import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { GitLocalBranchListResult, GitRepositorySummary } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { toast } from "@/components/ui/toast.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.js";
import {
  GitBranchCreateDialog,
  GitBranchSwitchAssistDialog,
} from "@/git-branch-switcher/GitBranchDialogs.js";
import {
  matchesGitBranchSearch,
  resolveGitBranchTriggerLabel,
} from "@/git-branch-switcher/display.js";
import { GitGraphDialog } from "@/git-graph/GitGraphDialog.js";
import { useGitBranchSwitcher } from "@/hooks/useGitBranchSwitcher.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "@/lib/pickerFocus.js";
import { logger } from "@/logger.js";
import {
  CheckIcon,
  CopyIcon,
  GitBranchIcon,
  GitGraph,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import type { ComposerGitBranchDockProps } from "./contract.js";
import {
  hasBranchSnapshotDrifted,
  resolveComposerGitBranchModel,
  shouldShowComposerGitBranchBar,
} from "./logic.js";
import { getComposerGitBranchMessages } from "./messages.js";
import {
  ComposerFooterRowView,
  ComposerGitBranchTriggerView,
} from "./ComposerGitBranchTriggerView.js";
import { useFastGitBranchSync } from "./useFastGitBranchSync.js";

const noopRefresh = () => {};
const COPIED_FEEDBACK_MS = 1_500;

interface ActiveComposerGitBranchBarProps extends Omit<
  ComposerGitBranchDockProps,
  "gitSummary" | "isDraft" | "hasDraftComposerHeader" | "isOfficeMode"
> {
  gitSummary: GitRepositorySummary;
}

function ActiveComposerGitBranchBar({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  scopeKey,
  gitSummary,
  dirtyFileCount,
  isWorktree,
  isRunning,
  compactForRemoteControl = false,
  visible = true,
  onRefreshGit,
  renderMetrics,
}: ActiveComposerGitBranchBarProps) {
  const { locale } = useZCodeIntl();
  const messages = useMemo(() => getComposerGitBranchMessages(locale), [locale]);
  const { gitService } = useServices();
  const commandListRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualRefreshSeqRef = useRef(0);
  const lastDriftSyncedKeyRef = useRef<string | null>(null);

  const [copied, setCopied] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [manualBranchesOverride, setManualBranchesOverride] = useState<{
    scopeKey: string;
    result: GitLocalBranchListResult;
  } | null>(null);
  const [gitGraphDialogOpen, setGitGraphDialogOpen] = useState(false);

  const graphScope = JSON.stringify([scopeKey, workspacePath]);
  const [renderedGraphScope, setRenderedGraphScope] = useState(graphScope);
  if (renderedGraphScope !== graphScope) {
    setRenderedGraphScope(graphScope);
    setGitGraphDialogOpen(false);
    setCopied(false);
    setManualRefreshing(false);
    setManualBranchesOverride(null);
  }

  const actions = useGitBranchSwitcher({
    workspacePath,
    scopeKey,
    currentBranchName: gitSummary.branchName,
    headRefType: gitSummary.headRefType,
    onRefreshGit: onRefreshGit ?? noopRefresh,
  });

  const {
    open,
    setOpen,
    createDialogOpen,
    setCreateDialogOpen,
    createBranchName,
    setCreateBranchName,
    commitMessage,
    setCommitMessage,
    commitError,
    switchAssistStep,
    switchAssistState,
    branchesResult,
    loadingBranches,
    mutationPending,
    switchBranch,
    createBranchAndSwitch,
    openSwitchCommitDialog,
    closeSwitchAssistDialog,
    commitAndSwitchBranch,
  } = actions;

  useFastGitBranchSync({
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    gitSummary,
    isRunning,
    enabled: visible,
    onRefreshGit,
  });

  const effectiveBranchesResult =
    open && manualBranchesOverride?.scopeKey === scopeKey
      ? manualBranchesOverride.result
      : branchesResult;

  // 打开菜单拉取分支后若发现本地实际 HEAD 已偏离全局 gitSummary，立即补拉一次同步全局状态。
  useEffect(() => {
    if (!open || !onRefreshGit || !effectiveBranchesResult) return;
    if (!hasBranchSnapshotDrifted(gitSummary, effectiveBranchesResult)) {
      lastDriftSyncedKeyRef.current = null;
      return;
    }
    const driftKey = `${scopeKey}:${effectiveBranchesResult.headRefType}:${effectiveBranchesResult.currentBranchName ?? ""}`;
    if (lastDriftSyncedKeyRef.current === driftKey) return;
    lastDriftSyncedKeyRef.current = driftKey;
    onRefreshGit();
  }, [effectiveBranchesResult, gitSummary, onRefreshGit, open, scopeKey]);

  useEffect(() => {
    if (!open) {
      setManualBranchesOverride(null);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open || !effectiveBranchesResult?.branches.length) return;
    const frameId = window.requestAnimationFrame(() => {
      const selectedItem =
        commandListRef.current?.querySelector<HTMLElement>('[data-branch-current="true"]') ?? null;
      selectedItem?.scrollIntoView({ block: "nearest" });
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [effectiveBranchesResult, open]);

  const model = useMemo(
    () =>
      resolveComposerGitBranchModel({
        gitSummary,
        branchesResult: effectiveBranchesResult,
        dirtyFileCount,
        isWorktree,
        isRunning,
        messages,
      }),
    [dirtyFileCount, effectiveBranchesResult, gitSummary, isRunning, isWorktree, messages],
  );

  const switchAssistCurrentBranchLabel = useMemo(() => {
    if (!switchAssistState) return model.branchLabel;
    return resolveGitBranchTriggerLabel({
      headRefType: gitSummary.headRefType,
      currentBranchName: switchAssistState.currentBranchName,
      detachedLabel: messages.detachedHead,
      fallbackLabel: messages.fallbackBranch,
    });
  }, [
    gitSummary.headRefType,
    messages.detachedHead,
    messages.fallbackBranch,
    model.branchLabel,
    switchAssistState,
  ]);

  const branchSearchFilter = useCallback(
    (value: string, search: string) => (matchesGitBranchSearch(value, search) ? 1 : 0),
    [],
  );

  const handleCopyBranchName = useCallback(async () => {
    if (!model.copyableBranchName) return;
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(model.copyableBranchName);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, COPIED_FEEDBACK_MS);
      toast(messages.copyBranchSuccess(model.copyableBranchName));
    } catch (error) {
      logger.warn("[ComposerGitBranch] 复制分支名失败", {
        workspacePath,
        branchName: model.copyableBranchName,
        error: error instanceof Error ? error.message : String(error),
      });
      toast(messages.copyBranchFailed);
    }
  }, [messages, model.copyableBranchName, workspacePath]);

  const handleManualRefresh = useCallback(async () => {
    const seq = manualRefreshSeqRef.current + 1;
    manualRefreshSeqRef.current = seq;
    setManualRefreshing(true);
    onRefreshGit?.();
    try {
      const nextResult = await gitService.getLocalBranches({ workspacePath });
      if (manualRefreshSeqRef.current === seq) {
        setManualBranchesOverride({ scopeKey, result: nextResult });
      }
    } catch (error) {
      logger.warn("[ComposerGitBranch] 手动刷新本地分支列表失败", {
        workspacePath,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (manualRefreshSeqRef.current === seq) {
        setManualRefreshing(false);
      }
    }
  }, [gitService, onRefreshGit, scopeKey, workspacePath]);

  const handleSelectBranch = useCallback(
    (targetBranchName: string) => {
      if (isRunning || mutationPending) return;
      void switchBranch(targetBranchName);
    },
    [isRunning, mutationPending, switchBranch],
  );

  const handleOpenCreateDialog = useCallback(() => {
    if (isRunning || mutationPending) return;
    setOpen(false);
    setCreateDialogOpen(true);
  }, [isRunning, mutationPending, setCreateDialogOpen, setOpen]);

  const handleCreateBranchSubmit = useCallback(() => {
    if (isRunning || mutationPending) return;
    void createBranchAndSwitch();
  }, [createBranchAndSwitch, isRunning, mutationPending]);

  const handleContentKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Tab" || isRunning || mutationPending) return;
      const highlightedItem =
        event.currentTarget.querySelector<HTMLElement>(
          '[data-slot="command-item"][data-selected="true"]:not([data-disabled=true])',
        ) ??
        event.currentTarget.querySelector<HTMLElement>(
          '[data-slot="command-item"]:not([data-disabled=true])',
        );
      if (!highlightedItem) return;
      event.preventDefault();
      highlightedItem.click();
    },
    [isRunning, mutationPending],
  );

  const headerMetaParts = useMemo(() => {
    const parts: string[] = [];
    if (model.isWorktree) parts.push(messages.worktreeLabel);
    if (model.aheadBehindText) parts.push(model.aheadBehindText);
    if (model.dirtyFileCount > 0) parts.push(messages.dirtySummary(model.dirtyFileCount));
    return parts;
  }, [messages, model.aheadBehindText, model.dirtyFileCount, model.isWorktree]);

  const triggerNode = (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <ComposerGitBranchTriggerView
              model={model}
              messages={messages}
              loading={loadingBranches || mutationPending || manualRefreshing}
              disabled={mutationPending}
            />
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {model.triggerTooltip}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={6}
        className={[
          "gap-0 rounded-lg border border-popover-border bg-menu p-0 shadow-md",
          compactForRemoteControl
            ? "w-72 max-w-[calc(100vw-1rem)]"
            : "w-80 max-w-[calc(100vw-1rem)]",
        ].join(" ")}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (isCoarseTouchDevice()) return;
          const target = event.currentTarget;
          if (!(target instanceof HTMLElement)) return;
          target.querySelector<HTMLElement>('[data-slot="command-input"]')?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (
            !shouldRestoreChatInputFocusAfterPickerClose({
              isCoarseTouchDevice: isCoarseTouchDevice(),
            })
          ) {
            return;
          }
          document.querySelector<HTMLElement>('[data-testid="chat-input"]')?.focus();
        }}
      >
        <div className="flex items-start justify-between gap-2 border-b border-border px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <GitBranchIcon
                aria-hidden="true"
                className={[
                  "size-3.5 shrink-0",
                  model.isDetached ? "text-warning" : "text-foreground-subtle",
                ].join(" ")}
              />
              <span
                title={model.branchLabel}
                className="min-w-0 truncate text-ui-base font-medium text-foreground"
              >
                {model.branchLabel}
              </span>
            </div>
            {headerMetaParts.length > 0 ? (
              <p className="mt-0.5 truncate text-ui-xs text-foreground-subtle">
                {headerMetaParts.join(" · ")}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="rounded-md text-foreground-subtle hover:bg-menu-hover hover:text-foreground"
                    disabled={!model.copyableBranchName}
                    aria-label={messages.copyBranchTooltip}
                    onClick={() => {
                      void handleCopyBranchName();
                    }}
                  >
                    {copied ? (
                      <CheckIcon className="size-3.5 text-success" />
                    ) : (
                      <CopyIcon className="size-3.5" />
                    )}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {model.copyableBranchName
                  ? messages.copyBranchTooltip
                  : messages.copyBranchUnavailableTooltip}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-md text-foreground-subtle hover:bg-menu-hover hover:text-foreground"
                  disabled={manualRefreshing || loadingBranches}
                  aria-label={messages.refreshTooltip}
                  onClick={() => {
                    void handleManualRefresh();
                  }}
                >
                  <RefreshCwIcon
                    className={[
                      "size-3.5",
                      manualRefreshing || loadingBranches ? "animate-spin" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {messages.refreshTooltip}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        {isRunning ? (
          <div
            role="status"
            data-testid="composer-git-branch-running-guard"
            className="flex items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-ui-sm text-foreground-subtle"
          >
            <LockIcon aria-hidden="true" className="size-3.5 shrink-0 text-foreground-subtle" />
            <span className="min-w-0 leading-snug">{messages.runningGuardBanner}</span>
          </div>
        ) : null}

        <Command
          className="bg-transparent p-0 text-foreground"
          filter={branchSearchFilter}
          onKeyDown={handleContentKeyDown}
        >
          <CommandInput placeholder={messages.searchPlaceholder} className="h-8" />
          <CommandList ref={commandListRef} className="max-h-56">
            <CommandEmpty className="px-4 py-5 text-ui-sm text-foreground-subtle">
              {loadingBranches ? messages.loading : messages.emptyBranches}
            </CommandEmpty>
            <CommandGroup
              heading={messages.localBranchesHeading}
              className="space-y-0.5 p-1 **:[[cmdk-group-heading]]:px-2.5 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-ui-sm **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-foreground-subtle"
            >
              {(effectiveBranchesResult?.branches ?? []).map((branch) => {
                const isCurrent = !model.isDetached && branch.name === model.copyableBranchName;
                const itemDisabled = mutationPending || isRunning;
                const itemNode = (
                  <CommandItem
                    key={branch.name}
                    value={branch.name}
                    data-checked={isCurrent ? "true" : undefined}
                    data-branch-current={isCurrent ? "true" : undefined}
                    disabled={itemDisabled}
                    className="items-start gap-2.5 rounded-md px-2.5 py-1.5 text-ui-base"
                    onSelect={() => {
                      handleSelectBranch(branch.name);
                    }}
                  >
                    <GitBranchIcon className="mt-0.5 size-3.5 text-foreground-subtle" />
                    <div className="min-w-0 flex-1 flex flex-col gap-0.5 text-left">
                      <div className="truncate text-ui-base font-medium text-foreground">
                        {branch.name}
                      </div>
                      {isCurrent && model.dirtyFileCount > 0 ? (
                        <p className="text-ui-xs text-foreground-subtle">
                          {messages.dirtySummary(model.dirtyFileCount)}
                        </p>
                      ) : null}
                    </div>
                  </CommandItem>
                );

                if (!isRunning) return itemNode;
                return (
                  <Tooltip key={branch.name}>
                    <TooltipTrigger asChild>
                      <span className="block">{itemNode}</span>
                    </TooltipTrigger>
                    <TooltipContent side="right" sideOffset={6}>
                      {messages.runningGuardSwitchTooltip}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>

        <div className="flex flex-col gap-0.5 border-t border-border p-1">
          {isRunning ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="block w-full">
                  <Button
                    type="button"
                    variant="ghost"
                    size="lg"
                    className="w-full justify-start rounded-md px-2 text-foreground hover:bg-menu-hover hover:text-foreground"
                    disabled
                  >
                    <PlusIcon className="size-4 text-foreground-subtle" />
                    {messages.createBranchAction}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={6}>
                {messages.runningGuardCreateTooltip}
              </TooltipContent>
            </Tooltip>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="w-full justify-start rounded-md px-2 text-foreground hover:bg-menu-hover hover:text-foreground"
              disabled={mutationPending}
              onClick={handleOpenCreateDialog}
            >
              <PlusIcon className="size-4 text-foreground-subtle" />
              {messages.createBranchAction}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="lg"
            className="w-full justify-start rounded-md px-2 text-foreground hover:bg-menu-hover hover:text-foreground"
            onClick={() => {
              setOpen(false);
              setGitGraphDialogOpen(true);
            }}
          >
            <GitGraph className="size-4 text-foreground-subtle" />
            {messages.commitGraphAction}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );

  return (
    <>
      <ComposerFooterRowView left={triggerNode} right={renderMetrics?.(true)} />

      <GitBranchCreateDialog
        open={createDialogOpen}
        branchName={createBranchName}
        mutationPending={mutationPending || isRunning}
        onOpenChange={(nextOpen) => {
          setCreateDialogOpen(nextOpen);
          if (!nextOpen) setCreateBranchName("");
        }}
        onBranchNameChange={setCreateBranchName}
        onCancel={() => {
          setCreateDialogOpen(false);
          setCreateBranchName("");
        }}
        onSubmit={handleCreateBranchSubmit}
      />

      <GitGraphDialog
        key={graphScope}
        open={gitGraphDialogOpen}
        workspacePath={workspacePath}
        onOpenChange={setGitGraphDialogOpen}
      />

      <GitBranchSwitchAssistDialog
        step={switchAssistStep}
        state={switchAssistState}
        currentBranchLabel={switchAssistCurrentBranchLabel}
        commitMessage={commitMessage}
        commitError={commitError}
        mutationPending={mutationPending || isRunning}
        onClose={closeSwitchAssistDialog}
        onOpenCommit={openSwitchCommitDialog}
        onCommitMessageChange={setCommitMessage}
        onSubmit={() => {
          if (isRunning || mutationPending) return;
          void commitAndSwitchBranch();
        }}
      />
    </>
  );
}

export function ComposerGitBranchDock({
  isDraft,
  hasDraftComposerHeader,
  isOfficeMode,
  gitSummary,
  renderMetrics,
  ...rest
}: ComposerGitBranchDockProps) {
  const showGitBranch = shouldShowComposerGitBranchBar({
    isDraft,
    hasDraftComposerHeader,
    isOfficeMode,
    gitSummary,
  });

  if (!showGitBranch || !gitSummary) {
    return <>{renderMetrics?.(false) ?? null}</>;
  }

  return (
    <ActiveComposerGitBranchBar {...rest} gitSummary={gitSummary} renderMetrics={renderMetrics} />
  );
}
