import {
  SessionEventType,
  runWithModelInvocationContext,
  traceContextToLogContext,
  type AdvisorConsultPayload,
  type AdvisorConsultTier,
  type AdvisorConsultUsage,
  type Model,
  type ModelRequestDependencies,
  type ModelSelection,
  type ModelTextResult,
  type ModelUsage,
  type SessionEvent,
  type TraceContext,
} from "@zcode/contracts";
import type { AdvisorSettings } from "@zcode/shared";
import type { AgentRuntimeInternal } from "../../runtime/internal.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import { prepareRuntimeProviderRequest } from "../../runtime/helpers/runtime-provider-request-messages.js";
import { resolveModelStepMaxOutputTokens } from "../../runtime/methods/model-token-limits.js";
import { createRefreshRuntimeHeadersBeforeModelAttempt } from "../../runtime/methods/model-runtime-headers.js";
import { createRuntimeModel } from "../../runtime/methods/runtime-model.js";
import { recordModelUsageFact } from "../../runtime/methods/usage-observability.js";
import { getOffPeakExecution } from "../../runtime/off-peak/runtime.js";
import type {
  AdvisorConsultOutcome,
  AdvisorConsultRequest,
  AdvisorModelIdentity,
  AdvisorSkipReason,
} from "./contract.js";
import { evaluateAdvisorGates, resolveAdvisorBudget } from "./gates.js";
import { buildAdvisorProjection } from "./projection.js";
import {
  ADVISOR_SYSTEM_PROMPT,
  buildAdvisorTierPrompt,
  formatAdvisorAdvice,
  parseAdvisorVerdict,
} from "./prompt.js";
import { advisorRuntimeState } from "./state.js";

/** 一次咨询的稳定身份：consulting 与终态事件共用它，投影按它合并成同一条。 */
type AdvisorEventIdentity = Pick<
  AdvisorConsultPayload,
  "consultId" | "sessionId" | "tier" | "trigger"
>;

/** 模型工厂的进展：区分「顾问自身故障」「模型不可用」「请求失败」三种 fail-open 原因。 */
type AdvisorModelPhase = "not-attempted" | "unavailable" | "ready";

/**
 * 跑一次顾问咨询。全程 fail-open：任何失败都只产出终态事件，绝不拦住主任务。
 *
 * 事件出回合追加（rootTraceContext，无 turnId）；顾问用量单列 query_source="advisor"。
 *
 * 修复（2026-12-05，审查缺陷 3）：整条链路收进同一个 `try` —— 事件落库（`appendEvent` 在
 * `events.ts` 明确 rethrow）、投影构造、七道闸、鉴权绑定、用量记账全在 try 之内，`finally`
 * 无条件复位 in-flight 与释放 binding。修之前 try 从模型请求才开始，顾问自身故障会冒到
 * `turn-loop` 打断用户轮次；且 `inFlight` 在 try 外置位，异常时 finally 不执行，顾问在本
 * runtime 内永久静默。
 */
