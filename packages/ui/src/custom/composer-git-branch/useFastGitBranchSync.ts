import { useEffect, useRef } from "react";
import type { IDisposable } from "@zcode/rpc";
import type { GitRepositorySummary } from "@zcode/shared";
import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";
import {
  FOCUS_REFRESH_COOLDOWN_MS,
  HEAD_EVENT_DEBOUNCE_MS,
  TURN_END_REFRESH_COOLDOWN_MS,
  isGitHeadWatchEvent,
  resolveGitHeadWatchDir,
  shouldTriggerHeadRefresh,
} from "./logic.js";

interface UseFastGitBranchSyncOptions {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  gitSummary?: GitRepositorySummary | null;
  isRunning: boolean;
  enabled: boolean;
  onRefreshGit?: () => void;
}

/**
 * 弥补官方 useGitAutoRefresh（60s 防抖）对外部切分支的显示延迟：
 * 1. 非递归监听 absoluteGitDir（HEAD 直接所在目录），忽略 .git/index 防止 git status 自激回路；
 * 2. 任务结束边沿（isRunning true -> false）与窗口恢复聚焦时按冷却窗口触发刷新。
 */
export function useFastGitBranchSync({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  gitSummary,
  isRunning,
  enabled,
  onRefreshGit,
}: UseFastGitBranchSyncOptions) {
  const { fileWatcherService } = useWorkspaceServices(
    workspacePath,
    remoteSessionId ?? null,
    workspaceIdentity ?? null,
  );
  const headWatchDir = enabled && onRefreshGit ? resolveGitHeadWatchDir(gitSummary) : null;
  const onRefreshRef = useRef(onRefreshGit);
  onRefreshRef.current = onRefreshGit;
  const lastRefreshAtRef = useRef(-Infinity);
  const prevRunningRef = useRef(isRunning);

  const triggerRefresh = (cooldownMs: number) => {
    const refresh = onRefreshRef.current;
    if (!refresh) return;
    const now = Date.now();
    if (now - lastRefreshAtRef.current < cooldownMs) return;
    lastRefreshAtRef.current = now;
    refresh();
  };

  // 非递归监听 .git 顶层目录，快速捕获 HEAD 变化。
  useEffect(() => {
    if (!headWatchDir) return;

    let cancelled = false;
    let subscription: IDisposable | null = null;
    let watcherId: string | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleFromEvent = (changedPath: string | undefined) => {
      const kind = isGitHeadWatchEvent({ changedPath });
      if (kind === "ignore") return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        const now = Date.now();
        if (
          !shouldTriggerHeadRefresh({
            kind,
            now,
            lastRefreshAt: lastRefreshAtRef.current,
          })
        ) {
          return;
        }
        lastRefreshAtRef.current = now;
        onRefreshRef.current?.();
      }, HEAD_EVENT_DEBOUNCE_MS);
    };

    void fileWatcherService
      .watch({ path: headWatchDir, recursive: false })
      .then(({ id }) => {
        if (cancelled) {
          void fileWatcherService.unwatch({ id });
          return;
        }
        watcherId = id;
        subscription = fileWatcherService.onDynamicChange(id)((event) => {
          scheduleFromEvent(event.changedPath);
        });
      })
      .catch((error) => {
        if (cancelled) return;
        logger.debug("[ComposerGitBranch] 非递归监听 .git HEAD 目录失败，继续依赖手动/常规刷新", {
          workspacePath,
          headWatchDir,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      cancelled = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      subscription?.dispose();
      if (watcherId) {
        void fileWatcherService.unwatch({ id: watcherId }).catch(() => {});
      }
    };
  }, [fileWatcherService, headWatchDir, workspacePath]);

  // 任务执行结束后主动同步一次，捕捉 Agent 在本轮里执行的 git switch / checkout。
  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = isRunning;
    if (!enabled || !headWatchDir) return;
    if (wasRunning && !isRunning) {
      triggerRefresh(TURN_END_REFRESH_COOLDOWN_MS);
    }
  }, [enabled, headWatchDir, isRunning]);

  // 窗口从外部终端切回时按冷却刷新。
  useEffect(() => {
    if (!enabled || !headWatchDir || typeof window === "undefined") return;
    const handleFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      triggerRefresh(FOCUS_REFRESH_COOLDOWN_MS);
    };
    window.addEventListener("focus", handleFocus);
    return () => {
      window.removeEventListener("focus", handleFocus);
    };
  }, [enabled, headWatchDir]);
}
