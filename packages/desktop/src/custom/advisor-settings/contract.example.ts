import type { AdvisorSettingsUpdate } from "./contract.js";

/** 只提交改动的顶层键；未提交的键保持原值。 */
export const enableAdvisorUpdate: AdvisorSettingsUpdate = { enabled: true };

export const retuneAdvisorBudget: AdvisorSettingsUpdate = {
  intervalSteps: 6,
  perTurnBudget: 2,
  model: { providerId: "zhipu", modelId: "glm-5.3-flash", reasoningLevel: "high" },
};
