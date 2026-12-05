// 顾问状态键归约的回归检查。规则见 docs/custom/advisor.md（§5.3 顾问事件与状态行）。
// 运行：TSX_TSCONFIG_PATH=packages/ui/tsconfig.json node --import tsx --test custom/tests/advisor-reducer.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADVISOR_CONSULT_LIMIT,
  advisorStateSchema,
} from "../../packages/shared/src/zcode-protocol-v4/advisor-state.ts";
import { reduceAdvisorState } from "../../packages/shared/src/zcode-protocol-v4/advisor-reducer.ts";

/**
 * 一条顾问事件的最小信封。归约入参由投影侧合成：字段与 contracts 的 AdvisorConsultPayload 同形，
 * `sequence` 取事件日志的 `event.sequenceNumber`（会话级单调、跨 runtime 稳定）；payload 本身不带序号。
 */
const envelope = (overrides = {}) => ({
  consultId: "consult-1",
  sessionId: "session-1",
  trigger: "step",
  tier: "fast",
  state: "consulting",
  sequence: 1,
  ...overrides,
});

test("首次事件建状态：咨询中，按 sequence 记水位", () => {
  const state = reduceAdvisorState(undefined, envelope());
  assert.ok(state);
  assert.equal(state.lastSequence, 1);
  assert.equal(state.consults.length, 1);
  assert.equal(state.consults[0].consultId, "consult-1");
  assert.equal(state.consults[0].state, "consulting");
  assert.equal(state.truncated, undefined);
});

test("consulting 与终态共用 consultId：合并成一条，终态覆盖进行中", () => {
  const first = reduceAdvisorState(undefined, envelope());
  const second = reduceAdvisorState(
    first,
    envelope({ sequence: 2, state: "approved", verdict: "approve", adviceText: "可以继续" }),
  );
  assert.ok(second);
  assert.equal(second.consults.length, 1);
  assert.equal(second.consults[0].state, "approved");
  assert.equal(second.consults[0].verdict, "approve");
  assert.equal(second.consults[0].adviceText, "可以继续");
  assert.equal(second.lastSequence, 2);
});

test("终态不被迟到的 consulting 覆盖", () => {
  const approved = reduceAdvisorState(undefined, envelope({ sequence: 5, state: "approved" }));
  // 迟到的 consulting（sequence 更大）：终态已定，直接不产 delta。
  assert.equal(reduceAdvisorState(approved, envelope({ sequence: 6, state: "consulting" })), null);
  // 迟到的 consulting（sequence 更小）：水位直接拒收。
  assert.equal(reduceAdvisorState(approved, envelope({ sequence: 4, state: "consulting" })), null);
  // 终态本身仍然可以推进（同一 consultId 的后续结论）。
  const next = reduceAdvisorState(approved, envelope({ sequence: 6, state: "rejected" }));
  assert.ok(next);
  assert.equal(next.consults.length, 1);
  assert.equal(next.consults[0].state, "rejected");
});

test("同 sequence 或更小 sequence 重放：不产 delta", () => {
  const state = reduceAdvisorState(undefined, envelope({ sequence: 3 }));
  assert.ok(state);
  assert.equal(reduceAdvisorState(state, envelope({ sequence: 3 })), null);
  assert.equal(reduceAdvisorState(state, envelope({ sequence: 2 })), null);
  assert.equal(reduceAdvisorState(state, envelope({ sequence: 0 })), null);
});

