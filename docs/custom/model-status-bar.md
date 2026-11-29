# 模型状态栏

## 背景与触发场景

- 用户希望在自定义构建的会话输入框下方，常驻一条模型状态栏，实时显示 token 速率、本轮吞吐和缓存命中等情况，形态参考社区插件 `zcode-tokenspeed` 的 TPS 状态栏：

  ```text
  ● 首 token 3.2s · 110 tok/s · out 2.1k │ 第 3 轮 · 输入 15m · 命中 15m · 平均命中 97.01% · 累出 119k
  ```

- 那个插件靠改写已安装客户端的 `app.asar` 注入脚本实现，官方一升级就失效。本功能做成自定义分支的原生模块，读官方已有的数据，不打补丁。
- 现状核对基于官方 v4.0.0（`a4b44451`）的源码阅读，数据入口见下表。

## 数据依据

| 指标                         | 来源                                           | 位置                                                 | 精确度                            |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------------------- | --------------------------------- |
| 累计输入、缓存命中、累计输出 | `snapshot.usage.cumulative`                    | `packages/shared/src/zcode-protocol-v4/snapshot.ts`  | 精确。冷恢复的会话从 0 起累加     |
| 平均命中率                   | `snapshot.usage.contextWindow.cache.hitRate`   | `packages/shared/src/zcode-task-types-core.ts`       | 精确。缺失时用 命中 ÷ 输入        |
| 本轮输出                     | `turnHeader.outputTokens`                      | `packages/shared/src/zcode-protocol-v4/rows.ts`      | 精确；生成中未到达时用估算        |
| 本轮状态                     | `turnHeader.state`、`snapshot.control.canStop` | 同上                                                 | 精确                              |
| 轮数                         | 已加载行窗口里的 `turnHeader` 数量             | 同上                                                 | 长会话只加载了尾窗时是下界        |
| 请求级首内容时间、生成时长   | `ModelRequestMetricsFact`                      | `packages/shared/src/zcode-protocol-v4/telemetry.ts` | 精确，请求完成后到达；旧 CLI 不发 |
| 生成中的实时速率、首 token   | 渲染层观测流式文本增量                         | 本模块                                               | 估算                              |

- 挂载点：`packages/ui/src/v4/SessionPane.tsx` 的 `conversationBottomDockContent`，`{composerNode}` 之后。作用域内已有 `lease`、`effectiveSessionId`、`isFloatingPresentation` 与工作区三个 prop。
- 订阅入口：`store.subscribe` + `store.getState()`（与同文件里检测轮次完成边沿的用法相同）；`zcodeAgentService.onDynamicModelRequestMetrics?.(target)`（与扩展进程 `generationPump` 相同）。
- 速率定义复用官方 `calculateOutputTps`：输出 token ÷（请求时长 − 首内容时间），与开发者工具面板、扩展进程一致。

## 产品规则

1. 自定义构建中，每个渲染了输入框的会话面板，在输入框下方居中显示状态栏。浮窗形态（`isFloatingPresentation`）不显示。未注入 `ZCODE_CUSTOM_BUILD` 的构建不渲染。
2. 当前会话没有任何轮次时不显示。
3. 内容分两组，左组是最近一轮，右组是会话累计：首 token、tok/s、out │ 第 N 轮、输入、命中、平均命中、累出。某一项没有事实时不显示这一项，不显示 0 或占位符。
4. tok/s：生成中取 4 秒滑动窗口的实时速度；本轮已有精确请求指标后，用精确值替换；工具执行等静默期保持最近一次速度，不归零。
5. 首 token：请求完成前显示渲染层观测值（从观测到本轮开始到首个非空增量）；请求完成后显示官方 `timeToFirstContentMs`。中途打开一个正在生成的会话，在拿到精确值前不显示估算。
6. 精确事实优先。估算只在没有精确事实的空档出现，精确值到达后覆盖。
7. 回放不算实时流量。一次通知里到达的文本量明显超出实时输出时，不计入速率窗口，并以它为新的基线重新起步。
8. 状态点：生成中为成功色并轻微脉动，其余为弱化色。
9. 胶囊只用语义 token（表面、边框、前景、`text-ui-*` 字号档），在浅色、深色、Zai 变体与液态玻璃下保持可读。宽度不足时按优先级隐藏分段：先隐藏本轮 out，再隐藏首 token，最后隐藏 tok/s；会话累计段最后才隐藏。
10. 只读：不发送命令，不修改投影。生成中最多每 500 毫秒重渲染一次，不生成时没有定时器。
11. 文案表放模块内，按当前语言取值（zh-CN、en-US），其余语言回退英文；不合并进官方语言文件。

## 状态所有者与事件顺序

- 事实的所有者是 CLI 投影（快照）与官方请求指标事件。本模块不持有第二份可渲染状态。
- 模块内只有一个不参与渲染的 `TurnMetricsTracker`：记录"投影不保存"的观测时间与估算 token，随组件卸载丢弃。

```text
CLI ──帧──▶ ConversationProjectionStore ──subscribe──▶ tracker.ingest(行文本长度) ──▶ 估算样本
 │                                                              │
 └──modelRequestMetrics──▶ tracker.recordRequest(精确值) ◀──────┘
                                                                    │
                                              派生状态栏模型 ──节流 500ms──▶ React 渲染
```

