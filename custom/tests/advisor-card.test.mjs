// 顾问胶囊的回归检查。规则见 docs/custom/advisor.md（§5.3 顾问事件与状态行）。
// 运行：TSX_TSCONFIG_PATH=packages/ui/tsconfig.json node --import tsx --test custom/tests/advisor-card.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { buildAdvisorCardModel } from "../../packages/ui/src/custom/advisor-card/advisorCardJoin.ts";
import { getAdvisorCardMessages } from "../../packages/ui/src/custom/advisor-card/messages.ts";

// 官方 v4.2.0 起 StatusCapsule 的依赖链经过 file-menu 的 CSS 和插件图标，而 Node 不加载这些静态资源；
// 本检查只验渲染出的标记，资源内容不参与，所以按打包器的约定把资源 URL 作为默认导出给出去。
// 静态导入会在钩子生效前加载整张依赖图，只能动态导入。
const STATIC_ASSET = /\.(?:css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf)$/;
registerHooks({
  load(url, context, nextLoad) {
    return url.startsWith("file:") && STATIC_ASSET.test(url)
      ? { format: "module", source: `export default ${JSON.stringify(url)};`, shortCircuit: true }
      : nextLoad(url, context);
  },
});
const { AdvisorConsultDetails, AdvisorStatusCapsule } =
  await import("../../packages/ui/src/custom/advisor-card/AdvisorStatusCapsule.tsx");

const render = (props) => renderToStaticMarkup(createElement(AdvisorStatusCapsule, props));
const renderDetails = (state, locale = "zh-CN") =>
  renderToStaticMarkup(
    createElement(AdvisorConsultDetails, {
      model: buildAdvisorCardModel(state),
      messages: getAdvisorCardMessages(locale),
    }),
  );
const textOf = (html) => html.replace(/<[^>]+>/g, "");
const messages = getAdvisorCardMessages("zh-CN");

/** 一条咨询条目（协议形状）。 */
const consult = (overrides = {}) => ({
  consultId: "consult-1",
  trigger: "step",
  tier: "fast",
  state: "consulting",
  sequence: 1,
  ...overrides,
});

/** 状态键（协议形状）。 */
const advisorState = (consults, extra = {}) => ({ lastSequence: 99, consults, ...extra });

const SIX_STATES = ["consulting", "approved", "rejected", "advised", "skipped", "unavailable"];

test("顾问状态缺席：不渲染任何东西，主会话不留痕迹", () => {
  assert.equal(render({}), "");
  assert.equal(render({ advisor: undefined }), "");
  assert.equal(render({ advisor: advisorState([]) }), "");
});

test("六态各有可辨识的呈现：胶囊标记、文案与图标色都不同", () => {
  const iconColors = new Set();
  for (const state of SIX_STATES) {
    const html = render({ advisor: advisorState([consult({ state })]), locale: "zh-CN" });
    assert.match(html, new RegExp(`data-advisor-state="${state}"`));
    assert.ok(html.includes(messages.stateLabels[state]), `缺少 ${state} 的状态文案`);
    iconColors.add(html.match(/class="size-4 (text-[^"]+)"/)?.[1] ?? state);
  }
  // 六态的图标色不能塌成同一个（窄屏折叠文案后靠图标辨态）。
  assert.equal(iconColors.size, SIX_STATES.length);
});

test("咨询中态的图标带旋转动画并尊重减弱动效偏好", () => {
  const html = render({
    advisor: advisorState([consult({ state: "consulting" })]),
    locale: "zh-CN",
  });
  assert.match(html, /animate-spin/);
  assert.match(html, /motion-reduce:animate-none/);
});

test("最新咨询的建议与用量直接可读，顾问思考默认折叠", () => {
  const html = renderDetails(
    advisorState([
      consult({
        consultId: "consult-new",
        sequence: 2,
        state: "advised",
        verdict: "advise",
        adviceText: "先跑测试再改代码",
        reasoningText: "改动触及核心路径",
        model: { providerId: "zhipu", modelId: "glm-5", reasoningLevel: "high" },
        durationMs: 1200,
        usage: { input: 100, cacheRead: 20, cacheWrite: 5, output: 30, reasoning: 7 },
      }),
    ]),
  );
  const text = textOf(html);
  assert.ok(text.includes("先跑测试再改代码"), "缺少建议正文");
  assert.ok(text.includes(messages.reasoningHeading), "缺少顾问思考入口");
  assert.ok(!text.includes("改动触及核心路径"), "顾问思考不应默认展开");
  assert.ok(text.includes("zhipu/glm-5"), "缺少模型三元组");
  assert.ok(text.includes("1.2 s"), "缺少耗时");
  assert.ok(text.includes("输入100"), "缺少用量输入");
  assert.ok(text.includes("缓存读20"), "缺少用量缓存读");
  assert.ok(text.includes("缓存写5"), "缺少用量缓存写");
  assert.ok(text.includes("输出30"), "缺少用量输出");
  assert.ok(text.includes("思考7"), "缺少用量思考");
  assert.ok(text.includes("建议"), "缺少判定文案");
});

