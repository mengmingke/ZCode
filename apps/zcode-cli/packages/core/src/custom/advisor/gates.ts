import type { AdvisorConsultTier, AdvisorConsultTrigger } from "@zcode/contracts";
import {
  ADVISOR_COMMITMENT_SESSION_BUDGET_DEFAULT,
  ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT,
  ADVISOR_DEEP_SESSION_BUDGET_DEFAULT,
  ADVISOR_DEEP_TURN_BUDGET_DEFAULT,
  type AdvisorSettings,
} from "@zcode/shared";
import type { AdvisorSkipReason } from "./contract.js";
import type { AdvisorProjection } from "./projection.js";
import type { AdvisorRuntimeState } from "./state.js";

/** 承诺型把关触发（独立预算桶）：方案批准 / 子代理派发 / 完成声明。 */
const ADVISOR_COMMITMENT_TRIGGERS: ReadonlySet<string> = new Set(["plan", "subagent", "todo"]);

/** 承诺型触发走独立预算桶（gates 预算闸与 consult 计数/回滚共用同一口径）。 */
export function isAdvisorCommitmentTrigger(trigger: AdvisorConsultTrigger): boolean {
  return ADVISOR_COMMITMENT_TRIGGERS.has(trigger);
}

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
  /** 咨询档位：预算闸按档分流，深审不与快判共享每轮/会话预算。 */
  tier: AdvisorConsultTier;
  /** 触发层：承诺型触发走独立预算桶，与深审/快判互不挤占。 */
  trigger: AdvisorConsultTrigger;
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

  // 新鲜度闸（增量阈值/冷却）是快判导向的防高频手段，跨档共享会饿死回复前深审：
  // 最终回复往往不足 minNewTokens、且距上次快判不足 cooldownSteps（2026-12-05 dev 实测
  // deep/stop 被 min-new-tokens 跳过）。深审改用独立预算 + stopHookActive/签名去重防重复，
  // 豁免这两道闸，保证每轮回复前把关真正运行。无进展层同为方向审阅（失败计数已达阈值，
  // 增量往往很小），同样豁免；防重复靠计数清零 + stuck:<sig> 签名。
  if (input.tier !== "deep" && input.trigger !== "stuck") {
    const lastTokens = input.state.lastConsultTokens;
    if (
      lastTokens !== undefined &&
      input.projection.tokens - lastTokens < input.settings.minNewTokens
    ) {
      return { ok: false, reason: "min-new-tokens" };
    }

    const lastStep = input.state.lastConsultModelStep;
    if (lastStep !== undefined && input.modelStep - lastStep < input.settings.cooldownSteps) {
      return { ok: false, reason: "cooldown" };
    }
  }

  // 预算分桶（2026-12-05）：快判/深审/承诺型三桶互不挤占——派发每轮可多次且签名各异，
  // 与回复前共享深审桶会饿死回复前把关（独立承诺预算为用户裁决）。
  const isCommitment = ADVISOR_COMMITMENT_TRIGGERS.has(input.trigger);
  if (isCommitment) {
    const commitmentTurnBudget =
      input.settings.commitmentTier.perTurnBudget ?? ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT;
    const commitmentSessionBudget =
      input.settings.commitmentTier.perSessionBudget ?? ADVISOR_COMMITMENT_SESSION_BUDGET_DEFAULT;
    if (input.state.turnCommitmentCount >= commitmentTurnBudget) {
      return { ok: false, reason: "turn-budget" };
    }
    if (input.state.sessionCommitmentCount >= commitmentSessionBudget) {
      return { ok: false, reason: "session-budget" };
    }
  } else if (input.tier === "deep") {
    const deepTurnBudget =
      input.settings.deepTier.perTurnBudget ?? ADVISOR_DEEP_TURN_BUDGET_DEFAULT;
    const deepSessionBudget =
      input.settings.deepTier.perSessionBudget ?? ADVISOR_DEEP_SESSION_BUDGET_DEFAULT;
    if (input.state.turnDeepConsultCount >= deepTurnBudget) {
      return { ok: false, reason: "turn-budget" };
    }
    if (input.state.sessionDeepConsultCount >= deepSessionBudget) {
      return { ok: false, reason: "session-budget" };
    }
  } else {
    if (input.state.turnConsultCount >= input.settings.perTurnBudget) {
      return { ok: false, reason: "turn-budget" };
    }
    if (input.state.sessionConsultCount >= input.settings.perSessionBudget) {
      return { ok: false, reason: "session-budget" };
    }
  }

  if (input.state.lastProjectionHash === input.projection.hash) {
    return { ok: false, reason: "projection-unchanged" };
  }

  return { ok: true };
}
