// 模型状态栏的回归检查。规则见 docs/custom/model-status-bar.md。
// 运行：node --import tsx --test custom/tests/model-status-bar.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import {
  StatusBarTracker,
  estimateTokens,
  formatHitRate,
  formatLatency,
  formatRate,
  formatTokenCount,
} from "../../packages/ui/src/custom/model-status-bar/metrics.ts";
import { StatusBarView } from "../../packages/ui/src/custom/model-status-bar/StatusBarView.tsx";

const runningTurn = { key: "t1:100", turnId: "t1", state: "running" };
const doneTurn = { ...runningTurn, state: "completedSuccess" };
const noUsage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };

/** 一份投影事实：默认是一轮正在运行、还没有任何用量。 */
const facts = (overrides = {}) => ({
  turn: runningTurn,
  streamRows: [],
  rounds: 1,
  cumulative: noUsage,
  cacheHitRate: null,
  ...overrides,
});
/** 每个字符 0.25 token 的 ASCII 文本。 */
const ascii = (tokens) => "a".repeat(tokens * 4);

test("token 估算：CJK 每字 1，其余每 4 字符 1", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens(ascii(1)), 1);
  assert.equal(estimateTokens("中文"), 2);
  assert.equal(estimateTokens("中a"), 1.25);
});

test("格式化：数量、延迟、速率、命中率", () => {
  assert.deepEqual(
    [0, 999, 1000, 2100, 119_000, 15_200_000, 1_500_000_000, 999_600, 999_949].map(
      formatTokenCount,
    ),
    ["0", "999", "1k", "2.1k", "119k", "15m", "1.5b", "1m", "1m"],
  );
  assert.deepEqual([3200, 37_000, 9_960, -5, 150].map(formatLatency), [
    "3.2s",
    "37s",
    "10s",
    "0s",
    "0.2s",
  ]);
  assert.deepEqual([110.4, 9.96, 9.5, -1].map(formatRate), ["110", "10", "9.5", "0"]);
  assert.deepEqual([0.9701, 0.01005, 1.2, Number.NaN].map(formatHitRate), [
    "97.01%",
    "1.01%",
    "100.00%",
    "0.00%",
  ]);
});

test("本轮：从空行开始观测，首 token 与实时速率先用估算，请求完成后换成精确值", () => {
  const tracker = new StatusBarTracker();
  let model = tracker.update(facts(), 10_000);
  assert.equal(model.running, true);
  assert.equal(model.ttftMs, null);
  assert.equal(model.tokensPerSecond, null);
  assert.equal(model.turnOutputTokens, null);

  // 3.2 秒后首个增量到达。
  model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(3) }] }), 13_200);
  assert.equal(model.ttftMs, 3200);

  // 不足 200 毫秒的样本不出实时速率。
  model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(103) }] }), 13_300);
  assert.equal(model.tokensPerSecond, null);

  model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(203) }] }), 13_400);
  assert.equal(model.tokensPerSecond, 1000);
  assert.equal(model.rateEstimated, true);
  assert.equal(model.turnOutputTokens, 203);

  // 官方请求指标到达：首内容 3.0 秒，生成 3.2 秒。
  tracker.recordRequest({
    requestId: "request-1",
    turnId: "t1",
    outputTokens: 203,
    timeToFirstContentMs: 3000,
    durationMs: 6200,
  });
  model = tracker.update(
    facts({
      turn: { ...doneTurn, outputTokens: 203 },
      streamRows: [{ rowId: 1, text: ascii(203) }],
    }),
    16_200,
  );
  assert.equal(model.running, false);
  assert.equal(model.ttftMs, 3000);
  assert.equal(model.tokensPerSecond, (203 * 1000) / 3200);
  assert.equal(model.rateEstimated, false);
  assert.equal(model.turnOutputTokens, 203);
});

test("中途接手正在生成的会话：不估算首 token，拿到请求指标后才显示", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(100) }] }), 50_000);
  let model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(200) }] }), 51_000);
  assert.equal(model.ttftMs, null);
  assert.equal(model.turnOutputTokens, 100);

  tracker.recordRequest({
    requestId: "request-2",
    turnId: "t1",
    outputTokens: 300,
    timeToFirstContentMs: 2100,
  });
  model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(200) }] }), 51_500);
  assert.equal(model.ttftMs, 2100);
});

test("静默期保持最近一次速度，不归零", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts(), 0);
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(1) }] }), 1000);
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(101) }] }), 2000);
  // 工具执行 7 秒，文本不再增长。
  const model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(101) }] }), 9000);
  assert.equal(model.running, true);
  assert.equal(model.tokensPerSecond, 100);
});

