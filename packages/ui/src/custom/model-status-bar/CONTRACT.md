# model-status-bar

会话输入框下方的模型状态栏：最近一轮的首 token 延迟、tok/s、输出，以及会话累计的轮数、输入、缓存命中与输出。规格见 docs/custom/model-status-bar.md。

不变量：

- 只读。只调用 `store.subscribe` / `store.getState()` 与 `zcodeAgentService.onDynamicModelRequestMetrics`，不发送命令、不改投影。
- 精确事实优先：累计与轮输出取自快照，请求完成后取官方请求指标；估算只在没有精确值的空档出现，精确值到达后覆盖。
- 观测时间一律取渲染层单调时钟，不与协议时间戳相减。
- 逐投影采样。常规流式显示每 200 毫秒更新，首样本和终态立即更新。缺少服务商用量时保留可用估算。
- `StatusBarTracker` 随组件卸载丢弃；切换会话或 `store` 变化时重建。

与官方代码的交集：`SessionPane` 的 `conversationBottomDockContent` 在 `{composerNode}` 之后渲染 `<ModelStatusBar>`，浮窗形态不渲染。
