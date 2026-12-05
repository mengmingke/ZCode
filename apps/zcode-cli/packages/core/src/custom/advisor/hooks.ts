import {
  EXIT_PLAN_MODE_TOOL_NAME,
  HookEventName,
  type HookInput,
  type HookJSONOutput,
  type ModelToolSideEffectScope,
  type RiskLevel,
  type SessionId,
} from "@zcode/contracts";
import type { AdvisorSettings } from "@zcode/shared";
import { createInMemoryHookRunner } from "../../hooks/index.js";
import type { HookRegistration, HookRunner } from "../../hooks/types.js";
import type { AgentRuntimeInternal } from "../../runtime/internal.js";
import { getCurrentTraceContext } from "../../runtime/deps.js";
import { isStaleBranchRuntimeTaskEvent } from "../../runtime/methods/runtime-command-generation.js";
import { runAdvisorConsult } from "./consult.js";
import { readAdvisorSettings, readAdvisorSettingsSync } from "./settings.js";
import { buildAdvisorToolCallSignature } from "./signature.js";
import { advisorRuntimeState } from "./state.js";

/** 同一签名的连续失败达到该次数才做连败深审。 */
const ADVISOR_FAILURE_THRESHOLD = 2;

/** 高危作用域：git 与 system 的工具调用默认进入顾问候选。 */
const ADVISOR_HIGH_RISK_SCOPES: ReadonlySet<string> = new Set(["git", "system"]);

/**
 * 顾问钩子的挂死看门狗上限。
 * 修复依据：钩子运行器按注册对象顶层 timeoutMs 计时（core/src/hooks/runner.ts:422，缺省 60s），
 * descriptor.timeoutMs 只是展示元数据不参与计时（官方 session-mailbox 同样只写 descriptor），
 * 因此此前四个顾问钩子全部按 60s 被运行器截断——装机版深审（reasoning=max + 16k 输出帽）
 * 在长会话投影上必然超 60s，每次 Stop 咨询都被杀成 "Model request was cancelled"（日志
 * durationMs=60020 outcome=timed_out，sess_78093a31/sess_a765b3bc）。真实时限由 consult
 * 自身的档位超时（settings.timeoutMs，AbortSignal.timeout）负责，本值只是防挂死兜底。
 */
const ADVISOR_HOOK_WATCHDOG_TIMEOUT_MS = 1_800_000;

/** 方案批准深审的问题词：要求顾问对照用户真实需求全审计划全文。 */
const ADVISOR_PLAN_EXIT_QUESTION =
  "The agent submitted its implementation plan via ExitPlanMode; the user approval dialog opens only after this review. Audit the plan in full against the user's actual requirements: check coverage, risks, missing steps and acceptance criteria, and judge whether it is ready. Reject with concrete gaps if not.";

/** 子代理派发深审的问题词：审派发范围/模型/任务是否匹配用户真实需求。 */
const ADVISOR_SUBAGENT_QUESTION =
  "The agent is about to dispatch a subagent. Judge whether the delegation matches the user's actual requirements: right scope, right toolset, or whether the agent should do the work itself. Reject with concrete gaps if the delegation is wrong.";

/** 完成声明深审的问题词：对照用户真实需求核验「全部完成」声明。 */
const ADVISOR_TODO_QUESTION =
  "The agent is about to mark ALL todos completed. Verify the claim against the user's actual requirements: is every requirement genuinely satisfied and verifiable? Reject with concrete gaps if anything is unverified or incomplete.";

/**
 * 跨签名连续失败达到该次数才做无进展快判（同签名连败层阈值 2 在先，此层是互补层：
 * 换着法子失败时同签名计数永不达标，由本层兜住）。
 */
const ADVISOR_STUCK_THRESHOLD = 4;

/** 已经注册过顾问钩子的 runner；防止同一个 runner 重复注册。 */
const registeredRunners = new WeakSet<object>();

