import type { AdvisorAppUsageQueryInput } from "./contract.js";

/**
 * 调用方（sqlite session store 委托）传给 `queryAdvisorAppUsage` 的输入示例：
 * 时间窗用 unix ms，`tzOffsetMs` 是调用端时区相对 UTC 的固定偏移。
 */
export const exampleAdvisorAppUsageQueryInput: AdvisorAppUsageQueryInput = {
  since: 0,
  until: 1_900_000_000_000,
  tzOffsetMs: 0,
};
