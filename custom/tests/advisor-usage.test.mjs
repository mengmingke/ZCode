// 顾问用量单列与自定义设置二级菜单的回归检查。
// 规则见 docs/custom/custom-settings.md 与 docs/custom/advisor.md §3.5 / §5.4。
// 运行：node --import tsx --test custom/tests/advisor-usage.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { queryAdvisorAppUsage } from "../../apps/zcode-cli/packages/adapters/src/custom/advisor-app-usage/index.ts";
import { zcodeUsageStatsParamsSchema } from "../../packages/shared/src/zcode-protocol/index.ts";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const NOW = 1_900_000_000_000;

function createUsageDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`create table model_usage (
    id text primary key,
    logical_request_id text not null,
    session_id text not null,
    query_source text not null,
    provider_id text not null,
    model_id text not null,
    status text not null,
    started_at integer not null,
    input_tokens integer not null default 0,
    output_tokens integer not null default 0,
    reasoning_tokens integer not null default 0,
    cache_creation_input_tokens integer not null default 0,
    cache_read_input_tokens integer not null default 0,
    computed_total_tokens integer not null default 0,
    time_to_first_token_ms integer
  )`);
  const insert = db.prepare(`insert into model_usage (
    id, logical_request_id, session_id, query_source, provider_id, model_id, status, started_at,
    input_tokens, output_tokens, reasoning_tokens, cache_creation_input_tokens,
    cache_read_input_tokens, computed_total_tokens, time_to_first_token_ms
  ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const row = (values) =>
    insert.run(
      values.id,
      values.id,
      values.sessionId ?? "s1",
      values.querySource,
      "p",
      values.modelId,
      values.status ?? "completed",
      values.startedAt,
      values.inputTokens ?? 0,
      values.outputTokens ?? 0,
      values.reasoningTokens ?? 0,
      values.cacheCreationTokens ?? 0,
      values.cacheReadTokens ?? 0,
      values.computedTotalTokens ?? 0,
      values.ttftMs ?? null,
    );
  return { db, row };
}

test("顾问应用级单列查询只统计 advisor 行，轮次与工具维度置零", async () => {
  const { db, row } = createUsageDb();
  try {
    row({
      id: "main-1",
      querySource: "main_turn",
      modelId: "model-a",
      startedAt: NOW - 3_000,
      inputTokens: 100,
      outputTokens: 10,
      computedTotalTokens: 110,
    });
    row({
      id: "compact-1",
      querySource: "compact",
      modelId: "model-a",
      startedAt: NOW - 2_000,
      inputTokens: 50,
      outputTokens: 5,
      computedTotalTokens: 55,
    });
    row({
      id: "advisor-1",
      querySource: "advisor",
      modelId: "model-advisor",
      startedAt: NOW - 1_500,
      inputTokens: 20,
      outputTokens: 4,
      reasoningTokens: 2,
      cacheReadTokens: 3,
      cacheCreationTokens: 1,
      computedTotalTokens: 24,
      ttftMs: 120,
    });
    row({
      id: "advisor-2",
      querySource: "advisor",
      modelId: "model-advisor",
      status: "error",
      startedAt: NOW - 1_000,
      inputTokens: 7,
      computedTotalTokens: 7,
    });

    const result = await queryAdvisorAppUsage(db, { since: 0, until: NOW, tzOffsetMs: 0 });

    assert.deepEqual(result.totals, {
      totalTokens: 31,
      inputTokens: 27,
      outputTokens: 4,
      reasoningTokens: 2,
      cacheCreationTokens: 1,
      cacheReadTokens: 3,
      modelRequestCount: 2,
      modelErrorCount: 1,
      avgTimeToFirstTokenMs: 120,
    });
    assert.deepEqual(result.models, [
      {
        modelId: "model-advisor",
        totalTokens: 31,
        inputTokens: 27,
        outputTokens: 4,
        requestCount: 2,
      },
    ]);
    assert.deepEqual(result.turnTotals, {
      totalSessions: 0,
      totalTurns: 0,
      avgTurnDurationMs: null,
      longestSessionMs: 0,
    });
    assert.deepEqual(result.toolTotals, { toolCallCount: 0, toolErrorCount: 0 });
    assert.deepEqual(result.tools, []);
    assert.equal(result.days.length, 1);
    assert.equal(result.days[0].totalTokens, 31);
    assert.equal(result.days[0].turnCount, 0);
    assert.equal(result.days[0].toolCallCount, 0);
    assert.deepEqual(result.dayModels, [
      { dayIndex: result.dayModels[0].dayIndex, modelId: "model-advisor", totalTokens: 31 },
    ]);
  } finally {
    db.close();
  }
});

test("没有顾问行时单列查询返回空结果", async () => {
  const { db, row } = createUsageDb();
  try {
    row({
      id: "main-1",
      querySource: "main_turn",
      modelId: "model-a",
      startedAt: NOW - 3_000,
      inputTokens: 100,
      outputTokens: 10,
      computedTotalTokens: 110,
    });
    const result = await queryAdvisorAppUsage(db, { since: 0, until: NOW, tzOffsetMs: 0 });
    assert.equal(result.totals.totalTokens, 0);
    assert.equal(result.totals.modelRequestCount, 0);
    assert.deepEqual(result.models, []);
    assert.deepEqual(result.days, []);
    assert.deepEqual(result.dayModels, []);
  } finally {
    db.close();
  }
});

test("usage/stats 入参接受 scope=advisor，拒绝未知口径，缺省行为不变", () => {
  assert.deepEqual(zcodeUsageStatsParamsSchema.parse({ range: "7d", scope: "advisor" }), {
    range: "7d",
    scope: "advisor",
  });
  assert.deepEqual(zcodeUsageStatsParamsSchema.parse({ range: "7d", timeZone: "UTC" }), {
    range: "7d",
    timeZone: "UTC",
  });
  assert.throws(() => zcodeUsageStatsParamsSchema.parse({ range: "7d", scope: "main" }));
  assert.throws(() =>
    zcodeUsageStatsParamsSchema.parse({ range: "7d", scope: "advisor", extra: 1 }),
  );
});

test("顾问用量面板固定请求 advisor 口径，并挂在顾问分块里", () => {
  const hook = read("packages/ui/src/custom/advisor-usage/useAdvisorUsageStats.ts");
  assert.match(hook, /scope: "advisor"/);

  const panel = read("packages/ui/src/custom/advisor-usage/AdvisorUsagePanel.tsx");
  // 复用官方图表与热力图，而不是另起一套统计 UI。
  assert.match(panel, /AppUsageDailyModelTrendChart/);
  assert.match(panel, /AppUsageModelUsagePieChart/);
  assert.match(panel, /UsageHeatmap/);

  const section = read("packages/ui/src/custom/custom-settings/CustomSettingsSection.tsx");
  assert.match(section, /SegmentPill/);
  assert.match(section, /AdvisorUsagePanel/);
  // 三个功能各自按二级菜单条件渲染。
  for (const tab of ["appearance", "advisor", "pets"]) {
    assert.match(section, new RegExp(`tab === "${tab}"`));
  }

  // 官方口径不变：官方 hook 不传 scope。
  const official = read("packages/ui/src/hooks/useUsageStats.ts");
  assert.doesNotMatch(official, /scope:\s*"/);
});