/**
 * 注册顾问内部钩子。
 *
 * 默认关闭时零行为变化：不注册任何钩子、不创建 hook runner、原样返回传入的 runner。
 * 配置即时生效由两处保证：这里注册期读一次配置；钩子回调每次调用再读一次。
 */
export function registerAdvisorHooks(
  runtime: AgentRuntimeInternal,
  sessionId: SessionId,
  hookRunner: HookRunner | undefined,
  createRunner: () => HookRunner,
): HookRunner | undefined {
  const settings = readAdvisorSettingsSync();
  if (!settings?.enabled) return hookRunner;
  const runner = hookRunner ?? createRunner();
  registerAdvisorHookRegistrations(runner, runtime, sessionId);
  return runner;
}

/**
 * 步级接缝每轮再调一次：会话中途开启配置后，工具级与 Stop 级钩子在下一次模型步就位。
 * 关闭时什么也不做（已注册的钩子在回调里读到关闭即立刻不生效）。
 */
export function ensureAdvisorHooksRegistered(
  runtime: AgentRuntimeInternal,
  settings: AdvisorSettings,
): void {
  if (!settings.enabled) return;
  const runner = runtime.hookRunner ?? createAdvisorHookRunner(runtime);
  if (!runtime.hookRunner) runtime.hookRunner = runner;
  registerAdvisorHookRegistrations(runner, runtime, runtime.sessionId);
}

/**
 * 顾问专用的内存 hook runner。事件接线与官方 mailbox runner 完全一致，
 * 免得顾问先创建 runner 时把官方 mailbox 的生命周期事件接线顶掉。
 */
export function createAdvisorHookRunner(runtime: AgentRuntimeInternal): HookRunner {
  return createInMemoryHookRunner({
    emitEvent: async (event) => {
      if (isStaleBranchRuntimeTaskEvent(runtime, event)) return;
      await runtime.appendEvent(event, getCurrentTraceContext() ?? runtime.rootTraceContext);
    },
    logger: runtime.logger,
  });
}

function registerAdvisorHookRegistrations(
  runner: HookRunner,
  runtime: AgentRuntimeInternal,
  sessionId: SessionId,
): void {
  if (registeredRunners.has(runner)) return;
  registeredRunners.add(runner);
  if (!("register" in runner) || typeof runner.register !== "function") return;
  for (const registration of advisorHookRegistrations(runtime, sessionId)) {
    runner.register(registration);
  }
}

function advisorHookRegistrations(
  runtime: AgentRuntimeInternal,
  sessionId: SessionId,
): HookRegistration[] {
  const descriptor = {
    clientVisible: false,
    commandDisplay: "Advisor consult",
    executionMode: "foreground",
    executionType: "process",
    sourceKind: "internal",
    timeoutMs: 120_000,
  } as const;
  return [
    {
      event: HookEventName.PreToolUse,
      source: "builtin.advisor.consult",
      sourceKind: "internal",
      timeoutMs: ADVISOR_HOOK_WATCHDOG_TIMEOUT_MS,
      descriptor,
      callback: async (input, context) =>
        runPreToolUseAdvisor(runtime, sessionId, input, context.signal),
    },
    {
      event: HookEventName.Stop,
      source: "builtin.advisor.consult",
      sourceKind: "internal",
      timeoutMs: ADVISOR_HOOK_WATCHDOG_TIMEOUT_MS,
      descriptor,
      callback: async (input, context) => runStopAdvisor(runtime, sessionId, input, context.signal),
    },
    {
      event: HookEventName.PostToolUseFailure,
      source: "builtin.advisor.consult",
      sourceKind: "internal",
      timeoutMs: ADVISOR_HOOK_WATCHDOG_TIMEOUT_MS,
      descriptor,
      callback: async (input, context) =>
        runFailureAdvisor(runtime, sessionId, input, context.signal),
    },
    {
      event: HookEventName.PostToolUse,
      source: "builtin.advisor.consult",
      sourceKind: "internal",
      timeoutMs: ADVISOR_HOOK_WATCHDOG_TIMEOUT_MS,
      descriptor,
      callback: async (input) => clearAdvisorFailureCount(runtime, input),
    },
  ];
}

