# advisor-card

主会话里的**顾问胶囊**：常驻输入框上方胶囊行（与待办/文件变更/活动胶囊同一行），点击弹层展示最近一次顾问咨询（判定、建议正文、模型、用量）与更早的咨询历史。规格见 [docs/custom/advisor.md](../../../../../docs/custom/advisor.md)。

不变量：

- **只读**。组件只消费 v4 快照里的 `advisor` 状态键，不发命令、不改投影、不自行推导顾问状态（六态由 CLI 事件归约得出）。
- **会话级**。顾问事件是出回合追加的（无 turnId），所以胶囊是会话级的，不归任何一轮。
- **不占内容区**。胶囊在胶囊行、详情在弹层（官方 `StatusCapsule` 的 Popover），展开不遮挡主会话；不用内联可展开行（旧形态曾遮挡会话上半边，2026-12-05 修订）。
- **默认无痕**。`advisor` 缺席（顾问默认关闭）或 `consults` 为空时组件渲染 `null`，主会话界面不留任何痕迹。
- **纯派生**。展示数据由 `buildAdvisorCardModel` 从状态键派生（纯函数，不引入 React、不读时钟）；`sequence` 最大的条目是「最新」，因为条目里的 sequence 是该条目内容最后一次更新对应的事件序号。
- **展示顺序与折叠**。最新咨询单独成卡；历史按 `sequence` 降序取五条，每条独立成卡。顾问思考默认收起，展开状态仅属于对应咨询，不写回快照。
- **文案在模块内**。`messages.ts` 按当前语言取值，缺省回退英文；不写官方语言文件。

与官方代码的交集：`packages/ui/src/v4/SessionPane.tsx` 在 `statusCapsules` 里挂载 `<AdvisorStatusCapsule advisor={snapshot?.advisor} locale={locale} />`（一处 import + 一处 JSX）；胶囊外壳复用 `packages/ui/src/v4/ConversationStatusPanel.tsx` 的 `StatusCapsule`（展开互斥、宽度折叠、弹层定位都由官方胶囊行承担）。