test("runtime 重启后状态行继续更新：序号取事件日志序号，不随 runtime 重置", () => {
  // 第一个 runtime：事件日志序号 1..2。
  let state = reduceAdvisorState(undefined, envelope({ sequence: 1, consultId: "consult-a" }));
  state = reduceAdvisorState(
    state,
    envelope({ sequence: 2, consultId: "consult-a", state: "approved", verdict: "approve" }),
  );
  assert.ok(state);

  // 重启后的新 runtime：事件日志接着编号（3），状态行照常推进。
  const afterRestart = reduceAdvisorState(
    state,
    envelope({
      sequence: 3,
      consultId: "consult-b",
      state: "advised",
      verdict: "advise",
      adviceText: "先跑测试",
    }),
  );
  assert.ok(afterRestart);
  assert.equal(afterRestart.consults.length, 2);
  assert.equal(afterRestart.lastSequence, 3);
  assert.equal(afterRestart.consults[1].state, "advised");

  // 反例：顾问若自造 per-runtime 序号（重启后从 1 重来），水位闸会拒收，状态行就此冻结。
  assert.equal(
    reduceAdvisorState(state, envelope({ sequence: 1, consultId: "consult-b", state: "advised" })),
    null,
  );
});

test("超过上限时截断并置 truncated：保留最近的若干条", () => {
  let state = undefined;
  for (let index = 1; index <= ADVISOR_CONSULT_LIMIT + 1; index += 1) {
    state = reduceAdvisorState(
      state,
      envelope({ consultId: `consult-${index}`, sequence: index, state: "approved" }),
    );
  }
  assert.ok(state);
  assert.equal(state.consults.length, ADVISOR_CONSULT_LIMIT);
  assert.equal(state.truncated, true);
  // 最新的一条在末尾。
  assert.equal(
    state.consults[state.consults.length - 1].consultId,
    `consult-${ADVISOR_CONSULT_LIMIT + 1}`,
  );
});

test("内容无变化：不产 delta，revision 不抬", () => {
  const state = reduceAdvisorState(undefined, envelope({ sequence: 1, state: "approved" }));
  assert.ok(state);
  assert.equal(reduceAdvisorState(state, envelope({ sequence: 2, state: "approved" })), null);
  // 状态键保持原样（水位不因无效事件前进）。
  assert.equal(state.lastSequence, 1);
});

test("畸形事件：不抛错，无效字段一律丢弃", () => {
  assert.equal(reduceAdvisorState(undefined, envelope({ sequence: Number.NaN })), null);
  assert.equal(reduceAdvisorState(undefined, envelope({ sequence: Infinity })), null);
  assert.equal(reduceAdvisorState(undefined, envelope({ sequence: "3" })), null);
  assert.equal(reduceAdvisorState(undefined, envelope({ consultId: "" })), null);
  assert.equal(reduceAdvisorState(undefined, envelope({ trigger: "nope" })), null);
  assert.equal(reduceAdvisorState(undefined, envelope({ tier: 3 })), null);
  assert.equal(reduceAdvisorState(undefined, envelope({ state: "wat" })), null);

  // 可选字段类型不对：忽略该字段，条目其余部分照常可用。
  const state = reduceAdvisorState(
    undefined,
    envelope({
      sequence: 1,
      adviceText: 42,
      reasoningText: {},
      durationMs: "x",
      model: "bad",
      usage: { input: 1 },
      skipReason: 7,
      verdict: "maybe",
    }),
  );
  assert.ok(state);
  assert.equal(state.consults[0].adviceText, undefined);
  assert.equal(state.consults[0].reasoningText, undefined);
  assert.equal(state.consults[0].durationMs, undefined);
  assert.equal(state.consults[0].model, undefined);
  assert.equal(state.consults[0].usage, undefined);
  assert.equal(state.consults[0].skipReason, undefined);
  assert.equal(state.consults[0].verdict, undefined);
});

test("产出的状态符合协议 schema：冷快照与增量都能解析", () => {
  const state = reduceAdvisorState(
    undefined,
    envelope({
      sequence: 1,
      state: "advised",
      verdict: "advise",
      adviceText: "先跑测试",
      reasoningText: "改动触及核心路径",
      model: { providerId: "zhipu", modelId: "glm-5", reasoningLevel: "high" },
      durationMs: 1200,
      usage: { input: 100, cacheRead: 20, cacheWrite: 5, output: 30, reasoning: 7 },
    }),
  );
  assert.ok(state);
  const parsed = advisorStateSchema.safeParse(state);
  assert.equal(parsed.success, true);
});