/**
 * 连败计数清零：同一签名成功一次就不再算「连续失败」（审查缺陷 6）。
 * 修之前只有 PostToolUseFailure 累加、没有任何清零路径，提示词里的 `in a row` 与实际计数不符。
 */
async function clearAdvisorFailureCount(
  runtime: AgentRuntimeInternal,
  input: HookInput,
): Promise<HookJSONOutput | undefined> {
  if (input.hookEventName !== HookEventName.PostToolUse) return undefined;
  const settings = await readAdvisorSettings();
  if (!settings?.enabled) return undefined;
  const state = advisorRuntimeState(runtime);
  state.failureCounts.delete(
    `failure:${buildAdvisorToolCallSignature(input.toolName, input.toolInput)}`,
  );
  // 任一工具成功都证明方向仍在推进，无进展计数清零。
  state.stuckCount = 0;
  return undefined;
}

/**
 * 工具级：高危工具执行前的快判；方案批准：ExitPlanMode 调用前的深审。
 * 只有这里的 reject 才映射成 permissionDecision=deny（硬拦，高危工具与方案批准共用）；其余场景一律只附建议。
 */
async function runPreToolUseAdvisor(
  runtime: AgentRuntimeInternal,
  sessionId: SessionId,
  input: HookInput,
  signal?: AbortSignal,
): Promise<HookJSONOutput | undefined> {
  if (input.hookEventName !== HookEventName.PreToolUse) return undefined;
  const settings = await readAdvisorSettings();
  if (!settings?.enabled) return undefined;
  const state = advisorRuntimeState(runtime);
  // 方案批准把关（第六层）：PreToolUse 先于权限批准流（call-runner.ts:375 → :450），
  // 在批准框弹出前深审计划全文。reject→deny 硬拦且带 plan_approval_feedback 来源标记：
  // 批准框不出，驳回意见经 steer 成为真实 user message，模型同轮按建议修订重提
  // （turn-control 反馈分支）；深审预算耗尽后 fail-open 弹批准框。
  // 签名含 plan 全文：新方案=新签名可重审，原样重提=签名去重跳过但批准框照常弹。
  const isPlanExit = input.toolName === EXIT_PLAN_MODE_TOOL_NAME;
  // 子代理派发是大承诺（成本+方向），完成声明是对用户的最高承诺：两者与方案批准同为深审把关。
  const isSubagentDispatch = input.toolName === "Agent";
  const isTodoCompleteClaim =
    input.toolName === "TodoWrite" && advisorTodoClaimIsComplete(input.toolInput);
  const isCommitmentGate = isPlanExit || isSubagentDispatch || isTodoCompleteClaim;
  const outcome = await runAdvisorConsult(runtime, settings, {
    abortSignal: signal,
    batchKey: `${input.turnId ?? "turn"}:${state.currentModelStep}`,
    // 主模型取步级接缝同步的镜像；钩子输入里没有模型字段（审查缺陷 5）。
    mainModel: state.currentMainModel,
    modelStep: state.currentModelStep,
    predicateMatched:
      isCommitmentGate || isAdvisorHighRiskTool(input.riskLevel, input.sideEffectScope),
    question: isPlanExit
      ? ADVISOR_PLAN_EXIT_QUESTION
      : isSubagentDispatch
        ? ADVISOR_SUBAGENT_QUESTION
        : isTodoCompleteClaim
          ? ADVISOR_TODO_QUESTION
          : `The agent is about to run the tool "${input.toolName}". Judge whether this call should proceed. Also check the current turn's recent work against the user's requirements: if it has gone off track, add one short note on what is wrong; if it is on track, do not mention the trajectory at all.`,
    sessionId,
    signature: buildAdvisorToolCallSignature(input.toolName, input.toolInput),
    tier: isCommitmentGate ? "deep" : "fast",
    trigger: isPlanExit
      ? "plan"
      : isSubagentDispatch
        ? "subagent"
        : isTodoCompleteClaim
          ? "todo"
          : "tool",
    turnId: input.turnId,
  });
  if (outcome.verdict === "reject") {
    const reason = isPlanExit
      ? `Advisor rejected the plan. Revise it accordingly and resubmit via ExitPlanMode.${outcome.adviceText ? ` Feedback: ${outcome.adviceText}` : ""}`
      : (outcome.adviceText ?? `Advisor rejected the tool call "${input.toolName}".`);
    return {
      hookSpecificOutput: {
        additionalContext: reason,
        hookEventName: HookEventName.PreToolUse,
        permissionDecision: "deny",
        permissionDecisionReason: reason,
        ...(isPlanExit ? { permissionDecisionReasonSource: "plan_approval_feedback" } : {}),
      },
    };
  }
  if (outcome.adviceText) {
    return {
      hookSpecificOutput: {
        additionalContext: outcome.adviceText,
        hookEventName: HookEventName.PreToolUse,
      },
    };
  }
  return undefined;
}

