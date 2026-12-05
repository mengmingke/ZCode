# cli-advisor-app-usage

顾问应用级用量单列查询（adapters 自定义托管模块）。只统计 `model_usage` 里 `query_source = 'advisor'` 的行，返回结构与官方 `queryAppUsage` 同形，交由官方 `buildAppUsageSnapshot` 组装快照。轮次与工具维度置零。规格见 `docs/custom/advisor.md` §3.5 / §5.4 与 `docs/custom/custom-settings.md`。