export async function runAdvisorConsult(
  runtime: AgentRuntimeInternal,
  settings: AdvisorSettings,
  request: AdvisorConsultRequest,
): Promise<AdvisorConsultOutcome> {
  const state = advisorRuntimeState(runtime);
  const turnId = state.currentTurnId;
  const identity: AdvisorEventIdentity = {
    consultId: `advisor_${crypto.randomUUID()}`,
    sessionId: (request.sessionId ?? runtime.sessionId) as AdvisorConsultPayload["sessionId"],
    tier: request.tier,
    trigger: request.trigger,
  };
  // 用量行独立 span（2026-12-05）：recordModelUsageFact 的 logicalRequestId 回退 traceContext.spanId，
  // 沿用恒定的 rootTraceContext.spanId 会让全 session 顾问行共用一个 id，被 INSERT OR REPLACE
  // 互相覆盖（live 验证同 id 先后呈现多次咨询数据）。用 consultId 作 span：行 id 唯一、span 语义
  // 正确；traceId 仍归 root 保持关联。事件追加仍用 rootTraceContext（出回合，无 turnId）。
  const usageTraceContext: TraceContext = {
    ...runtime.rootTraceContext,
    spanId: identity.consultId,
  };
  // 网络状态事件只进本地数组（statusSink 不落库），供 recordModelUsageFact 读失败用量；
  // 顾问不向会话事件流追加 ModelRequest / ModelComplete。
  const events: SessionEvent[] = [];
  const startedAt = Date.now();
  let model: Model | undefined;
  let modelPhase: AdvisorModelPhase = "not-attempted";
  let binding:
    | { requestDependencies: ModelRequestDependencies | undefined; release(): void }
    | undefined;
  // 只有取过租约的一方才能复位 in-flight。
  let leaseAcquired = false;
  let abortSignal: AbortSignal | undefined;
  let usage: AdvisorConsultUsage | undefined;
  let pendingUsage:
    | { attemptIndex: number; networkEventStartIndex: number; startedAt: number }
    | undefined;
  try {
    // 顾问模型必须 ≠ 主模型；主模型身份未知时同样跳过——「没法比较」不等于「可以自审」。
    const mainModel = request.mainModel ?? sessionMainModel(runtime);
    if (mainModel === undefined) {
      return await skipAdvisorConsult(runtime, identity, "main-model-unknown");
    }
    if (
      mainModel.providerId === settings.model.providerId &&
      mainModel.modelId === settings.model.modelId
    ) {
      return await skipAdvisorConsult(runtime, identity, "same-model");
    }

    // 历史真相在 messageHistory；顾问只读借用，跨 await 前先浅快照。
    const projection = buildAdvisorProjection([
      ...runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
    ]);
    const gate = evaluateAdvisorGates({
      batchKey: request.batchKey,
      modelStep: request.modelStep,
      predicateMatched: request.predicateMatched,
      projection,
      settings,
      signature: request.signature,
      state,
      tier: request.tier,
      trigger: request.trigger,
    });
    if (!gate.ok) return await skipAdvisorConsult(runtime, identity, gate.reason);

    const budget = resolveAdvisorBudget({ settings, tier: request.tier, trigger: request.trigger });
    leaseAcquired = true;
    state.inFlight = true;
    if (request.batchKey) state.batchLeaseKey = request.batchKey;

    await emitAdvisorEvent(runtime, { ...identity, state: "consulting" });

    binding = createAdvisorRequestBinding(runtime);
    modelPhase = "unavailable";
    model = createAdvisorModel(runtime, settings, request.tier, binding.requestDependencies);
    modelPhase = "ready";
    const maxOutputTokens = resolveAdvisorMaxOutputTokens(
      runtime,
      model,
      request.tier === "fast" ? settings.fastTier : settings.deepTier,
      projection.sentTokens,
    );
    abortSignal = advisorAbortSignal(runtime, settings, request);
    let result: ModelTextResult;
    let verdict: ReturnType<typeof parseAdvisorVerdict>;
    let unexpectedToolCalls: boolean;
    for (let attemptIndex = 0; ; attemptIndex += 1) {
      abortSignal.throwIfAborted();
      // 失败与格式纠正都计入当轮；换轮后的迟到咨询不能扣新一轮的名额。
      if (state.currentTurnId !== turnId)
        throw new DOMException("Advisor turn changed", "AbortError");
      state[budget.turnCount] += 1;
      state.lastConsultModelStep = request.modelStep;
      pendingUsage = { attemptIndex, networkEventStartIndex: events.length, startedAt: Date.now() };
      result = await requestAdvisorText(runtime, {
        abortSignal,
        events,
        formatRetry: attemptIndex > 0,
        maxOutputTokens,
        model,
        projection,
        question: request.question,
        tier: request.tier,
        traceContext: runtime.rootTraceContext,
      });
      usage = advisorUsageOf(result.usage, usage);
      await recordModelUsageFact(runtime, {
        ...pendingUsage,
        events,
        model,
        querySource: "advisor",
        result,
        status: "completed",
        traceContext: usageTraceContext,
      });
      pendingUsage = undefined;
      abortSignal.throwIfAborted();
      if (state.currentTurnId !== turnId)
        throw new DOMException("Advisor turn changed", "AbortError");
      // 顾问没有工具；即使同时返回可解析正文，工具请求也不能当成判定或交给执行器。
      unexpectedToolCalls =
        result.finishReason === "tool-calls" || (result.toolCalls?.length ?? 0) > 0;
      verdict = unexpectedToolCalls ? undefined : parseAdvisorVerdict(result.text);
      const repairable =
        unexpectedToolCalls || (result.finishReason === "stop" && result.text.trim() !== "");
      if (verdict || !repairable || attemptIndex > 0 || state[budget.turnCount] >= budget.turnLimit)
        break;
    }
    if (!verdict) {
      const skipReason = unexpectedToolCalls ? "unexpected-tool-calls" : "unparseable-response";
      await emitAdvisorEvent(runtime, {
        ...identity,
        state: "unavailable",
        skipReason,
        durationMs: Date.now() - startedAt,
        usage,
        model: advisorModelIdentity(model),
      });
      return { state: "unavailable", skipReason, usage };
    }
    // 判定到手才登记去重签名：失败的咨询没有「判过」，同一签名可以重试。
    if (request.signature) state.judgedSignatures.add(request.signature);
    state.lastConsultTokens = projection.tokens;
    state.lastProjectionHash = projection.hash;
    const adviceText = formatAdvisorAdvice(verdict);
    const reasoningText = advisorReasoningText(result);
    const outcomeState =
      verdict.verdict === "approve"
        ? "approved"
        : verdict.verdict === "reject"
          ? "rejected"
          : "advised";
    await emitAdvisorEvent(runtime, {
      ...identity,
      state: outcomeState,
      verdict: verdict.verdict,
      adviceText,
      reasoningText,
      durationMs: Date.now() - startedAt,
      usage,
      model: advisorModelIdentity(model),
    });
    return {
      state: outcomeState,
      verdict: verdict.verdict,
      adviceText,
      reasoningText,
      usage,
    };
  } catch (error) {
    const skipReason =
      leaseAcquired && state.currentTurnId !== turnId
        ? "aborted"
        : advisorFailureReason(runtime, request, abortSignal?.reason ?? error, modelPhase);
    if (model && pendingUsage) {
      // 用量记账本身失败也不能让顾问异常冒到主任务：再包一层。
      try {
        await recordModelUsageFact(runtime, {
          ...pendingUsage,
          error,
          events,
          model,
          querySource: "advisor",
          status: skipReason === "aborted" ? "cancelled" : "error",
          traceContext: usageTraceContext,
        });
      } catch (usageError) {
        runtime.logger?.warn("Advisor usage fact could not be recorded", {
          errorMessage: usageError instanceof Error ? usageError.message : String(usageError),
          event: "advisor.consult.usage_failed_open",
          module: "core.runtime",
          sessionId: runtime.sessionId,
          status: "failed",
        });
      }
    }
    runtime.logger?.warn("Advisor consultation failed open", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "advisor.consult.failed_open",
      module: "core.runtime",
      sessionId: runtime.sessionId,
      skipReason,
      status: "failed",
      trigger: request.trigger,
    });
    // 终态事件本身也可能落库失败（事件库不可用）：只记 warn，不再重试，绝不冒到主任务。
    try {
      await emitAdvisorEvent(runtime, {
        ...identity,
        state: "unavailable",
        skipReason,
        durationMs: Date.now() - startedAt,
        usage,
        model: model ? advisorModelIdentity(model) : undefined,
      });
    } catch (emitError) {
      runtime.logger?.warn("Advisor terminal event could not be persisted", {
        errorMessage: emitError instanceof Error ? emitError.message : String(emitError),
        event: "advisor.consult.event_failed_open",
        module: "core.runtime",
        sessionId: runtime.sessionId,
        skipReason,
        status: "failed",
      });
    }
    return { state: "unavailable", skipReason, usage };
  } finally {
    if (leaseAcquired) state.inFlight = false;
    binding?.release();
  }
}

