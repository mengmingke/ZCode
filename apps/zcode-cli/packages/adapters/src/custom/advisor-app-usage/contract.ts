import type { AppUsageQueryInput, AppUsageQueryResult } from "@zcode/contracts";

/**
 * 顾问应用级用量单列查询的公开契约（自定义托管模块 cli-advisor-app-usage）。
 *
 * 输入与官方 `queryAppUsage` 同形（时间窗 + 时区偏移），输出同形（`AppUsageQueryResult`），
 * 区别只有口径：只统计 `model_usage` 里 `query_source = 'advisor'` 的行，
 * 且 `turnTotals` / `toolTotals` 置零、`tools` 为空。
 *
 * 规格见 docs/custom/advisor.md §3.5 与 §5.4、docs/custom/custom-settings.md。
 */
export type AdvisorAppUsageQueryInput = AppUsageQueryInput;
export type AdvisorAppUsageQueryResult = AppUsageQueryResult;
