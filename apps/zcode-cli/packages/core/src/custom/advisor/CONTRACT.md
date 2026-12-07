# cli-advisor

顾问（Advisor）：主模型之外用一个**只读**的 catalog 模型（可跨厂），在四个时点对完整历史做审阅并返回判定/建议。规格见 `docs/custom/advisor.md`。

不变量：

- **绝不拦住主任务**：超时、报错、模型不可用、超窗、配置损坏一律 fail-open（返回空输出放行、记 warn、发 `unavailable` 事件），绝不回退用主模型自审。
- **默认关闭**：配置缺失或损坏降级为默认关闭；关闭时不注册任何钩子、不创建 hook runner、不发事件、不产生 advisor 用量行。
- **顾问模型 ≠ 主模型**：相同则静默跳过（`skipReason: "same-model"`）。
- **七道闸按顺序过**：谓词 → 签名去重 → 批内一次 → 增量阈值 → 冷却 → 每轮预算 → 投影哈希。任一不过即跳过，只记原因不发事件。
- **次数由 Advisor runtime 按 `turnId` 和三桶维护**，没有会话上限。请求一旦开始尝试即计次，含失败及同一次咨询内至多一次的格式纠正；换轮清零，同轮续跑不清零。
- **只有工具级高危场景的 reject 才硬拦**（`permissionDecision: "deny"`）；其余场景一律只附建议（`additionalContext`），由主模型自行权衡。
- **Stop 驳回必须 `decision: "block"` 且 reason 非空**；`input.stopHookActive === true` 时跳过，避免续跑循环。
- **禁用 `rebuildContextPrefix`**：它会写回 contextBuilder / latestContextBuildResult / messageHistory，污染主会话前缀、打断主模型缓存。
- **跳过媒体预算阶段**：`projectMessagesForModelMediaPolicy` 会按字节丢早期媒体；超窗/超媒体一律 fail-open。

状态所有者：

```text
唯一所有者
  advisor 模块（每 runtime 一份）：步计数镜像、连败计数、上次咨询位点、
                                投影哈希、in-flight 租约、预算计数、配置快照
  AgentRuntime.messageHistory  ：历史真相（顾问只读借用，不持有副本）
  runtime 模型工厂 / 用量库     ：模型解析与用量真相
```

派生（可重建，不是第二真相源）：

- 顾问请求只有顾问自身的 system，不继承主模型身份与工具指引；保留用户、可见助手、工具结果和作为材料的提醒。顾问返回的工具调用不执行、不当成判定；原时限和预算内最多纠正一次，仍请求工具则返回 `unexpected-tool-calls`。
- 顾问上下文按条定长压缩（用户 6000 / 助手 4000 / 工具结果 800 / 工具入参 400 / 提醒 600 字符，重复提醒只留第一次）：逐条纯函数保证前缀只追加，1+n 次咨询复用同一缓存前缀；触发闸门仍按未压缩投影的 `hash` 与 `tokens` 计算。
- UI 六态状态行 = 顾问持久化事件的归约结果

建议回注路径（三条，各有边界）：

- 步级：`turn-loop.ts` 接缝处 `persistAnnouncements`（先落库为隐藏提醒，再提交进历史与本次请求；只追加，轮内与跨轮字节一致。2026-12-07 起，原因见 spec §7）。
- 工具级 / Stop 级 / 连败级：钩子 `hookSpecificOutput.additionalContext` → 官方链路落成 model-only 的 `tool_hook_context` 附件。
- 不用 `steerTurn(delivery:"guide")`：它会把顾问建议显示成用户说的话，归属错误。

与官方代码的交集（两条接缝）：

| 文件 | 接缝 | 用途 |
| --- | --- | --- |
| `core/src/runtime/helpers/runtime-tools.ts` | import 两行；`createRuntimeHookRunner` 内一行 | 注册顾问内部钩子（PreToolUse / Stop / PostToolUseFailure）。注意官方 :131-133 无 mailbox port 时提前返回，顾问启用时自己保证 runner 存在。 |
| `core/src/runtime/methods/turn-loop.ts` | import 一行；:208 与 :209 之间一行 | 步级咨询（周期快判），建议以附件形态进本次请求。 |