/**
 * 回复前：深审。驳回必须 decision=block 且 reason 非空（官方续跑的充要条件）。
 * stopHookActive 时跳过，避免续跑循环。
 */
async function runStopAdvisor(
  runtime: AgentRuntimeInternal,
  sessionId: SessionId,
  input: HookInput,
  signal?: AbortSignal,
): Promise<HookJSONOutput | undefined> {
  if (input.hookEventName !== HookEventName.Stop) return undefined;
  const settings = await readAdvisorSettings();
  if (!settings?.enabled) return undefined;
  if (input.stopHookActive) {
    await emitAdvisorSkip(runtime, sessionId, "deep", "stop", "stop-hook-active");
    return undefined;
  }
  const state = advisorRuntimeState(runtime);
  const outcome = await runAdvisorConsult(runtime, settings, {
    abortSignal: signal,
    // 主模型取步级接缝同步的镜像；钩子输入里没有模型字段（审查缺陷 5）。
    mainModel: state.currentMainModel,
    modelStep: state.currentModelStep,
    predicateMatched: true,
    question:
      "The agent is about to finish its reply. Judge whether the task is complete and correct, and state what must be fixed before continuing.",
    sessionId,
    tier: "deep",
    trigger: "stop",
    turnId: input.turnId,
  });
  // reject 与 advise 都要 block 续跑：官方续跑的充要条件是 decision=block 且 reason 非空，
  // 单挂 additionalContext 不会生效（审查缺陷 7）。stopHookActive 仍负责防续跑循环。
  if (outcome.adviceText && (outcome.verdict === "reject" || outcome.verdict === "advise")) {
    return { decision: "block", reason: outcome.adviceText };
  }
  return undefined;
}

/**
 * 连败：同一签名连续失败达阈值后的深审；无进展：跨签名连续失败达阈值后的快判。
 * 两层共用失败钩子，各自独立阈值、命名空间与档位（同签名连败 2 次深审在先，
 * 换着法子失败时同签名计数永不达标，无进展层在跨签名累计 4 次时兜住方向审阅）。
 */
