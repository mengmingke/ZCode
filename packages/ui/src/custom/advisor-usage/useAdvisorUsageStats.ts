import { useCallback, useEffect, useRef, useState } from "react";
import type { AppUsageRange, AppUsageSnapshot } from "@zcode/shared";
import { logger } from "@/logger.js";
import { useServices } from "@/hooks/useServices.js";

interface AdvisorUsageStatsState {
  snapshot: AppUsageSnapshot | null;
  loading: boolean;
  error: string | null;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name || String(error);
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) {
      return message;
    }
  }
  return String(error);
}

/**
 * 顾问用量读取：与官方 `useAppUsageStats` 同一条链路（usageStatsService → v4/usage/stats），
 * 只多一个 `scope: "advisor"`，因此口径只含 `query_source='advisor'` 的行。
 * 状态所有者仍是 CLI 用量库；这里只持有当前区间的快照与加载 / 错误态。
 */
export function useAdvisorUsageStats(range: AppUsageRange) {
  const { usageStatsService } = useServices();
  const [state, setState] = useState<AdvisorUsageStatsState>({
    snapshot: null,
    loading: false,
    error: null,
  });
  const requestVersionRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    setState((current) => ({ snapshot: current.snapshot, loading: true, error: null }));
    try {
      const snapshot = await usageStatsService.getAppUsageSnapshot({
        range,
        timeZone,
        scope: "advisor",
      });
      if (requestVersionRef.current !== requestVersion) {
        return;
      }
      setState({ snapshot, loading: false, error: null });
    } catch (error) {
      if (requestVersionRef.current !== requestVersion) {
        return;
      }
      const message = getErrorMessage(error);
      logger.warn("[useAdvisorUsageStats] 读取顾问用量统计失败", {
        range,
        timeZone,
        error: message,
      });
      setState((current) => ({ snapshot: current.snapshot, loading: false, error: message }));
    }
  }, [range, usageStatsService]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { ...state, refresh };
}