test("一次到达的大量文本按回放处理：不计入速率，窗口从回放之后重新起步", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts(), 0);
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(1) }] }), 1000);
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(101) }] }), 2000);
  // 回放 2000 个 token。
  let model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(2101) }] }), 2100);
  assert.equal(model.tokensPerSecond, 100);
  // 新样本不足 1 秒，保持。
  model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(2102) }] }), 2600);
  assert.equal(model.tokensPerSecond, 100);
  // 回放之后的实时速度只按回放之后的样本算。
  model = tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(2202) }] }), 3600);
  assert.equal(model.tokensPerSecond, 100);
  assert.equal(model.turnOutputTokens, 2202);
});

test("新的模型响应从零开始采样，工具等待不拉低速率", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts(), 0);
  const first = { rowId: 1, responseId: "first", text: ascii(10) };
  tracker.update(facts({ streamRows: [first] }), 100);
  first.text = ascii(30);
  assert.equal(tracker.update(facts({ streamRows: [first] }), 300).tokensPerSecond, 100);
  const next = { rowId: 2, responseId: "next", text: ascii(20) };
  assert.equal(tracker.update(facts({ streamRows: [first, next] }), 1250).tokensPerSecond, 100);
  next.text = ascii(70);
  const model = tracker.update(facts({ streamRows: [first, next] }), 1500);
  assert.equal(model.tokensPerSecond, 200);
  assert.equal(model.turnOutputTokens, 100);
});

test("同一轮重新运行时清空上一轮的估算", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts(), 0);
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(100) }] }), 1000);
  tracker.update(
    facts({
      turn: { ...doneTurn, outputTokens: 100 },
      streamRows: [{ rowId: 1, text: ascii(100) }],
    }),
    2000,
  );
  const model = tracker.update(facts(), 3000);
  assert.equal(model.running, true);
  assert.equal(model.ttftMs, null);
  assert.equal(model.turnOutputTokens, null);
  assert.equal(model.tokensPerSecond, null);
});

test("换到新一轮后，上一轮的精确值不带过来；别的轮的请求指标被忽略", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts(), 0);
  tracker.recordRequest({
    requestId: "request-3",
    turnId: "t1",
    outputTokens: 500,
    timeToFirstContentMs: 900,
    durationMs: 5000,
  });
  tracker.update(facts({ turn: { ...doneTurn, outputTokens: 500 } }), 1000);

  tracker.recordRequest({
    requestId: "request-4",
    turnId: "t2",
    outputTokens: 999,
    timeToFirstContentMs: 1,
    durationMs: 5,
  });
  const model = tracker.update(
    facts({ turn: { key: "t2:200", turnId: "t2", state: "running" } }),
    2000,
  );
  assert.equal(model.ttftMs, null);
  assert.equal(model.tokensPerSecond, null);
  assert.equal(model.turnOutputTokens, null);
});

test("请求指标缺少首内容时间时不伪造速率，保留最后一次估算", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts(), 0);
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(1) }] }), 1000);
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(101) }] }), 2000);
  tracker.recordRequest({ requestId: "request-5", turnId: "t1", outputTokens: 101 });
  const model = tracker.update(
    facts({
      turn: { ...doneTurn, outputTokens: 101 },
      streamRows: [{ rowId: 1, text: ascii(101) }],
    }),
    3000,
  );
  assert.equal(model.tokensPerSecond, 100);
});

test("兼容 API 没有 usage：短流式回复收尾保留输出与速率估算", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts(), 0);
  tracker.update(facts({ streamRows: [{ rowId: 1, text: ascii(5) }] }), 100);
  const streamRows = [{ rowId: 1, text: ascii(15) }];
  const live = tracker.update(facts({ streamRows }), 200);
  assert.equal(live.tokensPerSecond, null);
  tracker.recordRequest({
    requestId: "without-usage",
    turnId: "t1",
    durationMs: 230,
    timeToFirstContentMs: 100,
  });
  const finished = tracker.update(
    facts({ turn: { ...doneTurn, outputTokens: 0 }, streamRows }),
    230,
  );
  assert.equal(finished.tokensPerSecond, 100);
  assert.equal(finished.rateEstimated, true);
  assert.equal(finished.turnOutputTokens, 15);
  assert.equal(finished.outputEstimated, true);
  tracker.recordRequest({
    requestId: "with-usage",
    turnId: "t1",
    durationMs: 160,
    timeToFirstContentMs: 60,
    outputTokens: 10,
  });
  const mixed = tracker.update(facts({ turn: { ...doneTurn, outputTokens: 10 }, streamRows }), 240);
  assert.equal(mixed.turnOutputTokens, 25);
  assert.equal(mixed.outputEstimated, true);
});