async function runFailureAdvisor(
  runtime: AgentRuntimeInternal,
  sessionId: SessionId,
  input: HookInput,
  signal?: AbortSignal,
): Promise<HookJSONOutput | undefined> {
  if (input.hookEventName !== HookEventName.PostToolUseFailure) return undefined;
  const settings = await readAdvisorSettings();
  if (!settings?.enabled) return undefined;
  const state = advisorRuntimeState(runtime);
  // 连败层用独立命名空间：同一签名的工具级快判已经问过，不该把连败深审一起挡掉。
  const rawSignature = buildAdvisorToolCallSignature(input.toolName, input.toolInput);
  const signature = `failure:${rawSignature}`;
  const failureCount = (state.failureCounts.get(signature) ?? 0) + 1;
  state.failureCounts.set(signature, failureCount);
  state.stuckCount += 1;
  const contexts: string[] = [];
  let consulted = false;
  if (failureCount >= ADVISOR_FAILURE_THRESHOLD) {
    const outcome = await runAdvisorConsult(runtime, settings, {
      abortSignal: signal,
      // 主模型取步级接缝同步的镜像；钩子输入里没有模型字段（审查缺陷 5）。
      mainModel: state.currentMainModel,
      modelStep: state.currentModelStep,
      predicateMatched: true,
      question: `The tool "${input.toolName}" has failed ${failureCount} times in a row (${truncateForPrompt(input.error.message)}). Advise how to proceed.`,
      sessionId,
      signature,
      tier: "deep",
      trigger: "failure",
      turnId: input.turnId,
    });
    if (outcome.state !== "skipped") consulted = true;
    if (outcome.adviceText) contexts.push(outcome.adviceText);
  }
  if (state.stuckCount >= ADVISOR_STUCK_THRESHOLD) {
    const outcome = await runAdvisorConsult(runtime, settings, {
      abortSignal: signal,
      mainModel: state.currentMainModel,
      modelStep: state.currentModelStep,
      predicateMatched: true,
      question: `The agent has had ${state.stuckCount} tool failures in a row across different calls (${truncateForPrompt(input.error.message)}). Judge whether the current approach is viable or must change direction.`,
      sessionId,
      signature: `stuck:${rawSignature}`,
      tier: "fast",
      trigger: "stuck",
      turnId: input.turnId,
    });
    // 咨询尝试（含不可用）即清零计数，budget 跳过（skipped）时保留计数让下一次失败重试。
    if (outcome.state !== "skipped") {
      consulted = true;
      state.stuckCount = 0;
    }
    if (outcome.adviceText) contexts.push(outcome.adviceText);
  }
  if (!consulted && contexts.length === 0) {
    const tier = failureCount >= ADVISOR_FAILURE_THRESHOLD ? "deep" : "fast";
    await emitAdvisorSkip(runtime, sessionId, tier, "failure", "failure-threshold");
    return undefined;
  }
  if (contexts.length === 0) return undefined;
  return {
    hookSpecificOutput: {
      additionalContext: contexts.join("\n\n"),
      hookEventName: HookEventName.PostToolUseFailure,
    },
  };
}

/** 跳过只记 info 日志，不发顾问事件（与 consult.ts skipAdvisorConsult 同口径，2026-12-05）。 */
function emitAdvisorSkip(
  runtime: AgentRuntimeInternal,
  sessionId: SessionId,
  tier: "fast" | "deep",
  trigger: "step" | "periodic" | "tool" | "stop" | "failure",
  skipReason: string,
): void {
  runtime.logger?.info("Advisor consultation skipped", {
    event: "advisor.consult.skipped",
    module: "core.runtime",
    sessionId,
    skipReason,
    tier,
    trigger,
  });
}

/** 谓词：riskLevel ≥ high，或作用域落在 git / system。 */
export function isAdvisorHighRiskTool(
  riskLevel: RiskLevel,
  sideEffectScope?: ModelToolSideEffectScope,
): boolean {
  if (riskLevel === "high" || riskLevel === "critical") return true;
  return sideEffectScope !== undefined && ADVISOR_HIGH_RISK_SCOPES.has(sideEffectScope);
}

function truncateForPrompt(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 400 ? `${trimmed.slice(0, 400)}...` : trimmed;
}

/** TodoWrite 输入的「全部完成」声明判定：todos 非空且每项 status=completed。 */
function advisorTodoClaimIsComplete(toolInput: unknown): boolean {
  const todos = (toolInput as { todos?: Array<{ status?: string }> } | undefined)?.todos;
  return (
    Array.isArray(todos) && todos.length > 0 && todos.every((todo) => todo.status === "completed")
  );
}
