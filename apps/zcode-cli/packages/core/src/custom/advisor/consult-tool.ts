// 主模型主动请教顾问的工具（MiniMax advisor-tool 路线，docs/custom/advisor.md §3.7）。
// 被动四层靠外部启发式猜关键路径；真正知道"哪步没把握"的是主模型自己，故给它一个主动请教入口。
import type { ToolEntry, ToolHandler } from "../../tool/types.js";
import type { AgentRuntimeInternal } from "../../runtime/internal.js";
import { readAdvisorSettings } from "./settings.js";
import { runAdvisorConsult } from "./consult.js";
import { advisorRuntimeState } from "./state.js";

export const CONSULT_ADVISOR_TOOL_NAME = "ConsultAdvisor";

const MAX_CONSULT_ADVISOR_MODEL_BYTES = 32_000;

// 主模型指引随工具 description 曝光（照 MiniMax 注入主模型 <advisor> 块的思路）：
// 何时调、如何对待建议、冲突不静默转向。
const CONSULT_ADVISOR_DESCRIPTION = [
  "Ask the read-only advisor model for a second opinion when YOU are uncertain about a plan, design choice, or review point. You decide when a decision is critical; the advisor only reads the conversation and answers.",
  "",
  "When to call:",
  "- Before committing to a non-obvious plan, architecture choice, or risky change you are not confident about.",
  "- At a review point where your own evidence is thin or conflicting.",
  "- Do NOT call for routine steps you are confident about, or to re-confirm work already verified.",
  "",
  "How to use the answer:",
  "- Write your specific uncertainty in `question` (the advisor sees the conversation but not your private reasoning).",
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
      return {
        state: "skipped",
        skipReason: "advisor-disabled",
        advice: "Advisor is disabled. Continue with your best judgment.",
      } satisfies ConsultAdvisorOutput;
    }
    if (question.length === 0) {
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
      timeoutMs: 120_000,
      maxOutputBytes: MAX_CONSULT_ADVISOR_MODEL_BYTES,
      sideEffectScope: "none",
      riskLevel: "low",
      needsApproval: false,
    },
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
