import { z } from "zod";

const reasoningLevelSchema = z.string().trim().min(1);
const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();

/** 顾问模型从活 catalog 选，可跨厂（2026-12-05 放开 v1 的 GLM 系限制）；必须 ≠ 主模型（consult 时校验）。 */
const advisorModelIdSchema = z.string().trim().min(1);

export const advisorTierSchema = z.strictObject({
  reasoningLevel: reasoningLevelSchema,
  maxOutputTokens: positiveInt,
});

/**
 * 深审档另有独立预算（2026-12-05：快判曾当轮吃光共享预算，深审在装机版从未运行）。
 * 可选 + core 侧默认（每轮 1 / 每会话 6），旧 advisor.json 缺这两键仍能解析，不会静默禁用。
 */
export const advisorDeepTierSchema = advisorTierSchema.extend({
  perTurnBudget: positiveInt.optional(),
  perSessionBudget: positiveInt.optional(),
});

/**
 * 承诺型把关（方案批准/子代理派发/完成声明）的独立预算：与回复前/连败的深审预算互不挤占
 * （2026-12-05 用户裁决"独立承诺预算"——派发每轮可多次且签名各异，共享会饿死回复前把关）。
 * 可选 + core 侧默认（每轮 2 / 每会话 8），旧 advisor.json 缺键仍能解析。
 */
export const advisorCommitmentTierSchema = z.strictObject({
  perTurnBudget: positiveInt.optional(),
  perSessionBudget: positiveInt.optional(),
});

/**
 * 顾问全局配置。文件落在 `<cliStorageRoot>/advisor.json`，core **每次咨询时读**，
 * 因此改文件下一次咨询即生效；文件缺失或损坏一律降级为默认关闭。
 */
export const advisorSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  /** 顾问模型完整三元组；必须 ≠ 主模型（consult 时校验，相同时静默跳过）。 */
  model: z.strictObject({
    providerId: z.string().trim().min(1),
    modelId: advisorModelIdSchema,
    reasoningLevel: reasoningLevelSchema,
  }),
  /** 步级周期：每 N 个 model step 允许一次周期咨询。 */
  intervalSteps: positiveInt,
  perTurnBudget: positiveInt,
  perSessionBudget: positiveInt,
  cooldownSteps: nonNegativeInt,
  minNewTokens: nonNegativeInt,
  fastTier: advisorTierSchema,
  deepTier: advisorDeepTierSchema,
  commitmentTier: advisorCommitmentTierSchema,
  timeoutMs: z.strictObject({ fast: positiveInt, deep: positiveInt }),
});

/** 深审独立预算默认值（core 读取缺省键时套用，与 defaultAdvisorSettings 同源）。 */
export const ADVISOR_DEEP_TURN_BUDGET_DEFAULT = 1;
export const ADVISOR_DEEP_SESSION_BUDGET_DEFAULT = 6;

/** 承诺型把关独立预算默认值（方案批准/子代理派发/完成声明共用，与回复前/连败互不挤占）。 */
export const ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT = 2;
export const ADVISOR_COMMITMENT_SESSION_BUDGET_DEFAULT = 8;

/** 表单只提交改动的顶层键；未提交的键保持原值。 */
export const advisorSettingsUpdateSchema = advisorSettingsSchema.partial();

export type AdvisorSettings = z.infer<typeof advisorSettingsSchema>;
export type AdvisorSettingsUpdate = z.infer<typeof advisorSettingsUpdateSchema>;

/** 默认关闭；档位与预算取 docs/custom/advisor.md §3.2/§3.3/§3.4 的口径。 */
export const defaultAdvisorSettings: AdvisorSettings = {
  enabled: false,
  model: { providerId: "zhipu", modelId: "glm-5.3", reasoningLevel: "high" },
  intervalSteps: 4,
  perTurnBudget: 3,
  perSessionBudget: 12,
  cooldownSteps: 3,
  minNewTokens: 2000,
  // 输出上限是"帽子"非预留：扩帽不增基础成本，只防截断。150→400（判定 JSON 写不完）→1024
  // （实机 7 条 out 顶到 400 被 length 截断）→2048（用户定）；深审 2048→4096→16384（用户定，
  // 给长思考+三段式建议留足余量）。实际上限仍被 resolveAdvisorMaxOutputTokens 按模型 max 与剩余窗口封顶。
  fastTier: { reasoningLevel: "low", maxOutputTokens: 2048 },
  deepTier: {
    reasoningLevel: "high",
    maxOutputTokens: 16384,
    perTurnBudget: ADVISOR_DEEP_TURN_BUDGET_DEFAULT,
    perSessionBudget: ADVISOR_DEEP_SESSION_BUDGET_DEFAULT,
  },
  commitmentTier: {
    perTurnBudget: ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT,
    perSessionBudget: ADVISOR_COMMITMENT_SESSION_BUDGET_DEFAULT,
  },
  timeoutMs: { fast: 30_000, deep: 90_000 },
};

export type AdvisorSettingsResult =
  | { status: "ready"; settings: AdvisorSettings }
  | { status: "missing" | "invalid" | "failed" };

export interface AdvisorSettingsPort {
  read(): Promise<AdvisorSettingsResult>;
  update(input: AdvisorSettingsUpdate): Promise<AdvisorSettingsResult>;
}

export const AdvisorSettingsChannels = {
  Read: "zcode:custom:advisor-settings:read",
  Update: "zcode:custom:advisor-settings:update",
} as const;
