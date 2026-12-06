import type { AdvisorConsultTier, AdvisorConsultTrigger } from "@zcode/contracts";
import {
  ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT,
  ADVISOR_DEEP_TURN_BUDGET_DEFAULT,
  type AdvisorSettings,
} from "@zcode/shared";
import type { AdvisorSkipReason } from "./contract.js";
import type { AdvisorProjection } from "./projection.js";
import type { AdvisorRuntimeState } from "./state.js";

/** 承诺型把关触发（独立预算桶）：方案批准 / 子代理派发 / 完成声明。 */
const ADVISOR_COMMITMENT_TRIGGERS: ReadonlySet<AdvisorConsultTrigger> = new Set([
  "plan",
  "subagent",
  "todo",
]);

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
  /** 咨询档位：深审不与快判共享每轮预算。 */
  tier: AdvisorConsultTier;
  /** 触发层：承诺型触发走独立预算桶，与深审/快判互不挤占。 */
  trigger: AdvisorConsultTrigger;
}

export type AdvisorGateResult = { ok: true } | { ok: false; reason: AdvisorSkipReason };

/** 首问和格式纠正共享同一个当轮预算桶。 */
export function resolveAdvisorBudget({
  settings,
  tier,
  trigger,
}: Pick<AdvisorGateInput, "settings" | "tier" | "trigger">) {
  if (ADVISOR_COMMITMENT_TRIGGERS.has(trigger)) {
    return {
      turnCount: "turnCommitmentCount",
      turnLimit: settings.commitmentTier.perTurnBudget ?? ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT,
    } as const;
  }
  if (tier === "deep") {
    return {
      turnCount: "turnDeepConsultCount",
      turnLimit: settings.deepTier.perTurnBudget ?? ADVISOR_DEEP_TURN_BUDGET_DEFAULT,
    } as const;
  }
  return { turnCount: "turnConsultCount", turnLimit: settings.perTurnBudget } as const;
}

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

  // 快判/深审/承诺型三桶互不挤占，派发不能消耗回复前的深审预算。
  const budget = resolveAdvisorBudget(input);
  if (input.state[budget.turnCount] >= budget.turnLimit) {
    return { ok: false, reason: "turn-budget" };
  }

  if (input.state.lastProjectionHash === input.projection.hash) {
    return { ok: false, reason: "projection-unchanged" };
  }

  return { ok: true };
}
