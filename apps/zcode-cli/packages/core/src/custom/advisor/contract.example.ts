import type { AdvisorConsultRequest, AdvisorConsultOutcome } from "./contract.js";

/** 工具级快判的触发请求：高危工具执行前。 */
export const advisorToolConsultRequest: AdvisorConsultRequest = {
  modelStep: 3,
  predicateMatched: true,
  question: "Should this tool call proceed?",
  tier: "fast",
  trigger: "tool",
};

/** 顾问判定为「通过」时的结果。 */
export const advisorApprovedOutcome: AdvisorConsultOutcome = {
  state: "approved",
  verdict: "approve",
};
