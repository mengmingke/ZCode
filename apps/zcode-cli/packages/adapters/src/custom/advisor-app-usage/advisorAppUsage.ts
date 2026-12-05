import type { DatabaseSync } from "node:sqlite";
import type {
  AppUsageDayModelRow,
  AppUsageDayRow,
  AppUsageModelRow,
  AppUsageQueryInput,
  AppUsageQueryResult,
} from "@zcode/contracts";

const DAY_MS = 86_400_000;

/**
 * 顾问应用级用量单列查询（自定义托管模块 cli-advisor-app-usage）。
 *
 * 只统计 `model_usage` 里 `query_source = 'advisor'` 的行，返回结构与官方 `queryAppUsage`
 * 完全同形，因此可以直接交给官方 `buildAppUsageSnapshot` 组装 `AppUsageSnapshot`。
 *
 * 顾问咨询不写 `turn_usage` / `tool_usage`，这两个维度对顾问没有意义：一律置零，
 * 快照里的 totalSessions / totalTurns / toolCallCount / longestSessionMs 因此恒为 0，
 * 顾问用量面板不展示这些指标。
 *
 * 与官方查询一样按固定偏移 `tzOffsetMs` 归本地日：dayIndex = floor((started_at + off) / DAY)。
 */
export async function queryAdvisorAppUsage(
  db: DatabaseSync,
  input: AppUsageQueryInput,
): Promise<AppUsageQueryResult> {
  const { since, until, tzOffsetMs } = input;

  const totals = db
    .prepare(
      `select
         coalesce(sum(computed_total_tokens), 0) as totalTokens,
         coalesce(sum(input_tokens), 0) as inputTokens,
         coalesce(sum(output_tokens), 0) as outputTokens,
         coalesce(sum(reasoning_tokens), 0) as reasoningTokens,
         coalesce(sum(cache_creation_input_tokens), 0) as cacheCreationTokens,
         coalesce(sum(cache_read_input_tokens), 0) as cacheReadTokens,
         count(*) as modelRequestCount,
         coalesce(sum(case when status = 'error' then 1 else 0 end), 0) as modelErrorCount,
         avg(time_to_first_token_ms) as avgTimeToFirstTokenMs
       from model_usage
       where started_at >= ? and started_at <= ? and query_source = 'advisor'`,
    )
    .get(since, until) as Record<string, number | null>;

  const models = db
    .prepare(
      `select
         model_id as modelId,
         coalesce(sum(computed_total_tokens), 0) as totalTokens,
         coalesce(sum(input_tokens), 0) as inputTokens,
         coalesce(sum(output_tokens), 0) as outputTokens,
         count(*) as requestCount
       from model_usage
       where started_at >= ? and started_at <= ? and query_source = 'advisor'
       group by model_id
       order by totalTokens desc`,
    )
    .all(since, until) as unknown as AppUsageModelRow[];

  const days = db
    .prepare(
      `select
         cast((started_at + ?) / ? as integer) as dayIndex,
         coalesce(sum(computed_total_tokens), 0) as totalTokens
       from model_usage
       where started_at >= ? and started_at <= ? and query_source = 'advisor'
       group by dayIndex`,
    )
    .all(tzOffsetMs, DAY_MS, since, until) as Array<{ dayIndex: number; totalTokens: number }>;

  const dayModels = db
    .prepare(
      `select
         cast((started_at + ?) / ? as integer) as dayIndex,
         model_id as modelId,
         coalesce(sum(computed_total_tokens), 0) as totalTokens
       from model_usage
       where started_at >= ? and started_at <= ? and query_source = 'advisor'
       group by dayIndex, model_id`,
    )
    .all(tzOffsetMs, DAY_MS, since, until) as unknown as AppUsageDayModelRow[];

  return {
    totals: {
      totalTokens: Number(totals.totalTokens ?? 0),
      inputTokens: Number(totals.inputTokens ?? 0),
      outputTokens: Number(totals.outputTokens ?? 0),
      reasoningTokens: Number(totals.reasoningTokens ?? 0),
      cacheCreationTokens: Number(totals.cacheCreationTokens ?? 0),
      cacheReadTokens: Number(totals.cacheReadTokens ?? 0),
      modelRequestCount: Number(totals.modelRequestCount ?? 0),
      modelErrorCount: Number(totals.modelErrorCount ?? 0),
      avgTimeToFirstTokenMs:
        totals.avgTimeToFirstTokenMs == null ? null : Number(totals.avgTimeToFirstTokenMs),
    },
    // 顾问不产生轮次与工具事实：置零而不是查主任务表，否则会把主任务用量算进顾问。
    turnTotals: {
      totalSessions: 0,
      totalTurns: 0,
      avgTurnDurationMs: null,
      longestSessionMs: 0,
    },
    toolTotals: { toolCallCount: 0, toolErrorCount: 0 },
    models: models.map((model) => ({
      modelId: model.modelId ?? null,
      totalTokens: Number(model.totalTokens),
      inputTokens: Number(model.inputTokens),
      outputTokens: Number(model.outputTokens),
      requestCount: Number(model.requestCount),
    })),
    tools: [],
    days: days
      .map(
        (row): AppUsageDayRow => ({
          dayIndex: Number(row.dayIndex),
          totalTokens: Number(row.totalTokens),
          turnCount: 0,
          toolCallCount: 0,
        }),
      )
      .sort((a, b) => a.dayIndex - b.dayIndex),
    dayModels: dayModels.map((row) => ({
      dayIndex: Number(row.dayIndex),
      modelId: row.modelId ?? null,
      totalTokens: Number(row.totalTokens),
    })),
  };
}