test("单批回复没有可信跨度时不猜速度；精确指标到达立即补齐且按请求去重", () => {
  const tracker = new StatusBarTracker();
  tracker.update(facts(), 0);
  const streamRows = [{ rowId: 1, text: ascii(12) }];
  const finalFacts = facts({ turn: doneTurn, streamRows });
  const observed = tracker.update(finalFacts, 120);
  assert.equal(observed.tokensPerSecond, null);
  assert.equal(observed.turnOutputTokens, 12);
  const fact = {
    requestId: "one-batch",
    turnId: "t1",
    outputTokens: 10,
    durationMs: 150,
    timeToFirstContentMs: 50,
  };
  tracker.recordRequest(fact);
  tracker.recordRequest(fact);
  const confirmed = tracker.update(finalFacts, 140);
  assert.equal(confirmed.tokensPerSecond, 100);
  assert.equal(confirmed.turnOutputTokens, 10);
  assert.equal(confirmed.outputEstimated, false);
});

test("会话累计：0 或缺失显示为空；没有轮次时整体不显示", () => {
  const tracker = new StatusBarTracker();
  assert.equal(tracker.update(facts({ turn: null, rounds: 0 }), 0).empty, true);

  const full = tracker.update(
    facts({
      turn: { ...doneTurn, outputTokens: 2100 },
      rounds: 3,
      cumulative: { inputTokens: 15_000_000, cacheReadTokens: 15_000_000, outputTokens: 119_000 },
      cacheHitRate: 0.9701,
    }),
    1,
  );
  assert.deepEqual(
    [
      full.empty,
      full.rounds,
      full.inputTokens,
      full.cacheReadTokens,
      full.cacheHitRate,
      full.outputTokens,
      full.turnOutputTokens,
    ],
    [false, 3, 15_000_000, 15_000_000, 0.9701, 119_000, 2100],
  );

  const bare = tracker.update(facts({ turn: { ...doneTurn, outputTokens: 2100 } }), 2);
  assert.deepEqual(
    [bare.inputTokens, bare.cacheReadTokens, bare.cacheHitRate, bare.outputTokens],
    [null, null, null, null],
  );
});

const LABELS = {
  firstToken: "首 token",
  output: "out",
  round: (rounds) => `第 ${rounds} 轮`,
  input: "输入",
  cacheHit: "命中",
  averageHitRate: "平均命中",
  totalOutput: "累出",
};
const FULL_MODEL = {
  running: true,
  ttftMs: 3200,
  tokensPerSecond: 110,
  turnOutputTokens: 2100,
  rounds: 3,
  inputTokens: 15_000_000,
  cacheReadTokens: 15_000_000,
  cacheHitRate: 0.9701,
  outputTokens: 119_000,
  empty: false,
};
const render = (model) =>
  renderToStaticMarkup(createElement(StatusBarView, { model, labels: LABELS }));
const textOf = (html) => html.replace(/<[^>]+>/g, "");

test("视图：与参考形态一致，左组本轮、右组会话累计", () => {
  const html = render(FULL_MODEL);
  assert.equal(
    textOf(html),
    "首 token 3.2s·110 tok/s·out 2.1k│第 3 轮·输入 15m·命中 15m·平均命中 97.01%·累出 119k",
  );
  assert.match(html, /data-testid="model-status-bar"/);
  assert.match(html, /bg-success/);
  // 容器查询用的工具类必须是完整字面量，Tailwind 才会生成。
  for (const literal of [
    "@max-[27rem]:hidden",
    "@max-[34rem]:hidden",
    "@max-[15rem]:hidden",
    "@max-[18rem]:hidden",
    "@max-[24rem]:hidden",
    "@max-[30rem]:hidden",
  ]) {
    assert.ok(html.includes(literal), `缺少 ${literal}`);
  }
});

