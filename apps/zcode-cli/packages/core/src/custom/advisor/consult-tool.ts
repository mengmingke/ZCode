// 主模型主动请教顾问的工具（MiniMax advisor-tool 路线，docs/custom/advisor.md §3.7）。
// 被动四层靠外部启发式猜关键路径；真正知道"哪步没把握"的是主模型自己，故给它一个主动请教入口。
import type { ToolEntry, ToolHandler } from "../../tool/types.js";
import type { AgentRuntimeInternal } from "../../runtime/internal.js";
import { readAdvisorSettings, readAdvisorSettingsSync } from "./settings.js";
import { recordSkippedAdvisorConsult, runAdvisorConsult } from "./consult.js";
import { advisorRuntimeState } from "./state.js";

export const CONSULT_ADVISOR_TOOL_NAME = "ConsultAdvisor";

const MAX_CONSULT_ADVISOR_MODEL_BYTES = 32_000;

/** 主动请教的稳定身份：工具入口被拦下时也要用它发跳过事件。 */
function activeIdentity(runtime: AgentRuntimeInternal) {
  return {
    consultId: `advisor_${crypto.randomUUID()}`,
    sessionId: runtime.sessionId as never,
    tier: "deep" as const,
    trigger: "active" as const,
  };
}

// 主模型指引随工具 description 曝光（照 MiniMax 注入主模型 <advisor> 块的思路）：
// 何时调、怎么问、如何对待建议。与 system-guidance.ts 同口径。
const CONSULT_ADVISOR_DESCRIPTION = [
  "Ask the read-only advisor model for a second opinion. It only reads the conversation and answers; it never acts.",
  "",
  "Call it once, before you recommend or implement, when any of these holds:",
  "- You have checked the available evidence and two technical choices remain that lead to different implementations, and choosing wrong could cause data loss, duplicated side effects, or significant rework.",
  "- You are about to take an action that is hard to reverse or takes effect outside this workspace (delete, migrate, publish, push, change permissions) and you have no reproducible check for it.",
  "- You are planning a long task and see a risk that execution quality will drop (many steps, wide surface, weak verification); ask early, while the plan is still cheap to change.",
  "",
  "Do not call it:",
  "- for a fact you can verify locally — verify it first;",
  "- for a missing user preference or product decision — ask the user;",
  "- for routine steps you are confident about, or to re-confirm work already verified;",
  "- again about the same decision unless new evidence changed it. Its per-turn budget is shared with the pre-reply review.",
  "",
  "How to use the answer:",
  "- In `question`, state what you are deciding, which evidence conflicts, and what goes wrong if you choose wrong. The advisor sees the conversation but not your private reasoning.",
  "- Treat the advice as input, not authority. If it conflicts with your own evidence, do NOT silently pivot: state the conflict and ask again or justify your choice.",
  "- The advisor never acts, never calls tools, and never continues your task; only you do.",
].join("\n");

interface ConsultAdvisorInput {
  question?: unknown;
}

interface ConsultAdvisorOutput {
  state: string;
  verdict?: string;
  advice?: string;
  reasoning?: string;
  skipReason?: string;
}

function createHandler(runtime: AgentRuntimeInternal): ToolHandler {
  return async (input, context) => {
    const raw = (input as ConsultAdvisorInput).question;
    const question = typeof raw === "string" ? raw.trim() : "";
    const settings = await readAdvisorSettings();
    if (!settings?.enabled) {
      await recordSkippedAdvisorConsult(runtime, activeIdentity(runtime), "advisor-disabled");
      return {
        state: "skipped",
        skipReason: "advisor-disabled",
        advice: "Advisor is disabled. Continue with your best judgment.",
      } satisfies ConsultAdvisorOutput;
    }
    if (question.length === 0) {
      await recordSkippedAdvisorConsult(runtime, activeIdentity(runtime), "empty-question");
      return {
        state: "skipped",
        skipReason: "empty-question",
        advice: "Provide a specific question describing what you are uncertain about.",
      } satisfies ConsultAdvisorOutput;
    }
    const state = advisorRuntimeState(runtime);
    const outcome = await runAdvisorConsult(runtime, settings, {
      abortSignal: context.abortSignal,
      mainModel: state.currentMainModel,
      modelStep: state.currentModelStep,
      predicateMatched: true,
      question,
      tier: "deep",
      trigger: "active",
    });
    return {
      state: outcome.state,
      verdict: outcome.verdict,
      advice: outcome.adviceText,
      reasoning: outcome.reasoningText,
      skipReason: outcome.skipReason,
    } satisfies ConsultAdvisorOutput;
  };
}