- 一轮开始：最新的 `turnHeader` 换成新的轮且状态为 running，tracker 开始一轮并记下观测到的开始时间。
- 流式中：每次通知对比各流式行的文本长度，增量转为估算 token，推进滑动窗口。
- 请求完成：`ModelRequestMetricsFact`（`querySource === "main_turn"`，`sessionId` 匹配）到达，记下精确输出、首内容时间与生成时长，清空下一次请求的估算基线。
- 一轮结束：`turnHeader.state` 离开 running，tok/s 取精确值；没有精确值时保留最后估算。
- 切换会话或组件卸载：tracker 丢弃。

## 接口

- `packages/ui/src/custom/model-status-bar/index.ts` 导出 `ModelStatusBar`，属性 `sessionId`、`store`、`workspacePath`、`workspaceIdentity`、`remoteSessionId`。`sessionId` 或 `store` 为空时返回 `null`。
- 纯逻辑在 `metrics.ts`（估算、格式化、tracker、派生模型），不依赖 React，可被 `custom/tests` 直接导入。

## 接缝

官方文件里的改动都带 `[custom] model-status-bar` 标记，清单见 `CUSTOM.md` 第 12 节。

| 文件                                 | 改动                                       | 用途       |
| ------------------------------------ | ------------------------------------------ | ---------- |
| `packages/ui/src/v4/SessionPane.tsx` | import 两行；`{composerNode}` 之后一段 JSX | 挂载状态栏 |

## 不在范围内

- 没有显示/隐藏的设置项，自定义构建里常驻。
- 不显示上下文占用百分比；输入框工具栏的官方用量圆环已有。
- 历史会话重新打开后，累计值从冷恢复后开始累加；完整的持久化用量在 SQLite 里，本功能不另读。
- 侧栏里的会话面板（框选副屏、子 agent 会话）同样显示，靠容器查询在窄宽度下收缩。
- 官方 E2E 对输入区高度有几何断言。自定义构建里状态栏会让输入区变高，这些用例描述的是官方构建，不修改。

## 验收场景

| 编号 | 场景                                                                       | 预期                                                            | 状态                 |
| ---- | -------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------- |
| M1   | 回归检查 `node --import tsx --test custom/tests/model-status-bar.test.mjs` | 估算、格式化、跟踪器、派生模型的检查通过                        | 已通过，2026-11-29   |
| M2   | 视图渲染检查                                                               | 同一份模型在 SSR 下输出预期分段；缺事实时不出现占位与悬空分隔符 | 已通过，2026-11-29   |
| M3   | 静态预览 `node custom/tools/preview-custom-ui.mjs` 后打开生成的页面        | 胶囊在深色、浅色、液态玻璃下可读；窄宽度下按优先级收缩          | 已执行，2026-11-29   |
| M4   | 打包后发一条消息                                                           | 生成中出现状态点与 tok/s；结束后出现首 token 与 out             | 待实测，需要完整打包 |
| M5   | 多轮会话                                                                   | 轮数、输入、命中、累出随轮次增长；tok/s 在工具执行期间保持      | 待实测               |
| M6   | 切换会话                                                                   | 状态栏只显示当前会话的数据                                      | 待实测               |

## 验证记录

2026-11-29，分支 `custom/liquid-glass-status-bar`。环境：Windows，Node 26.13.1（仓库锁定 24.14.0），pnpm 10.33.2。依赖是 `pnpm install --ignore-scripts` 的最小安装，没有 Electron，所以没有打包实测。

| 检查                                                                 | 结果                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1 回归检查                                                          | 14 项通过：估算与格式化、从空行开始观测的一轮、中途接手、静默期保持、回放基线、同一轮重跑、换轮、缺首内容时间、会话累计、视图 3 项、接缝在位                                                                                                                                            |
| M3 静态预览                                                          | `preview-custom-ui.mjs` 把真实组件用 SSR 渲染进仿照官方类名的页面，`@tailwindcss/vite` 编译官方 `styles.css`。Chromium 截图核对：720px 完整显示；420px 收起 out、首 token、累出；320px 只剩第几轮与输入；240px 只剩第几轮；各档都没有悬空的分隔符。深色、浅色、液态玻璃三种底色下均可读 |
| `pnpm typecheck`                                                     | 通过，0 个错误                                                                                                                                                                                                                                                                          |
| `pnpm lint`                                                          | 0 个错误。537 条告警为仓库原有；新增文件与改动行 0 条                                                                                                                                                                                                                                   |
| React Hooks 专项扫描 `packages/ui/src/custom`                        | 0 条                                                                                                                                                                                                                                                                                    |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed` | 通过，0 违规                                                                                                                                                                                                                                                                            |
| `pnpm test:architecture`                                             | 60 通过，1 跳过                                                                                                                                                                                                                                                                         |
| 格式                                                                 | 新增文件 `oxfmt --check` 通过；`SessionPane.tsx` 在换行符归一为 LF 后格式化无差异                                                                                                                                                                                                       |

验证的是纯逻辑、渲染结果和样式，没有验证真实会话里的事件时序：`onDynamicModelRequestMetrics` 在渲染层的实际到达、冷恢复会话的累计值从 0 起、`turnHeader` 与请求指标的先后顺序，都只来自源码阅读。

未执行：M4–M6 需要完整打包并安装后实测。
