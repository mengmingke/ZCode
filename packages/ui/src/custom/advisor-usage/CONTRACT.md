# advisor-usage

顾问用量面板：复用官方 App Usage 的区间切换、热力图、按日模型趋势与模型占比饼图，数据源换成顾问单列口径（`scope: "advisor"`）。只统计 `model_usage` 里 `query_source='advisor'` 的行，不展示会话 / 轮次 / 工具维度。规格见 `docs/custom/custom-settings.md` 与 `docs/custom/advisor.md` §5.4。