test("视图：分隔符跟着左侧相邻段一起隐藏，不会悬空", () => {
  const html = render(FULL_MODEL);
  // 首段前面没有分隔符。
  assert.match(
    html,
    /<span class="inline-flex items-center gap-1 whitespace-nowrap @max-\[27rem\]:hidden">首 token /,
  );
  // tok/s 的分隔符跟着左边那段（首 token，27rem）一起隐藏。
  assert.match(
    html,
    /class="text-foreground-subtlest @max-\[27rem\]:hidden">·<\/span><span class="tabular-nums text-foreground">110</,
  );
  // out 的分隔符跟着 tok/s（始终显示）。
  assert.match(html, /class="text-foreground-subtlest">·<\/span>out /);
  // 跨组的竖线看左组里最容易显示的一段（tok/s，始终显示）。
  assert.match(html, /class="text-foreground-subtlest">│<\/span>第 3 轮</);

  // 左组只剩 out 时，跨组的竖线跟着 out（34rem）一起隐藏。
  const onlyOut = render({ ...FULL_MODEL, ttftMs: null, tokensPerSecond: null });
  assert.match(onlyOut, /class="text-foreground-subtlest @max-\[34rem\]:hidden">│<\/span>第 3 轮</);
});

test("视图：估算速率和输出明确标注", () => {
  assert.ok(
    textOf(render({ ...FULL_MODEL, rateEstimated: true, outputEstimated: true })).includes(
      "≈110 tok/s·out ≈2.1k",
    ),
  );
});

test("视图：没有事实的项不出现，也不留下分隔符", () => {
  const html = render({
    ...FULL_MODEL,
    ttftMs: null,
    tokensPerSecond: null,
    turnOutputTokens: null,
  });
  assert.equal(textOf(html), "第 3 轮·输入 15m·命中 15m·平均命中 97.01%·累出 119k");
  assert.doesNotMatch(html, />│</);

  const roundsOnly = render({
    ...FULL_MODEL,
    ttftMs: null,
    tokensPerSecond: null,
    turnOutputTokens: null,
    inputTokens: null,
    cacheReadTokens: null,
    cacheHitRate: null,
    outputTokens: null,
    running: false,
  });
  assert.equal(textOf(roundsOnly), "第 3 轮");
  assert.match(roundsOnly, /bg-foreground-subtlest/);
  assert.doesNotMatch(roundsOnly, /bg-success/);

  assert.equal(render({ ...FULL_MODEL, empty: true }), "");
});

test("接缝在位：SessionPane 在输入框之后挂载状态栏，浮窗形态不挂", () => {
  const source = readFileSync(
    new URL("../../packages/ui/src/v4/SessionPane.tsx", import.meta.url),
    "utf8",
  );
  const seam = source.indexOf("{composerNode}");
  const mount = source.indexOf("<ModelStatusBar", seam);
  assert.ok(seam >= 0 && mount > seam, "状态栏没有挂在 {composerNode} 之后");
  assert.match(source, /ZCODE_CUSTOM_BUILD && !isFloatingPresentation \? \(/);
  assert.match(source, /sessionId=\{effectiveSessionId\}/);
  assert.match(source, /store=\{lease\?\.store\}/);
});

test("速率特效权重：空闲全为 0，各通道随 tok/s 单调平滑渐入并在超载档满载", async () => {
  const { computeCapsuleFxWeights } = await import(
    "../../packages/ui/src/custom/model-status-bar/capsuleFx.ts"
  );
  const idle = computeCapsuleFxWeights(0);
  assert.deepEqual(idle, {
    breathe: 0,
    glow: 0,
    shimmer: 0,
    stars: 0,
    electric: 0,
    mixBoost: 0,
    overload: 0,
    pixelate: 0,
    shake: 0,
  });

  const low = computeCapsuleFxWeights(15);
  assert.equal(low.breathe, 1);
  assert.equal(low.shimmer, 0);
  assert.equal(low.stars, 0);

  const flow = computeCapsuleFxWeights(38);
  assert.ok(flow.glow > 0.5 && flow.shimmer > 0.5);
  assert.equal(flow.stars, 0);

  const stars = computeCapsuleFxWeights(64);
  assert.ok(stars.stars > 0.8);
  assert.equal(stars.electric, 0);

  const electric = computeCapsuleFxWeights(90);
  assert.equal(electric.electric, 1);
  assert.equal(electric.overload, 0);

  const overload = computeCapsuleFxWeights(150);
  assert.equal(overload.overload, 1);
  assert.equal(overload.pixelate, 0);
  assert.equal(overload.shake, 0);

  const pixel = computeCapsuleFxWeights(235);
  assert.equal(pixel.pixelate, 1);
  assert.equal(pixel.shake, 0);

  const shake = computeCapsuleFxWeights(335);
  assert.deepEqual(shake, {
    breathe: 1,
    glow: 1,
    shimmer: 1,
    stars: 1,
    electric: 1,
    mixBoost: 1,
    overload: 1,
    pixelate: 1,
    shake: 1,
  });
});
