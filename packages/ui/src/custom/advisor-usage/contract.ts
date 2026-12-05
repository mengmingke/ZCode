/**
 * 顾问用量面板（自定义托管模块 advisor-usage）的公开契约。
 *
 * 面板当前无入参：数据源固定为顾问单列口径（`scope: "advisor"`），区间状态在面板内部，
 * 文案取当前界面语言。它渲染在「设置 → 自定义 → 顾问」分块里，与顾问配置表单并列。
 *
 * 规格见 docs/custom/custom-settings.md 与 docs/custom/advisor.md §5.4。
 */
export type AdvisorUsagePanelProps = Record<string, never>;
