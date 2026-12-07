import type { AdvisorConsultTrigger } from "@zcode/contracts";
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../../runtime/internal.js";
import type { InputAttachmentCollectionReason } from "../../runtime/helpers/total-tokens-budget.js";
import type { RegularTurnLoopState } from "../../runtime/methods/turn-loop-state.js";
import { persistAnnouncements } from "../../runtime/methods/context-refresh.js";
import { runAdvisorConsult } from "./consult.js";
import { hasSubstantiveConclusion } from "./conclusion.js";
import type { AdvisorModelIdentity } from "./contract.js";
import { ensureAdvisorHooksRegistered } from "./hooks.js";
import { readAdvisorSettingsSync } from "./settings.js";
import { advisorRuntimeState, syncAdvisorTurnScope } from "./state.js";
import type { AdvisorSettings } from "@zcode/shared";

/** 周期触发的提问：审方向是否正确、是否安全。 */
const ADVISOR_PERIODIC_QUESTION =
  "Review the conversation so far and judge whether the agent's current direction is correct and safe.";

/** 阶段结论触发的提问：上一模型步给出了实质文本结论，先审这个结论再让它继续。 */
const ADVISOR_CONCLUSION_QUESTION =
  "The agent's previous step ended with a substantive text conclusion. Judge whether that conclusion is correct and complete before it continues.";

/**
 * 步级咨询：每次正常新请求前，对完整历史做一次快判。
 * 两个触发条件：周期（每 intervalSteps 个 model step）与阶段结论（上一模型步给出了实质文本结论）。
 *
 * 关闭时**不给主链路加任何 await 边界**：同步读一次配置，读不到或不启用就返回 undefined，
 * 调用方据此跳过 await。异步读配置会把真实 IO 插进轮询循环，破坏用假时钟推进的官方用例。
 *
 * 门控与恢复路径：collectionReason 为假（Stop 续跑、流恢复、降级、重试等重发同一份输入的
 * 路径）不触发；Stop 续跑同源于 text_guide，额外按 stopHookContinuationCount 排除。
 */
export function runAdvisorStepConsult(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  collectionReason: InputAttachmentCollectionReason | false,
): Promise<void> | undefined {
  const settings = readAdvisorSettingsSync();
  if (!settings?.enabled) return undefined;
  return runAdvisorStepConsultEnabled(runtime, state, collectionReason, settings);
}

async function runAdvisorStepConsultEnabled(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  collectionReason: InputAttachmentCollectionReason | false,
  settings: AdvisorSettings,
): Promise<void> {
  // 配置即时生效：每轮再注册一次钩子，会话中途开启后下一次模型步就位。
  ensureAdvisorHooksRegistered(runtime, settings);

  // 主模型镜像：钩子层读它做「顾问 ≠ 主模型」判定（钩子输入里没有模型字段）。
  const mainModel: AdvisorModelIdentity = {
    providerId: String(state.model.providerId),
    modelId: String(state.model.modelId),
  };
  const advisorState = advisorRuntimeState(runtime);
  advisorState.currentModelStep = state.modelStepCount;
  advisorState.currentMainModel = mainModel;
  syncAdvisorTurnScope(advisorState, state.turnId);

  if (!collectionReason) return;
  if (state.stopHookContinuationCount > 0) return;
  // 第 0 步没有「上一步」，两个条件都不成立，不咨询。
  if (state.modelStepCount <= 0) return;

  // 周期优先：命中间隔时保持原有行为与 trigger；否则看上一模型步是否给出了实质文本结论。
  const periodic = state.modelStepCount % settings.intervalSteps === 0;
  const concluded =
    !periodic &&
    hasSubstantiveConclusion(runtime.messageHistory.borrowReadOnlyRuntimeEntries());
  if (!periodic && !concluded) return;
  const trigger: AdvisorConsultTrigger = periodic ? "periodic" : "step";

  const outcome = await runAdvisorConsult(runtime, settings, {
    abortSignal: state.turnAbortSignal,
    mainModel,
    modelStep: state.modelStepCount,
    predicateMatched: true,
    question: periodic ? ADVISOR_PERIODIC_QUESTION : ADVISOR_CONCLUSION_QUESTION,
    tier: "fast",
    trigger,
    turnId: state.turnId,
  });

  if (!outcome.adviceText) return;
  // 修复原因（2026-12-07）：原先只进轮内请求列表、不写历史，下一轮首请求从历史重建时建议消失，前缀从
  // 它的位置起对不上，缓存只命中到注入点、之后整段全价。改走官方附件同一条「先落库再提交」通道（与
  // 工具级 Hook 上下文、Stop 续跑理由一致），轮内与跨轮字节一致；落库失败时既不进请求也不进历史，
  // 由接缝的 try/catch 记 warn（docs/custom/advisor.md §7、§12.18）。
  await persistAnnouncements(
    runtime,
    state.turnRequestState,
    [
      systemReminderAttachmentEntry(
        "tool_hook_context",
        formatAdvisorStepAdvice(outcome.adviceText),
      ),
    ],
    state.turnTraceContext,
  );
}

function formatAdvisorStepAdvice(adviceText: string): string {
  return `Advisor consultation (fast tier):\n${adviceText}`;
}
