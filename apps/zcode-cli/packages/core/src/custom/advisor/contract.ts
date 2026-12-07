import type {
  AdvisorConsultState,
  AdvisorConsultTier,
  AdvisorConsultTrigger,
  AdvisorConsultUsage,
  AdvisorConsultVerdict,
} from "@zcode/contracts";

/**
 * 顾问跳过 / 不可用的原因码。写入 AdvisorConsultPayload.skipReason。
 *
 * 前七项对应 docs/custom/advisor.md §3.2 的七道闸，按顺序过；
 * 其余是 fail-open 的失败原因（模型不可用 / 主模型未知 / 顾问自身故障 / 请求失败 / 超时 / 用户中断）。
 */
export type AdvisorSkipReason =
  | "same-model"
  | "predicate"
  | "duplicate-signature"
  | "batch-lease"
  | "in-flight"
  | "min-new-tokens"
  | "cooldown"
  | "turn-budget"
  | "projection-unchanged"
  | "stop-hook-active"
  | "failure-threshold"
  | "model-unavailable"
  | "main-model-unknown"
  | "internal-error"
  | "request-failed"
  | "timeout"
  | "aborted"
  | "unparseable-response"
  | "unexpected-tool-calls"
  /** 工具入口直接返回：顾问已关闭 / 问题为空。 */
  | "advisor-disabled"
  | "empty-question";

/** 一次咨询的结果。fail-open 时只有 state 与 skipReason，绝不携带会拦住主任务的判定。 */
export interface AdvisorConsultOutcome {
  state: AdvisorConsultState;
  verdict?: AdvisorConsultVerdict;
  /** 建议正文；驳回时是修正指令（缺什么、改什么、改完继续）。 */
  adviceText?: string;
  /** 顾问自己的思考文本（result.reasoning 拼接）。 */
  reasoningText?: string;
  skipReason?: AdvisorSkipReason;
  usage?: AdvisorConsultUsage;
}

/** 顾问模型身份：配置里的完整三元组。 */
export interface AdvisorModelIdentity {
  providerId: string;
  modelId: string;
  reasoningLevel?: string;
}

/** 顾问在一次触发点上的输入。 */
export interface AdvisorConsultRequest {
  /** 触发方信号：用户中断、轮次切换都经它取消本次咨询。 */
  abortSignal?: AbortSignal;
  /** 批级租约键：同一批并行工具只咨询一次。 */
  batchKey?: string;
  /** 本次咨询记到的 model step（步计数镜像）。 */
  modelStep: number;
  /** 谓词是否命中；工具级读 riskLevel / sideEffectScope，其余层恒为 true。 */
  predicateMatched: boolean;
  /** 本次要顾问回答的问题。 */
  question: string;
  /** 主模型身份：顾问模型必须 ≠ 主模型，相同则静默跳过。 */
  mainModel?: AdvisorModelIdentity;
  /** 事件里的会话 id；缺省用 runtime 自己的会话。 */
  sessionId?: string;
  /** 去重签名：同一 toolName + stableJson(input) 已判过不再问。 */
  signature?: string;
  tier: AdvisorConsultTier;
  trigger: AdvisorConsultTrigger;
  turnId?: string;
}

/** 顾问模型解析结果（档位回退后）。 */
export interface AdvisorResolvedTier {
  maxOutputTokens: number;
  reasoningLevel: string;
}