/**
 * 跳过：记 info 日志（落盘可定位），**不发顾问事件**。skipped 事件曾全量进弹框刷屏，
 * 用户裁决跳过只留日志（2026-12-05）。返回值仍带 skipped，调用方据此不注入建议。
 * 例外（2026-12-06 用户裁决）：主模型主动请教被跳过要留可见记录，见 recordSkippedAdvisorConsult。
 */
async function skipAdvisorConsult(
  runtime: AgentRuntimeInternal,
  identity: AdvisorEventIdentity,
  skipReason: AdvisorSkipReason,
): Promise<AdvisorConsultOutcome> {
  runtime.logger?.info("Advisor consultation skipped", {
    event: "advisor.consult.skipped",
    module: "core.runtime",
    sessionId: identity.sessionId,
    skipReason,
    tier: identity.tier,
    trigger: identity.trigger,
  });
  if (identity.trigger === "active") {
    await recordSkippedAdvisorConsult(runtime, identity, skipReason);
  }
  return { state: "skipped", skipReason };
}

/**
 * 主动请教被跳过时发一条 `state:"skipped"` 事件，面板显示「已跳过」+ 原因。
 * 模型明确请教却被闸门静默拦下，用户在界面上看不到任何痕迹；自动把关的跳过仍只记日志。
 * 事件落库失败只记 warn，绝不影响主任务。
 */
export async function recordSkippedAdvisorConsult(
  runtime: AgentRuntimeInternal,
  identity: AdvisorEventIdentity,
  skipReason: AdvisorSkipReason,
): Promise<void> {
  try {
    await emitAdvisorEvent(runtime, { ...identity, state: "skipped", skipReason });
  } catch (error) {
    runtime.logger?.warn("Advisor skip event could not be persisted", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "advisor.consult.skip_event_failed_open",
      module: "core.runtime",
      sessionId: identity.sessionId,
      skipReason,
      status: "failed",
    });
  }
}