function formatConsultAdvisorModelContent(output: unknown): string {
  const result = output as ConsultAdvisorOutput;
  if (result.state === "skipped" || result.state === "unavailable") {
    return `Advisor consultation did not produce a verdict (${result.skipReason ?? result.state}). ${result.advice ?? "Continue with your best judgment."}`;
  }
  const parts = [`Advisor verdict: ${result.verdict ?? result.state}.`];
  if (result.advice) parts.push(`Advice: ${result.advice}`);
  if (result.reasoning) parts.push(`Advisor reasoning: ${result.reasoning}`);
  return parts.join("\n");
}

/** 读不到配置时的兜底等待上限（handler 随后会按 advisor-disabled 返回）。 */
const ACTIVE_CONSULT_TIMEOUT_FALLBACK_MS = 120_000;
/** 工具超时要比顾问自身时限宽一点：让超时以顾问事件呈现，而不是执行器硬杀。 */
const ACTIVE_CONSULT_TIMEOUT_MARGIN_MS = 15_000;

/** 主动请教的等待上限：按当前配置的深审超时解析（配置每次咨询现读，改设置立即生效）。 */
function activeConsultTimeoutMs(): number {
  const deep = readAdvisorSettingsSync()?.timeoutMs.deep;
  return (deep ?? ACTIVE_CONSULT_TIMEOUT_FALLBACK_MS) + ACTIVE_CONSULT_TIMEOUT_MARGIN_MS;
}

/** 顾问启用时注册；handler 闭包持有 runtime，咨询走深审档并计入深审独立预算。 */
export function createAdvisorConsultTool(runtime: AgentRuntimeInternal): ToolEntry {
  return {
    capability: "Ask the read-only advisor model for a second opinion on an uncertain decision",
    metadata: {
      name: CONSULT_ADVISOR_TOOL_NAME,
      description: CONSULT_ADVISOR_DESCRIPTION,
      readOnly: true,
      destructive: false,
      concurrentSafe: false,
      timeoutMs: activeConsultTimeoutMs(),
      maxOutputBytes: MAX_CONSULT_ADVISOR_MODEL_BYTES,
      sideEffectScope: "none",
      riskLevel: "low",
      needsApproval: false,
    },
    // 固定 120s 会早于深审自身时限（默认 120s、用户可调）把工具砍掉；每次调用按现配置解析。
    resolveTimeoutBudgetMs: () => activeConsultTimeoutMs(),
    handler: createHandler(runtime),
    formatModelContent: formatConsultAdvisorModelContent,
    inputSchema: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "The specific plan / design / review point you are uncertain about.",
        },
      },
      required: ["question"],
    },
    outputSchema: {
      type: "object",
      properties: {
        state: { type: "string" },
        verdict: { type: "string" },
        advice: { type: "string" },
        reasoning: { type: "string" },
        skipReason: { type: "string" },
      },
    },
    permission: {
      permission: "advisor.consult",
      reason: "ConsultAdvisor asks the read-only advisor model for a second opinion",
      riskLevel: "low",
      sideEffectScope: "none",
      needsApproval: false,
      patternSources: ["toolName"],
      alwaysAllowPatternSources: ["toolName"],
      denyPriority: "beforeAsk",
    },
    resultBudget: {
      maxInlineBytes: MAX_CONSULT_ADVISOR_MODEL_BYTES,
      maxModelBytes: MAX_CONSULT_ADVISOR_MODEL_BYTES,
      strategy: "truncate",
      preview: { maxBytes: MAX_CONSULT_ADVISOR_MODEL_BYTES, direction: "head" },
    },
    timeout: { defaultMs: 120_000, maxMs: 120_000, allowCallOverride: false },
    cancellation: {
      supported: true,
      cleanup: "none",
      userVisibleMessage: "ConsultAdvisor was cancelled before the advisor replied",
    },
    trace: {
      required: true,
      propagateToAdapters: false,
      recordInput: "summary",
      recordOutput: "summary",
    },
  };
}
