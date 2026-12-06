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
 * 旧 advisor.json 缺少每轮预算时仍能解析。
 */
export const advisorDeepTierSchema = advisorTierSchema.extend({
  perTurnBudget: positiveInt.optional(),
});

export const ADVISOR_DEEP_TURN_BUDGET_DEFAULT = 10;
export const ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT = 10;

export const advisorCommitmentTierSchema = z.strictObject({
  perTurnBudget: positiveInt.optional(),
});

/**
 * 顾问全局配置。文件落在 `<cliStorageRoot>/advisor.json`，core **每次咨询时读**，
 * 因此改文件下一次咨询即生效；文件缺失或损坏一律降级为默认关闭。
 */
const currentAdvisorSettingsSchema = z.strictObject({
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
  cooldownSteps: nonNegativeInt,
  minNewTokens: nonNegativeInt,
  fastTier: advisorTierSchema,
  deepTier: advisorDeepTierSchema,
  // 旧版配置没有承诺预算，读取时补默认值而不是把整份配置判为无效。
  commitmentTier: advisorCommitmentTierSchema.default(() => ({
    perTurnBudget: ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT,
  })),
  timeoutMs: z.strictObject({ fast: positiveInt, deep: positiveInt }),
});

function omitSessionBudget(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.hasOwn(value, "perSessionBudget")
  )
    return value;
  const { perSessionBudget: _retired, ...current } = value as Record<string, unknown>;
  return current;
}

// 仅在读取旧配置时忽略退役键，不能放宽对其他未知字段的校验。
export const advisorSettingsSchema = z.preprocess((value) => {
  const current = omitSessionBudget(value);
  if (!current || typeof current !== "object" || Array.isArray(current)) return current;
  const settings = current as Record<string, unknown>;
  return {
    ...settings,
    deepTier: omitSessionBudget(settings.deepTier),
    commitmentTier: omitSessionBudget(settings.commitmentTier),
  };
}, currentAdvisorSettingsSchema);

// Zod 4 的 partial 仍会填默认值，更新时不能用默认预算覆盖未提交的设置。
export const advisorSettingsUpdateSchema = currentAdvisorSettingsSchema
  .partial()
  .extend({ commitmentTier: advisorCommitmentTierSchema.optional() });

export type AdvisorSettings = z.infer<typeof advisorSettingsSchema>;
export type AdvisorSettingsUpdate = z.infer<typeof advisorSettingsUpdateSchema>;

/** 默认关闭；档位与预算取 docs/custom/advisor.md §3.2/§3.3/§3.4 的口径。 */
export const defaultAdvisorSettings: AdvisorSettings = {
  enabled: false,
  model: {
    providerId: "account:bigmodel-individual-coding-plan",
    modelId: "GLM-5.4",
    reasoningLevel: "high",
  },
  intervalSteps: 10,
  perTurnBudget: 20,
  cooldownSteps: 3,
  minNewTokens: 2000,
  // 输出上限是"帽子"非预留：扩帽不增基础成本，只防截断。150→400（判定 JSON 写不完）→1024
  // （实机 7 条 out 顶到 400 被 length 截断）→2048（用户定）；深审 2048→4096→16384（用户定，
  // 给长思考+三段式建议留足余量）。实际上限仍被 resolveAdvisorMaxOutputTokens 按模型 max 与剩余窗口封顶。
  fastTier: { reasoningLevel: "low", maxOutputTokens: 2048 },
  deepTier: {
    reasoningLevel: "max",
    maxOutputTokens: 16384,
    perTurnBudget: ADVISOR_DEEP_TURN_BUDGET_DEFAULT,
  },
  commitmentTier: {
    perTurnBudget: ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT,
  },
  timeoutMs: { fast: 60_000, deep: 120_000 },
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