/**
 * 顾问事件：出回合追加（rootTraceContext，无 turnId）。
 * 序号由事件日志补号（会话级单调、跨 runtime 稳定），顾问不自造——自造的 per-runtime 序号
 * 会在 runtime 重启后从 1 重新开始，被投影侧的水位闸误判成重放（审查缺陷 2）。
 */
export async function emitAdvisorEvent(
  runtime: AgentRuntimeInternal,
  payload: AdvisorConsultPayload,
): Promise<void> {
  const event = runtime.createEvent(
    SessionEventType.AdvisorConsult,
    payload,
    runtime.rootTraceContext,
  );
  await runtime.appendEvent(event, runtime.rootTraceContext);
}

/**
 * 顾问模型：配置三元组 + 档位回退。
 * 档位不在 catalog 档位里时，快判取 values[0]，深审取 values[values.length - 1]。
 */
function createAdvisorModel(
  runtime: AgentRuntimeInternal,
  settings: AdvisorSettings,
  tier: AdvisorConsultTier,
  requestDependencies: ModelRequestDependencies | undefined,
): Model {
  const selection: ModelSelection = {
    providerId: settings.model.providerId,
    modelId: settings.model.modelId,
    options: { reasoningLevel: settings.model.reasoningLevel },
  };
  const base = createRuntimeModel(runtime, { selection, requestDependencies });
  const values = base.optionSpecs.reasoningLevel.values;
  const tierConfig = tier === "fast" ? settings.fastTier : settings.deepTier;
  const reasoningLevel = resolveAdvisorReasoningLevel(tier, tierConfig.reasoningLevel, values);
  // 配置档不在模型目录时回退（快判取最低、深审取最高）。静默回退曾让 medium→low 被误判为缺陷
  // （2026-12-05）：记 warn 可定位；设置页档位已对齐活 catalog，从源头避免选到不支持的档。
  if (!values.includes(tierConfig.reasoningLevel)) {
    runtime.logger?.warn("Advisor reasoning level not in model catalog, fell back", {
      configured: tierConfig.reasoningLevel,
      event: "advisor.model.reasoning_fallback",
      module: "core.runtime",
      resolved: reasoningLevel,
      sessionId: runtime.sessionId,
      tier,
    });
  }
  return base.bind({ reasoningLevel });
}

function resolveAdvisorReasoningLevel(
  tier: AdvisorConsultTier,
  configured: string,
  values: readonly string[],
): string {
  if (values.includes(configured)) return configured;
  const fallback = tier === "fast" ? values[0] : values[values.length - 1];
  return fallback ?? configured;
}

/** 输出上限：档位上限与模型上限取小，再按剩余窗口封顶。 */
function resolveAdvisorMaxOutputTokens(
  runtime: AgentRuntimeInternal,
  model: Model,
  tierConfig: { maxOutputTokens: number },
  projectedTokens: number,
): number {
  const baseline = Math.min(tierConfig.maxOutputTokens, model.optionSpecs.maxOutputTokens.max);
  return resolveModelStepMaxOutputTokens({
    baselineMaxOutputTokens: baseline,
    contextWindow: model.properties.contextWindow,
    estimatedCurrentUsage: projectedTokens,
    modelContextBudgetStrategy: runtime.config.modelContextBudgetStrategy,
  });
}

/** 顾问请求：固定 system + 剥思维链的主历史投影 + 尾部咨询 prompt。 */
async function requestAdvisorText(
  runtime: AgentRuntimeInternal,
  input: {
    abortSignal: AbortSignal;
    events: SessionEvent[];
    formatRetry: boolean;
    maxOutputTokens: number;
    model: Model;
    projection: { entries: RuntimeMessageEntry[]; cacheAnchorEntry?: RuntimeMessageEntry };
    question: string;
    tier: AdvisorConsultTier;
    traceContext: TraceContext;
  },
): Promise<ModelTextResult> {
  const prepared = prepareRuntimeProviderRequest(runtime, {
    entries: [advisorSystemEntry(), ...input.projection.entries],
    model: input.model,
    tools: [],
    applyCacheControl: true,
    skipCacheWrite: true,
    // 断点锚到稳定历史前缀末尾：快判剥待结果工具调用使最后投影条目易变，锚稳定条才能跨咨询复用缓存。
    cacheControlAnchorEntry: input.projection.cacheAnchorEntry,
    prompt: buildAdvisorTierPrompt(input.tier, input.question, input.formatRetry),
  });
  using statusSink = runtime.createModelStatusSink(input.traceContext, input.events, {
    persist: false,
  });
  return await runWithModelInvocationContext(
    {
      metadata: traceContextToLogContext(input.traceContext),
      statusSink,
      traceContext: input.traceContext,
      refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(runtime, {
        abortSignal: input.abortSignal,
        model: input.model,
        traceContext: input.traceContext,
      }),
    },
    () =>
      input.model.generateText({
        abortSignal: input.abortSignal,
        ...prepared.request,
        // 通用投影可能把历史提醒提升为中途 system；它们只是供顾问审阅的材料。
        // 按正文认顾问自己的 system，不靠位置，避免提醒冒泡到它前面时角色被换掉。
        messages: prepared.request.messages.map((message) =>
          message.role === "system" && message.content !== ADVISOR_SYSTEM_PROMPT
            ? { ...message, role: "user" }
            : message,
        ),
        options: { maxOutputTokens: input.maxOutputTokens },
      }),
  );
}

