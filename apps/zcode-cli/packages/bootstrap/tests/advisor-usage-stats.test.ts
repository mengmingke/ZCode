import { describe, expect, it, vi } from "vitest";
import type { AppUsageQueryResult } from "@zcode/contracts";
import { getUsageStats } from "../src/zcode-protocol/server-operations.js";

// [custom] cli-advisor-app-usage：usage/stats 的 scope=advisor 分派回归。
// 顾问口径必须走单列查询并复用官方快照构建器；单列查询缺席时返回空快照，绝不回退全应用口径。

function emptyResult(): AppUsageQueryResult {
  return {
    totals: {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      modelRequestCount: 0,
      modelErrorCount: 0,
      avgTimeToFirstTokenMs: null,
    },
    turnTotals: {
      totalSessions: 0,
      totalTurns: 0,
      avgTurnDurationMs: null,
      longestSessionMs: 0,
    },
    toolTotals: { toolCallCount: 0, toolErrorCount: 0 },
    models: [],
    tools: [],
    days: [],
    dayModels: [],
  };
}

function advisorResult(): AppUsageQueryResult {
  const result = emptyResult();
  result.totals = {
    totalTokens: 31,
    inputTokens: 27,
    outputTokens: 4,
    reasoningTokens: 2,
    cacheCreationTokens: 1,
    cacheReadTokens: 3,
    modelRequestCount: 2,
    modelErrorCount: 1,
    avgTimeToFirstTokenMs: 120,
  };
  result.models = [
    { modelId: "model-advisor", totalTokens: 31, inputTokens: 27, outputTokens: 4, requestCount: 2 },
  ];
  return result;
}

function appResult(): AppUsageQueryResult {
  const result = emptyResult();
  result.totals.totalTokens = 196;
  result.totals.modelRequestCount = 4;
  result.turnTotals = {
    totalSessions: 1,
    totalTurns: 3,
    avgTurnDurationMs: 1000,
    longestSessionMs: 5000,
  };
  return result;
}

function contextWith(sessionStore: Record<string, unknown>) {
  return { deps: { sessionStore } } as unknown as Parameters<typeof getUsageStats>[0];
}

describe("getUsageStats scope=advisor", () => {
  it("走顾问单列查询并复用官方快照构建器", async () => {
    const queryAppUsage = vi.fn(async () => appResult());
    const queryAdvisorAppUsage = vi.fn(async () => advisorResult());

    const snapshot = await getUsageStats(
      contextWith({ queryAppUsage, queryAdvisorAppUsage }),
      { range: "7d", timeZone: "UTC", scope: "advisor" },
    );

    expect(queryAdvisorAppUsage).toHaveBeenCalledTimes(1);
    expect(queryAppUsage).not.toHaveBeenCalled();
    expect(snapshot.source).toBe("agent-db");
    expect(snapshot.summary.totalTokens).toBe(31);
    // 顾问不产生轮次与工具事实。
    expect(snapshot.summary.totalSessions).toBe(0);
    expect(snapshot.summary.totalTurns).toBe(0);
    expect(snapshot.summary.toolCallCount).toBe(0);
    expect(snapshot.models[0]).toMatchObject({ modelId: "model-advisor", totalTokens: 31 });
  });

  it("store 未实现单列查询时返回空快照，不回退全应用口径", async () => {
    const queryAppUsage = vi.fn(async () => appResult());

    const snapshot = await getUsageStats(contextWith({ queryAppUsage }), {
      range: "7d",
      timeZone: "UTC",
      scope: "advisor",
    });

    expect(queryAppUsage).not.toHaveBeenCalled();
    expect(snapshot.summary.totalTokens).toBe(0);
    expect(snapshot.models).toEqual([]);
  });

  it("缺省 scope 时行为不变，仍走官方全应用查询", async () => {
    const queryAppUsage = vi.fn(async () => appResult());
    const queryAdvisorAppUsage = vi.fn(async () => advisorResult());

    const snapshot = await getUsageStats(contextWith({ queryAppUsage, queryAdvisorAppUsage }), {
      range: "7d",
      timeZone: "UTC",
    });

    expect(queryAppUsage).toHaveBeenCalledTimes(1);
    expect(queryAdvisorAppUsage).not.toHaveBeenCalled();
    expect(snapshot.summary.totalTokens).toBe(196);
  });

  it("未知 scope 被入参 schema 拒绝", async () => {
    await expect(
      getUsageStats(contextWith({ queryAppUsage: vi.fn(async () => appResult()) }), {
        range: "7d",
        scope: "main",
      }),
    ).rejects.toThrow();
  });
});
