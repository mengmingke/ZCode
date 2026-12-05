import { z } from "zod";

const reasoningLevelSchema = z.string().trim().min(1);
const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();

/** v1 只支持 GLM 系（同厂、套餐内）；跨厂 BYOK 顾问不在范围内。 */
const glmModelIdSchema = z.string().trim().min(1).regex(/^glm/i, "v1 顾问只支持 GLM 系模型");

export const advisorTierSchema = z.strictObject({
  reasoningLevel: reasoningLevelSchema,
  maxOutputTokens: positiveInt,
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
    modelId: glmModelIdSchema,
    reasoningLevel: reasoningLevelSchema,
  }),
  /** 步级周期：每 N 个 model step 允许一次周期咨询。 */
  intervalSteps: positiveInt,
  perTurnBudget: positiveInt,
  perSessionBudget: positiveInt,
  cooldownSteps: nonNegativeInt,
  minNewTokens: nonNegativeInt,
  fastTier: advisorTierSchema,
  deepTier: advisorTierSchema,
  timeoutMs: z.strictObject({ fast: positiveInt, deep: positiveInt }),
});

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
  // 400 而非 150：GLM-5.4 的判定 JSON 在 150 token 内写不完，截断后整份判定被丢（2026-12-05 实机）。
  fastTier: { reasoningLevel: "low", maxOutputTokens: 400 },
  deepTier: { reasoningLevel: "high", maxOutputTokens: 2048 },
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