test("弹层内容：跳过原因与更早的咨询历史都在", () => {
  const html = renderDetails(
    advisorState([
      consult({
        consultId: "consult-old",
        sequence: 1,
        state: "approved",
        trigger: "step",
        tier: "deep",
      }),
      consult({
        consultId: "consult-new",
        sequence: 2,
        state: "skipped",
        trigger: "tool",
        tier: "fast",
        skipReason: "预算耗尽",
      }),
    ]),
  );
  const text = textOf(html);
  assert.ok(text.includes("预算耗尽"), "缺少跳过原因");
  // 更早的咨询以历史列表出现：触发层 + 档位 + 状态。
  assert.ok(text.includes(messages.triggerLabels.step), "缺少历史触发层");
  assert.ok(text.includes(messages.tierLabels.deep), "缺少历史档位");
  assert.ok(text.includes(messages.stateLabels.approved), "缺少历史状态");
});

test("历史条目可展开：每条历史是带摘要 trigger 的折叠项，收起态不渲染详情正文", () => {
  const html = renderDetails(
    advisorState([
      consult({
        consultId: "consult-old",
        sequence: 1,
        state: "approved",
        trigger: "tool",
        tier: "fast",
        adviceText: "旧建议正文",
      }),
      consult({ consultId: "consult-new", sequence: 2, state: "approved", trigger: "step" }),
    ]),
  );
  // 历史摘要行常驻（折叠 trigger），详情按需展开（2026-12-05 用户裁决）。
  assert.match(html, /data-testid="advisor-card-history-item"/);
  assert.match(html, /data-slot="collapsible-trigger"/);
  assert.ok(textOf(html).includes(messages.triggerLabels.tool), "缺少历史触发层摘要");
  // 收起态不渲染历史详情正文；展开后才显示（详情块与最新条目共用同一组件）。
  assert.ok(!textOf(html).includes("旧建议正文"), "收起态不应渲染历史详情正文");
});

test("胶囊收起态：只渲染胶囊，不渲染弹层内容（展开不占内容区）", () => {
  const html = render({
    advisor: advisorState([
      consult({ sequence: 1, state: "approved", adviceText: "先跑测试再改代码" }),
    ]),
    locale: "zh-CN",
  });
  assert.match(html, /data-testid="advisor-card"/);
  assert.match(html, /data-status-capsule="advisor"/);
  assert.doesNotMatch(html, /先跑测试再改代码/);
  assert.doesNotMatch(html, /advisor-card-details/);
});

test("胶囊计数：多条咨询时 secondary 带总数", () => {
  const html = render({
    advisor: advisorState([
      consult({ consultId: "old", sequence: 1, state: "approved" }),
      consult({ consultId: "new", sequence: 2, state: "skipped" }),
    ]),
    locale: "zh-CN",
  });
  assert.ok(textOf(html).includes("· 2"), "缺少咨询计数");
});

test("英文缺省回退：文案按语言取值，缺语言回退英文", () => {
  const html = render({
    advisor: advisorState([consult({ state: "approved" })]),
    locale: "fr-FR",
  });
  assert.ok(html.includes(getAdvisorCardMessages("en-US").stateLabels.approved));
});

test("join 是纯函数：最新一条取 sequence 最大者，历史不含它", () => {
  assert.equal(buildAdvisorCardModel(undefined), null);
  assert.equal(buildAdvisorCardModel({ lastSequence: 0, consults: [] }), null);
  const model = buildAdvisorCardModel(
    advisorState([
      consult({ consultId: "old", sequence: 1, state: "skipped" }),
      consult({ consultId: "new", sequence: 7, state: "approved" }),
    ]),
  );
  assert.ok(model);
  assert.equal(model.latest.consultId, "new");
  assert.equal(model.latest.state, "approved");
  assert.equal(model.history.length, 1);
  assert.equal(model.history[0].consultId, "old");
  assert.equal(model.truncated, false);
});

test("乱序快照：最新咨询单列，最近咨询按最后更新从新到旧保留五条", () => {
  const triggers = ["step", "tool", "stop", "failure", "plan", "subagent", "active"];
  const state = advisorState(
    [6, 2, 7, 1, 3, 5, 4].map((sequence) =>
      consult({
        consultId: `id-${sequence}`,
        sequence,
        trigger: triggers[sequence - 1],
      }),
    ),
  );
  const text = textOf(renderDetails(state));
  const labels = [
    messages.latestHeading,
    messages.triggerLabels.active,
    messages.historyHeading,
    ...triggers
      .slice(1, 6)
      .reverse()
      .map((trigger) => messages.triggerLabels[trigger]),
  ];
  let previous = -1;
  for (const label of labels) {
    const position = text.indexOf(label);
    assert.ok(position > previous, `缺少或顺序错误：${label}`);
    previous = position;
  }
  assert.ok(!text.includes(messages.triggerLabels.step), "超出五条的旧咨询不应挤掉较新记录");
  assert.ok(!text.includes(messages.reasoningHeading), "无思考正文时不应显示入口");
  assert.deepEqual(
    state.consults.map((entry) => entry.sequence),
    [6, 2, 7, 1, 3, 5, 4],
  );
});

test("接缝在位：SessionPane 在官方胶囊行挂载顾问胶囊", () => {
  const source = readFileSync(
    new URL("../../packages/ui/src/v4/SessionPane.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    source.includes(
      'import { AdvisorStatusCapsule } from "@/custom/advisor-card/index.js"; // [custom] advisor-card',
    ),
    "SessionPane 没有引入顾问胶囊",
  );
  assert.ok(
    source.includes("<AdvisorStatusCapsule advisor={snapshot?.advisor} locale={locale} />"),
    "SessionPane 没有挂载顾问胶囊",
  );
  // 旧的内联状态行必须已经移除：它展开后遮挡主会话上半边。
  assert.ok(!source.includes("AdvisorConsultStatusRow"), "SessionPane 仍残留内联顾问状态行");
});