/** 顾问 system 消息：固定一份，裸 ModelInputMessage，不走 ContextBuilder。 */
function advisorSystemEntry(): RuntimeMessageEntry {
  return {
    message: { role: "system", content: ADVISOR_SYSTEM_PROMPT },
    metadata: { source: "shared_context" },
  };
}

/** 超时自组：runtime 关闭 + 档位预算 + 触发方信号。 */
function advisorAbortSignal(
  runtime: AgentRuntimeInternal,
  settings: AdvisorSettings,
  request: AdvisorConsultRequest,
): AbortSignal {
  const timeoutMs = request.tier === "fast" ? settings.timeoutMs.fast : settings.timeoutMs.deep;
  return AbortSignal.any([
    runtime.shutdownSignal,
    AbortSignal.timeout(timeoutMs),
    ...(request.abortSignal ? [request.abortSignal] : []),
  ]);
}

/**
 * 请求级鉴权材料：从会话已有的闲时票据绑定里取。
 * 拿不到就传 undefined；账号类 provider 会自己抛 ModelRequestAuthMissing，届时 fail-open。
 */
function createAdvisorRequestBinding(runtime: AgentRuntimeInternal): {
  requestDependencies: ModelRequestDependencies | undefined;
  release(): void;
} {
  const binding = getOffPeakExecution(runtime)?.createChildBinding();
  const source = binding?.requestDependencies.requestAuth?.source;
  return {
    requestDependencies: source ? { requestAuth: { source } } : undefined,
    release: () => binding?.release(),
  };
}

function sessionMainModel(runtime: AgentRuntimeInternal): AdvisorModelIdentity | undefined {
  const selection = runtime.getSessionModelSelection();
  if (!selection) return undefined;
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    reasoningLevel: selection.options?.reasoningLevel,
  };
}

function advisorModelIdentity(model: Model): AdvisorModelIdentity {
  return {
    providerId: String(model.providerId),
    modelId: String(model.modelId),
    reasoningLevel: model.options.reasoningLevel,
  };
}

function advisorUsageOf(
  usage: ModelUsage | undefined,
  previous: AdvisorConsultUsage | undefined,
): AdvisorConsultUsage {
  return {
    input: (previous?.input ?? 0) + (usage?.inputTokens ?? 0),
    cacheRead: (previous?.cacheRead ?? 0) + (usage?.cacheReadTokens ?? 0),
    cacheWrite: (previous?.cacheWrite ?? 0) + (usage?.cacheWriteTokens ?? 0),
    output: (previous?.output ?? 0) + (usage?.outputTokens ?? 0),
    reasoning: (previous?.reasoning ?? 0) + (usage?.reasoningTokens ?? 0),
  };
}

function advisorReasoningText(result: ModelTextResult): string | undefined {
  const text = (result.reasoning ?? [])
    .map((block) => block.text)
    .filter((value) => value.length > 0)
    .join("\n");
  return text.length > 0 ? text : undefined;
}

function advisorFailureReason(
  runtime: AgentRuntimeInternal,
  request: AdvisorConsultRequest,
  error: unknown,
  modelPhase: AdvisorModelPhase,
): AdvisorSkipReason {
  if (request.abortSignal?.aborted === true || runtime.shutdownSignal.aborted) return "aborted";
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  // 模型没建出来就失败：区分「工厂不可用」与「顾问自身故障（投影 / 闸门 / 事件落库 / 鉴权绑定）」。
  if (modelPhase === "unavailable") return "model-unavailable";
  if (modelPhase === "not-attempted") return "internal-error";
  return "request-failed";
}
