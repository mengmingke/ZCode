import type { AgentRuntimeInternal } from "../../runtime/internal.js";
import type { AdvisorModelIdentity } from "./contract.js";

/**
 * 顾问模块每 runtime 一份的状态（唯一所有者）。
 * AgentRuntime.messageHistory 是历史真相，顾问只读借用，不持副本。
 */
export interface AdvisorRuntimeState {
  /**
   * 本轮实际主模型镜像：步级接缝每次同步，钩子层读它做「顾问 ≠ 主模型」判定。
   * 钩子输入里没有模型字段（BaseHookInput 不带 model），所以只能由步级接缝同步过来。
   */
  currentMainModel?: AdvisorModelIdentity;
  /** 步计数镜像：步级接缝每次同步，工具级读它做批租约与冷却。 */
  currentModelStep: number;
  /** 当前轮 id；换轮时重置轮内预算与冷却。 */
  currentTurnId?: string;
  /** 本轮快判已咨询次数（perTurnBudget，步级+工具级）。 */
  turnConsultCount: number;
  /** 本会话快判已咨询次数（perSessionBudget）。 */
  sessionConsultCount: number;
  /** 本轮深审已咨询次数（deepTier.perTurnBudget，回复前+连败）；与快判分档，互不挤占。 */
  turnDeepConsultCount: number;
  /** 本会话深审已咨询次数（deepTier.perSessionBudget）。 */
  sessionDeepConsultCount: number;
  /** 本轮承诺型把关已咨询次数（commitmentTier.perTurnBudget，方案/派发/完成声明）；与深审/快判互不挤占。 */
  turnCommitmentCount: number;
  /** 本会话承诺型把关已咨询次数（commitmentTier.perSessionBudget）。 */
  sessionCommitmentCount: number;
  /** 上次咨询所在的 model step（冷却口径）。 */
  lastConsultModelStep?: number;
  /** 上次咨询时的投影 token 估算（增量口径）。 */
  lastConsultTokens?: number;
  /** 上次咨询时的投影哈希。 */
  lastProjectionHash?: string;
  /** 批级租约：同一批并行工具只咨询一次。 */
  batchLeaseKey?: string;
  /** 已判过的签名；同一签名不再问。只在拿到可解析判定后登记（失败的咨询没有判过）。 */
  judgedSignatures: Set<string>;
  /** 同一签名的连续失败次数（连败介入）；同签名成功即清零。 */
  failureCounts: Map<string, number>;
  /** 跨签名连续失败次数（无进展介入层）；任一工具成功或无进展咨询发出后清零。 */
  stuckCount: number;
  /** in-flight 租约：同一时刻只允许一个咨询。 */
  inFlight: boolean;
}

const runtimeStates = new WeakMap<AgentRuntimeInternal, AdvisorRuntimeState>();

export function advisorRuntimeState(runtime: AgentRuntimeInternal): AdvisorRuntimeState {
  const existing = runtimeStates.get(runtime);
  if (existing) return existing;
  const created: AdvisorRuntimeState = {
    batchLeaseKey: undefined,
    currentMainModel: undefined,
    currentModelStep: 0,
    currentTurnId: undefined,
    failureCounts: new Map(),
    stuckCount: 0,
    inFlight: false,
    judgedSignatures: new Set(),
    lastConsultModelStep: undefined,
    lastConsultTokens: undefined,
    lastProjectionHash: undefined,
    sessionConsultCount: 0,
    sessionCommitmentCount: 0,
    sessionDeepConsultCount: 0,
    stuckCount: 0,
    turnConsultCount: 0,
    turnCommitmentCount: 0,
    turnDeepConsultCount: 0,
  };
  runtimeStates.set(runtime, created);
  return created;
}

/** 换轮时重置轮内口径（每轮预算与冷却）；会话预算与签名去重跨轮保留。 */
export function syncAdvisorTurnScope(state: AdvisorRuntimeState, turnId?: string): void {
  if (state.currentTurnId === turnId) return;
  state.currentTurnId = turnId;
  state.turnConsultCount = 0;
  state.turnCommitmentCount = 0;
  state.turnDeepConsultCount = 0;
  state.lastConsultModelStep = undefined;
}
