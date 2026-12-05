import type { AdvisorSettings } from "@zcode/shared";
import type { AdvisorSkipReason } from "./contract.js";
import type { AdvisorProjection } from "./projection.js";
import type { AdvisorRuntimeState } from "./state.js";

/** 七道闸的输入。 */
export interface AdvisorGateInput {
  /** 批级租约键：同一批并行工具只咨询一次。 */
  batchKey?: string;
  /** 本次咨询记到的 model step。 */
  modelStep: number;
  /** 谓词是否命中。 */
  predicateMatched: boolean;
  projection: AdvisorProjection;
  settings: AdvisorSettings;
  /** 去重签名。 */
  signature?: string;
  state: AdvisorRuntimeState;
}

export type AdvisorGateResult = { ok: true } | { ok: false; reason: AdvisorSkipReason };

/**
 * 七道闸，按顺序过；任一不过即静默跳过并记数（docs/custom/advisor.md §3.2）。
 * 顺序固定：谓词 → 签名去重 → 批内一次 → 增量阈值 → 冷却 → 预算 → 投影哈希。
 */
export function evaluateAdvisorGates(input: AdvisorGateInput): AdvisorGateResult {
  if (!input.predicateMatched) return { ok: false, reason: "predicate" };

  if (input.signature && input.state.judgedSignatures.has(input.signature)) {
    return { ok: false, reason: "duplicate-signature" };
  }

  if (input.state.inFlight) return { ok: false, reason: "in-flight" };
  if (input.batchKey && input.state.batchLeaseKey === input.batchKey) {
    return { ok: false, reason: "batch-lease" };
  }

  const lastTokens = input.state.lastConsultTokens;
  if (lastTokens !== undefined && input.projection.tokens - lastTokens < input.settings.minNewTokens) {
    return { ok: false, reason: "min-new-tokens" };
  }

  const lastStep = input.state.lastConsultModelStep;
  if (lastStep !== undefined && input.modelStep - lastStep < input.settings.cooldownSteps) {
    return { ok: false, reason: "cooldown" };
  }

  if (input.state.turnConsultCount >= input.settings.perTurnBudget) {
    return { ok: false, reason: "turn-budget" };
  }
  if (input.state.sessionConsultCount >= input.settings.perSessionBudget) {
    return { ok: false, reason: "session-budget" };
  }

  if (input.state.lastProjectionHash === input.projection.hash) {
    return { ok: false, reason: "projection-unchanged" };
  }

  return { ok: true };
}
