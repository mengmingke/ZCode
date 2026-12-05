// 顾问（advisor）状态键：v4 协议侧的**会话级**派生状态。
//
// 唯一真相源是顾问自己的持久化事件（SessionEventType.AdvisorConsult）；本文件只定义
// 「这些事件归约之后状态长什么样」。顾问事件是**出回合追加**的（无 turnId），所以它的
// 状态是会话级的，不归任何一轮——UI 不自行推导顾问状态，只读本键。
// 规格见 docs/custom/advisor.md（§4 状态所有者、§5.3 顾问事件与状态行）。
import { z } from "zod";

/** 咨询触发层：步级周期/阶段结论、工具级高危、回复前把关、连败介入、主模型主动请教、方案批准把关、子代理派发把关、完成声明把关、无进展介入。 */
export const advisorConsultTriggerSchema = z.enum([
  "step",
  "periodic",
  "tool",
  "stop",
  "failure",
  "active",
  "plan",
  "subagent",
  "todo",
  "stuck",
]);
export type AdvisorConsultTrigger = z.infer<typeof advisorConsultTriggerSchema>;

/** 两档响应：快判（步级/工具级/无进展）与深审（回复前/连败/方案批准/子代理派发/完成声明）。 */
export const advisorConsultTierSchema = z.enum(["fast", "deep"]);
export type AdvisorConsultTier = z.infer<typeof advisorConsultTierSchema>;

/** 六态：咨询中 / 通过 / 驳回 / 附建议 / 跳过 / 不可用。 */
export const advisorConsultStateSchema = z.enum([
  "consulting",
  "approved",
  "rejected",
  "advised",
  "skipped",
  "unavailable",
]);
export type AdvisorConsultState = z.infer<typeof advisorConsultStateSchema>;

/** 判定三态；工具级高危与方案批准的 reject 映射为硬拦。 */
export const advisorConsultVerdictSchema = z.enum(["approve", "reject", "advise"]);
export type AdvisorConsultVerdict = z.infer<typeof advisorConsultVerdictSchema>;

/** 顾问用量（与 model_usage 里 query_source='advisor' 的行同口径，不进任务级 totalTokens）。 */
export const advisorConsultUsageSchema = z.object({
  input: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  output: z.number(),
  reasoning: z.number(),
});
export type AdvisorConsultUsage = z.infer<typeof advisorConsultUsageSchema>;

/** 实际使用的顾问模型三元组；模型解析失败时缺席。 */
export const advisorConsultModelSchema = z.object({
  providerId: z.string(),
  modelId: z.string(),
  reasoningLevel: z.string().optional(),
});
export type AdvisorConsultModel = z.infer<typeof advisorConsultModelSchema>;

/** 一条咨询在状态键里的样子：consulting 与终态共用 consultId，按它合并成同一条。 */
export const advisorConsultEntrySchema = z.object({
  consultId: z.string(),
  trigger: advisorConsultTriggerSchema,
  tier: advisorConsultTierSchema,
  state: advisorConsultStateSchema,
  verdict: advisorConsultVerdictSchema.optional(),
  adviceText: z.string().optional(),
  reasoningText: z.string().optional(),
  model: advisorConsultModelSchema.optional(),
  durationMs: z.number().optional(),
  usage: advisorConsultUsageSchema.optional(),
  skipReason: z.string().optional(),
  /** 事件日志序号（SessionEvent.sequenceNumber）：会话级单调、跨 runtime 稳定。 */
  sequence: z.number(),
});
export type AdvisorConsultEntry = z.infer<typeof advisorConsultEntrySchema>;

/** 冷快照与增量都只保留最近 N 条；被丢弃时置 truncated。 */
export const ADVISOR_CONSULT_LIMIT = 20;

export const advisorStateSchema = z.object({
  /** 已应用的最大事件日志序号；投影侧据此拒重放。 */
  lastSequence: z.number(),
  truncated: z.boolean().optional(),
  /** 时间正序，最新在末尾。 */
  consults: z.array(advisorConsultEntrySchema),
});
export type AdvisorState = z.infer<typeof advisorStateSchema>;

/**
 * 事件载荷的结构化入参；shared 不得反向依赖 contracts，所以这里只能结构化定义。
 * bootstrap 侧把 contracts 的 AdvisorConsultPayload 展开后赋给本类型并补上事件信封的
 * sequenceNumber，那行赋值本身就是「两边形状不漂移」的编译期闸。
 */
export interface AdvisorConsultEnvelope {
  consultId: string;
  sessionId?: string;
  trigger: AdvisorConsultTrigger;
  tier: AdvisorConsultTier;
  state: AdvisorConsultState;
  verdict?: AdvisorConsultVerdict;
  adviceText?: string;
  reasoningText?: string;
  model?: { providerId: string; modelId: string; reasoningLevel?: string };
  durationMs?: number;
  usage?: {
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    reasoning: number;
  };
  skipReason?: string;
  /** 由投影侧填事件信封的 sequenceNumber；payload 不带序号（顾问不自造 per-runtime 序号）。 */
  sequence: number;
}
