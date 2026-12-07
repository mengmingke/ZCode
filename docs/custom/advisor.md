# 顾问（Advisor）功能规格

状态：已实现；首轮门禁与 C1–C12 已跑（2026-12-04），2026-12-05 代码审查发现 7 条缺陷并已全部修复（见 §12.6），验证记录见 §12。本文是 `docs/custom/` 下的自定义功能 spec，按 CUSTOM.md §9 先于代码。
模块 id：`cli-advisor`（core 侧）+ `advisor-settings-protocol` / `desktop-advisor-settings` / `advisor-card`（协议与 UI 侧）。

## 1. 背景与目标

主模型负责全部执行与工具调用，顾问模型在关键节点对完整历史做**只读审阅**，返回判定与建议。目标是在不切换主模型、不破坏主模型前缀缓存的前提下，用少量强模型咨询换取复杂任务的正确率。

竞品参照与成本推算见会话记忆 `ade-advisor-mode-research-sources`。落位选 core 自定义托管模块（不是插件/钩子先行），因为需要完整历史、模型解析、用量记账与持久化事件呈现，插件层拿不到这些。

## 2. 范围与非目标

**v1 范围**

- 顾问模型从活 catalog 选，可跨厂（2026-12-05 放开 v1 的 GLM 系限制），且必须 ≠ 主模型（相同则 consult 时静默跳过）。
- 配置只放自定义设置页签（全局），不做会话级覆盖。
- 两档响应：快判 / 深审。
- 触发九节点：步级周期与阶段结论、工具级高危拦截、回复前把关、连败介入、方案批准把关、子代理派发把关、完成声明把关、无进展介入（2026-12-05，另加主动请教工具）。
- 用量单列，不进任务 totalTokens。
- 主会话界面有可见、可展开的顾问状态行；事件持久化，桌面连续链路与手机可重放链路终态一致。

**非目标（v1 不做）**

- 模型自主调用的零参数 advisor 工具（不注入主模型 `<advisor>` 指引块）。
- expert/static workflow 的下划线事件（`phase_completed` / `critic_passed` 等）订阅。
- todo 全完成派生信号。
- 顾问历史超窗时的头尾裁剪（v1 直接 fail-open 跳过）。

## 3. 产品规则

### 3.1 触发与计次

| 层         | 时点                                                    | 挂点                                                                | 效力                                                                                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 步级       | 每次正常新请求前（周期 + 上一步有实质文本结论）         | `turn-loop.ts` :208 与 :209 之间                                    | 建议进入本次请求上下文并落历史（2026-12-07 起，见 §7）                                                                                                                                                                                                                                                   |
| 工具级     | 高危工具执行前                                          | PreToolUse 内部钩子（`call-runner.ts:375`）                         | 高危可 deny 硬拦，其余只附建议                                                                                                                                                                                                                                                                           |
| 方案批准   | ExitPlanMode 调用前（批准框弹出之前）                   | PreToolUse 内部钩子（`call-runner.ts:375`，先于 `:450` 权限批准流） | reject→deny 硬拦且携带 `permissionDecisionReasonSource: "plan_approval_feedback"`：批准框不出，驳回意见经 followUpUserInput→steer 成为真实 user message，模型**同轮修订重提**（2026-12-05 用户裁决）；重提=新签名去重按新方案重审，本轮承诺型预算耗尽后 fail-open 弹批准框；approve/advise→放行+建议回注 |
| 子代理派发 | Agent 工具调用前                                        | PreToolUse 内部钩子（toolName=Agent）                               | 深审派发范围/模型/任务匹配度；reject→deny 派发（模型自己干或改派），approve/advise→放行+建议回注                                                                                                                                                                                                         |
| 完成声明   | TodoWrite 输入全 completed 前                           | PreToolUse 内部钩子（toolName=TodoWrite 且 todos 非空全 completed） | 深审完成声明对照用户真实需求；reject→deny 该次更新（完成声明不落账，模型继续干）；approve/advise→放行+建议回注                                                                                                                                                                                           |
| 无进展     | 跨签名连续失败达阈值（同签名连败层的互补层）            | PostToolUseFailure 内部钩子                                         | 快判方向是否可行；只附建议（工具已失败，无从拦截）                                                                                                                                                                                                                                                       |
| 回复前     | 模型不再调工具、准备结束本轮                            | Stop 内部钩子（`turn-stop.ts:214`）                                 | reject 与 advise 都 block + 非空 reason 续跑（advise 不 block 就永远到不了主模型）                                                                                                                                                                                                                       |
| 连败       | 同一签名**连续**失败达阈值（同签名成功即清零）          | PostToolUseFailure + PostToolUse 内部钩子                           | 附建议                                                                                                                                                                                                                                                                                                   |
| 主动       | 主模型对方案/审核点没把握时自报（关键路径由主模型识别） | `ConsultAdvisor` 工具（§3.7）                                       | 判定+建议作为工具结果返回主模型                                                                                                                                                                                                                                                                          |

- 周期间隔按 **model step**（`state.modelStepCount`）计算，不按工具调用数；每轮预算单独按顾问请求计数。
- 阶段结论的判定：权威历史里最后一条 assistant 消息的可见文本，去空白后 ≥ `ADVISOR_CONCLUSION_MIN_CHARS`（200 字符）即算；思维链不算，附件条跳过，工具调用不影响判定。周期优先于阶段结论；第 0 步没有「上一步」，两个条件都不成立。
- 步级门控用 `turn-loop.ts:133` 的 `collectionReason`：Stop 续跑、流恢复、模型降级、排队重试、上下文超限恢复等重发同一份输入的路径**不触发**，避免重复咨询与重复附件。
- 工具级谓词读载荷里的实时 `riskLevel` / `sideEffectScope`（`hook-flow.ts:33-35`），不硬编码工具名单。`riskLevel ≥ high` 或 `scope ∈ {git, system}` 才进入咨询候选；Edit/Write 只是 medium/workspace，不默认触发。**承诺型节点不看 risk/scope 谓词**：方案批准（`EXIT_PLAN_MODE_TOOL_NAME`）、子代理派发（toolName=Agent）、完成声明（toolName=TodoWrite 且 todos 非空全 completed）命中即触发，共用 PreToolUse 回调按 toolName 分流（三者→deep 档，高危→fast 档）。**无进展层**：跨签名连续失败计数 `stuckCount`，任一工具成功即清零；达阈值（4）触发快判方向审阅，咨询尝试（非 skipped 终态）后清零，签名命名空间 `stuck:<signature>`。
- 流式工具在流中就已执行（`streaming-tool-coordinator.ts:138-142`），所以工具级拦截只能靠 PreToolUse 钩子，步级接缝拦不住本步工具。

### 3.2 防高频治理（全部规则前置，零 token）

按顺序过，任一不过即跳过：记数 + 记 info 日志（`advisor.consult.skipped`），**不发顾问事件**（2026-12-05 用户裁决：skipped 事件曾全量进弹框刷屏，跳过只留日志定位）。**例外（2026-12-06 用户裁决）**：主模型主动请教（`trigger=active`）被跳过时发一条 `state:"skipped"` 事件留可见记录（面板显示「已跳过」+ 原因）；自动把关的跳过仍只记日志。主动请教**不豁免**任何闸门。

1. 谓词命中（见上）。
2. 签名去重：`toolName + stableJson(input)`，口径照 `model-anomaly.ts:111-115`；同一签名**已判过**（拿到可解析判定）不再问——失败的咨询没有判过，不登记签名，同一签名可以重试。方案批准层的签名含 plan 全文：改一版计划=新签名可重审；同一份方案原样重提=跳过咨询但批准框照常弹（fail-open）。无进展层用独立命名空间 `stuck:<signature>`（咨询尝试后清零计数）。
3. 批内一次：并行批用批级租约，一批只咨询一次。
4. 增量阈值：距上次咨询新增不足 **2000 token** 跳过（`estimateRuntimeEntryTokens`）。**仅快判**——深审豁免（2026-12-05 dev 实测：最终回复不足 2000 token 曾把 deep/stop 挡在 min-new-tokens，回复前把关仍不运行）。
5. 冷却：距上次咨询不足 **3 个 model step** 跳过。**仅快判**——深审豁免（同上；深审防重复靠独立预算 + `stopHookActive`/签名去重）。
6. **预算只按轮计，无会话总上限**：长会话进入新一轮后仍可继续咨询。**三桶互不挤占**：快判（步级、工具级、无进展）默认每轮 **20** 次；深审（回复前、连败、主动请教）默认每轮 **10** 次；承诺型把关（方案批准、子代理派发、完成声明）默认每轮 **10** 次。首问和单次格式纠正各占本桶一次请求名额；已尝试发出的请求即使失败也不回滚，模型尚未创建等请求前失败不占名额。达上限只跳过本桶本轮后续请求；`turnId` 切换时重置三桶计数，同轮续跑不重置。
7. 投影内容哈希与上次相同跳过。

### 3.3 两档响应

| 档   | 用于                                                   | 推理档                   | 输出上限    | 输出形态            |
| ---- | ------------------------------------------------------ | ------------------------ | ----------- | ------------------- |
| 快判 | 步级周期、工具级、无进展                               | low（或 catalog 最低档） | 2048 token  | 判定 + 一句理由     |
| 深审 | 回复前、连败、主动请教、方案批准、子代理派发、完成声明 | max（或 catalog 最高档） | 16384 token | 三段式建议，≤300 词 |

- 顾问系统提示词**只有一份且会话内字节不变**；档位与输出形态指令放在**每次咨询的尾部 prompt**。
- 输出上限是"帽子"非预留：扩帽不增基础成本（按实际生成计费），只防截断；实际仍被 `resolveAdvisorMaxOutputTokens` 按模型 max 与剩余窗口封顶。快判 150→400（判定 JSON 写不完）→1024（实机 7 条 out 顶到 400 被 `length` 截断）→**2048**（用户定）；深审 2048→4096→**16384**（用户定，给长思考+三段式建议留足余量）。解析器另兼容截断回复：完整 JSON 解析失败时按 `"verdict":"…"` 键值 salvage，理由等字段只取完整引号串（§5.2 之外的呈现侧契约，见 prompt.ts）。
- 判定三态：`approve` / `reject` / `advise`。快判和深审的尾部提示均要求仅返回一个 JSON 对象、`verdict` 为首键且值只能选一个；不从自然语言猜测判定，不向未声明支持的跨厂接口强行下发原生 JSON Schema。
- 配置推理档不在模型目录 values 时：快判回退 catalog 最低档、深审回退最高档，并记 warn（2026-12-05：`fastTier.reasoningLevel=medium` 在 GLM-5.4 目录不存在，回退 low）。设置页下拉已对齐活 catalog（`resolveModelThoughtOption`，GLM-5.4 真实档 `[low,high,max]`），不再硬编码三档。
- 驳回分级：只有工具级高危场景的 `reject` 才映射为 `permissionDecision: "deny"`；Stop 层的 `reject` 与 `advise` 都用 `decision: "block"` + 非空 reason 续跑；步级与连败层只附建议，由主模型自行权衡。
- Stop 层的 `reject` 与 `advise` 都必须 `decision: "block"` **且 reason 非空**，否则不续跑（充要条件见 `hooks.ts:232-241`）；续跑上限 3 次，重入时 `stopHookActive=true` 用于去重。reject 的 reason 写成修正指令（缺什么、改什么、改完继续），advise 的 reason 就是三段式建议本身。

### 3.4 失败与降级

- 顾问超时、报错、模型不可用、超窗、超媒体预算：一律 **fail-open**，返回空输出放行，记 warn，绝不拦住主任务，**绝不回退用主模型自审**。
- **fail-open 的边界覆盖整条顾问链路**：模型解析、投影构造、七道闸、事件落库（`appendEvent` 会 rethrow）、用量记账、步级接缝自身的钩子注册与附件追加，任何一环抛错都只降级为 `unavailable` / `skipped` 并记 warn，绝不让异常冒到 `runRegularTurnLoop` 打断用户轮次。终态事件本身落库失败时只记 warn，不再重试。用量库**写入**失败由 `recordModelUsageFact` 自己吞掉并记 warn，判定照常产出（不因记账丢一份已到手的判定）；只有记账函数**自身**抛错才降级为 `unavailable`。
- **主模型身份未知即跳过**（`main-model-unknown`）：钩子输入里没有模型字段，钩子层读步级接缝同步的 `currentMainModel` 镜像，镜像缺失时回退会话选择；两者都拿不到就跳过，绝不因为「没法比较」而放行同模型自审。
- **格式纠正**：2026-12-05 实机的 GLM-5.4 快判正常结束（`finishReason=stop`），但返回非空正文、没有可解析的 `verdict`。收到此类输出时，若本轮对应桶还有名额且原信号未中断，Advisor 用同一模型、历史投影和档位加一条格式提醒再问一次；不转发未通过解析的正文，不延长原时限。已解析（含可恢复的截断回复）、空回复、被截断且无判定、请求失败/超时/中断均不发起格式纠正。二次仍无判定则保持 `unparseable-response`，不回注、不硬拦。无工具请求若返回工具调用（含仅 `finishReason=tool-calls`），即使正文有判定也不采信、不执行；与上述纠正共用一次额度和原时限。最后一次仍请求工具则记 `unexpected-tool-calls`。
- 失败的咨询**不登记去重签名**（它没有判过，同一签名可以在后续触发时重试），但已尝试发出的请求仍计入当轮预算。一次咨询无论是否纠正，只发一个 `consulting` 和一个终态、共用租约和 `consultId`。
- 连败计数按签名在**同签名成功后清零**（PostToolUse 钩子），保证「连续失败」与提示词里的 `in a row` 一致。
- 档位时限与运行时关闭、触发方取消信号合并；首次请求和格式纠正共享同一个截止时间。默认快判 60s、深审 120s。
- **顾问真实时限只由上面的档位超时负责**；钩子注册另带顶层 `timeoutMs` 挂死看门狗（1_800_000ms）。修复依据：钩子运行器只认注册对象**顶层** `timeoutMs`（`core/src/hooks/runner.ts:422`，缺省 60s），`descriptor.timeoutMs` 是展示元数据不参与计时，缺顶层值会让深审在 60s 被运行器截断（§12.10）。
- 用户中断 / 轮次切换 / 历史被 compact：丢弃本次建议（租约失效）。
- 配置缺失或损坏：降级为**默认关闭**。

### 3.5 用量口径

- 顾问事实 `querySource = "advisor"`，经 `recordModelUsageFact` 落库（input/output/reasoning/cacheRead/cacheCreation 全记）。格式纠正的两次请求共用 `consultId`，按 `attemptIndex` 分行记账；单条咨询事件合计已取得的模型用量。请求记为 `completed` 只表示传输成功，不代表已产出有效判定。
- **任务级**：`queryTaskUsage` 排除 advisor 行，totalTokens 保持原口径。
- **应用级**：`queryAppUsage` 计入 advisor（那是真实花费）。
- **不得把 advisor 加进任何 main_turn 白名单**：v4 cumulative、遥测、engine metrics、状态栏动态 metrics 都靠白名单天然排除顾问。
- 单列展示走新查询 + 协议 schema 扩展，不改官方测试断言。

### 3.6 配置

- 全局配置文件 `~/.zcode/cli/advisor.json`，优先使用 `ZCODE_STORAGE_DIR`。未配置时设置页用内置预设填表，但需主动开启；已有 `enabled` 保持原值，不随预设变更。
- **每次咨询时读**，即时生效；不接 watch、不依赖 runtime 重建。内置预设：智谱个人 Coding Plan 的 `GLM-5.4`（基准推理档 `high`）；每 10 个模型步一次周期检查，快判冷却 3 步，最小新增 2000 token；快判 `low` / 2048 token / 60s，深审 `max` / 16384 token / 120s；三桶每轮分别 20 / 10 / 10 次。默认模型仍需在当前活目录可用，不自动切换供应商或用主模型自审。
- 字段：`enabled`、`model`（完整三元组）、`intervalSteps`、`perTurnBudget`、`cooldownSteps`、`minNewTokens`、`fastTier`/`deepTier` 的推理档与输出上限、`deepTier.perTurnBudget`、`commitmentTier.perTurnBudget`、`timeoutMs`。设置页只显示三个每轮上限，不显示会话上限。
- **升级兼容**：桌面与 CLI 通过共享契约读旧文件，只忽略顶层、`deepTier` 和 `commitmentTier` 中退役的 `perSessionBudget`。保留旧开关、自定义每轮次数和其他设置；深审或承诺型每轮次数缺省用 10。读不写盘；用户下一次保存时只写新字段。保存其他设置不能覆盖未提交的每轮预算；其余未知键及非法值仍拒绝。
- CLI 侧开关走运行时配置/文件，**不用 `ZCODE_CUSTOM_BUILD`**（它在 CLI 恒 false）。

### 3.7 主模型主动请教（active，MiniMax 路线，2026-12-05 用户裁决）

被动四层（步级/工具级/回复前/连败）靠外部启发式猜"关键路径"，抓不准"主模型对某方案没把握"。真正知道不确定点的是主模型自己，故补**主动请教**：

- 工具 `ConsultAdvisor`：主模型在对方案/审核点没把握时主动调用，input `{ question }`（写明具体不确定点）。内部走 `runAdvisorConsult(tier=deep, trigger=active)`，判定+建议+思考作为**工具结果**返回主模型（主模型可见，区别于被动回注的 model-only 附件）。
- **主模型指引两通道**（2026-12-06 升格，用户裁决；此前仅工具 description，装机以来主模型 0 次自发调用——工具描述是被动信息，模型不"想起"就不读，MiniMax 路线的 system 块才是激活通道）：
  - **system 指引段（激活通道）**：顾问启用时在主模型 system 的 **stable body 末尾**注入 `# Advisor consultation` 段（`custom/advisor/system-guidance.ts` → `builder.addSection`，source=`advisor_guidance`，cacheHint=`stable`）。门 = `readAdvisorSettingsSync()?.enabled` 且**按 runtime 快照一次**（WeakMap）：stable 段在主链路缓存断点内，会话中途开关顾问不得改写本会话 system 字节，开关自**下一个 runtime（新会话）**生效——与 ConsultAdvisor 工具注册门（创建期同步读）口径一致。注入面与工具注册面**不重合处**：subagentContext 子代理的工具注册不按 taskType 过滤（已注册，实际曝光未逐核）但**无指引段**——createContextBuilderFromSnapshot 的 subagent 分支提前返回 SubagentContextBuilder，其 build() 重写后不走 customSections，指引结构性注入不进去（有工具无指引属既有缺口，本批不改工具注册面）；workflow actor 与主 runtime 同走主分支、**同样注入**。
  - 工具 description（详细通道）：完整何时调/怎么用建议/冲突不静默转向的说明，保持现状。
  - 指引口径（2026-12-06 用户裁决，取代「真的不确定」这种主观判断）：**满足其一就在推荐或实施前调用一次**——①已核对可得证据后仍有两个会导致不同实现的技术选择，且选错会造成数据丢失、重复副作用或明显返工；②即将执行难以回滚或对外生效的动作（删除、迁移、发布、推送、改权限）且没有可复现的验证；③开始规划长任务、发现执行质量有下降风险（步骤多、面广、验证弱）时提前问，此时改计划代价最小。**不调用**：能本地查明的事实先查；缺用户偏好或产品决策问用户；常规步骤与已验证过的不重复问；同一决策除非有新证据否则不再问。`question` 写清要决定什么、哪两条证据冲突、选错的后果；建议是输入不是权威，冲突写明再问或说明理由，**不许静默转向**。
  - **仅顾问开启时生效**：指引段与 `ConsultAdvisor` 工具注册都读 `readAdvisorSettingsSync()?.enabled`（指引按 runtime 快照，中途开关下一 runtime 生效；工具注册在 runtime 创建期读）。关闭或缺文件时两者都不存在，主会话不留痕迹。
  - **被跳过要留记录**：主动请教被任何闸门或工具入口拦下（`advisor-disabled` / `empty-question` / `same-model` / `main-model-unknown` / `in-flight` / `turn-budget` / `projection-unchanged`）时发 `state:"skipped"` 事件，面板显示「已跳过」+ 原因；**不豁免闸门**（2026-12-06 用户裁决）。
  - **等待上限（2026-12-06 用户裁决「更久一些」）**：工具超时不再固定 120s，改为**每次调用按当前配置的深审超时 + 15s**（`resolveTimeoutBudgetMs`；配置每次咨询现读，改设置立即生效）。工具超时不早于顾问自身时限，超时以顾问事件（`timeout`）呈现而不是执行器硬杀；模型请求在准入闸门前排队的时间不计入。
- 预算：计入**深审的每轮预算**（默认 10 次），防同轮反复咨询；超限或被其他闸门挡下时返回 skipped 说明而非报错。
- 被动四层保留作兜底；active 与被动共用 in-flight 租约、投影与用量单列。
- 触发枚举增 `active`（contracts / shared schema / reducer / UI triggerLabels 同步）。

## 4. 状态所有者

```text
唯一所有者
  advisor 模块（每 runtime 一份）：步计数镜像、连败计数、上次咨询位点、
                                投影哈希、in-flight 租约、当轮三桶计数
  AgentRuntime.messageHistory  ：历史真相（顾问只读借用，不持有副本）
  runtime 模型工厂 / 用量库     ：模型解析与用量真相

派生（可重建，不是第二真相源）
  顾问请求 entries = 固定 system + 剥思维链的主历史投影 + 尾部咨询 prompt
  UI 六态状态行    = 顾问持久化事件的归约结果（UI 不自行推导状态）
```

- **序号权威源是事件日志**（`SessionEvent.sequenceNumber`，会话级单调、跨 runtime 稳定）：状态键的 `sequence` / `lastSequence` 都取它。顾问**不再自造 per-runtime 序号**——那是第二份时钟，runtime 重启后会从 1 重新开始，被水位闸误判成重放，状态行就此冻结。

**建议回注路径**（三条，各有边界）

- 步级：在接缝处走 `persistAnnouncements`（先落库为隐藏提醒，再提交进历史与本次请求），与工具级 Hook 上下文同一条通道；轮内与跨轮字节一致（2026-12-07 修订，原因见 §7）。
- 工具级 / Stop 级：钩子 `hookSpecificOutput.additionalContext` → `tool_hook_context` 附件（model-only，用户不可见）。
- **不用 `steerTurn(delivery:"guide")`**：它被消费后持久为 user role 消息，会把顾问建议显示成用户说的话，归属错误；且依赖 active + steerable turn。
- 用户可见性一律由顾问自己的持久化事件承担，不依赖上述附件。

## 5. 接口

### 5.1 顾问请求构造

1. 模型：`createRuntimeModel(runtime, { selection, requestDependencies })`（`runtime-model.ts:24-54`）。selection 必须是完整三元组且 `reasoningLevel ∈ optionSpecs.reasoningLevel.values`，Factory 不静默补档。**zhipu-account 的 off-peak/highspeed 必须透传 `requestDependencies.requestAuth.source`**（`provider-registry-model-runtime.ts:83-93`），否则 runner 抛 `ModelRequestAuthMissing`。每次 attempt 前刷新鉴权头，照 verifier :330-334。
2. system：仿 `buildTitleMessages`（`title-generation-sidecar.ts:267-281`）自建裸 `ModelInputMessage`，**不用 ContextBuilder、不读 envInfo、不触发 `ensureContextInitialized`、不写回 config**。
3. entries：`[顾问唯一 system] + [不含主模型 system、剥思维链、按条定长压缩的主历史] + [尾部咨询 prompt]`；中途提醒仅作审阅材料，不提升为顾问的 system。经 `prepareRuntimeProviderRequest(..., tools: [], applyCacheControl: true, skipCacheWrite: true)`。
   - **按条定长压缩（2026-12-06 用户裁决：上下文尽量简练，且保证 1+n 次咨询高命中）**：逐条独立截断，同一条历史永远得到同一结果——用户消息 6000 字符、assistant 可见文本 4000、工具结果 800、工具入参 400、提醒 600；超长工具入参换成 `{ truncatedInput }` 预览；同来源同内容的提醒只留第一次。**不做全局窗口或滚动摘要**：它们会随咨询次数改写前缀，缓存全断。
   - **闸门仍按未压缩投影算**：`hash` 与 `tokens`（增量阈值、投影未变）取未压缩投影，触发频率不随压缩变化；`sentTokens`（压缩后）只用于按剩余窗口封顶顾问输出。
4. `tools: []` 使 tool search mode 恒 off（`exposure.ts:72-124`），tool-search 公告被整条跳过（`history.ts:149,172`），MCP 状态不影响 entries。
5. `maxOutputTokens` 为正整数且 ≤ `optionSpecs.maxOutputTokens.max`；按剩余窗口封顶用 `resolveModelStepMaxOutputTokens`。
6. 顾问思考取 `result.reasoning`（可能 undefined），**不依赖 ModelComplete 事件**（它只记 text）。

### 5.2 剥思维链过滤器契约

- 作用于 `entry.message.content` 块数组；reasoning 块形态 `{type:"reasoning", text, providerOptions?, blockIndex?}`，签名/密文在 `providerOptions.anthropic.signature` / `redactedData`。
- **剥成空数组的 assistant 不会被自动删除**（`provider-request-messages.ts:215-227` 对字符串 content 与空数组豁免）。要删必须显式删条，且**删除先于投影**，否则 MCS 落点会变。
- attachment 条（`tool_hook_context`、system_reminder 等）原样保留，过滤器对其返回 false。
- 过滤器必须是纯函数、确定性：同输入同输出字节。

### 5.3 顾问事件与状态行

- 新增 `SessionEventType.AdvisorConsult` + payload + union（`contracts/src/events/session.events.ts`）。
- payload：`consultId`、`sessionId`、`trigger`（step/periodic/tool/stop/failure/active/plan）、`tier`（fast/deep）、`state`、`verdict`、`adviceText`、`reasoningText`、`model`、`durationMs`、`usage`（input/cacheRead/cacheWrite/output/reasoning）、`skipReason`。**payload 不带序号**——序号属于事件信封。
- 六态：`consulting` / `approved` / `rejected` / `advised` / `skipped` / `unavailable`。
- 经 `rootTraceContext` **出回合追加**（无 turnId），冷恢复归类 MEMORY_ONLY。
- 归约入参 `AdvisorConsultEnvelope.sequence` 由投影侧填 `event.sequenceNumber`；归约纯函数、幂等，重放不抬 revision，水位闸 `sequence <= lastSequence` 拒重放。
- 新状态键走现有 `state.updated` op：**不新增量 op、不需要能力位与旧端折叠**，旧端自动剥未知键。
- 状态键必进冷快照。
- **呈现形态（2026-12-05 修订）：底部常驻胶囊 + 点击弹层**，复用官方 `ComposerStatusRow` / `StatusCapsule`（`packages/ui/src/v4/ConversationStatusPanel.tsx`），与待办/文件变更/活动胶囊同一行、同一套展开互斥与宽度折叠。胶囊文案 = 模块标题 + 最新态 + 咨询计数；弹层内容 = 最近一次咨询详情 + 历史列表。**不再用内联可展开状态行**——旧形态展开后占据会话内容区上半边，遮挡主会话（用户实机反馈）。
- **记录与阅读顺序**：「最新咨询」单独成卡；下方「最近咨询」每条各有边框和间距，按最后更新的 `sequence` 从新到旧列出最多五条，不重复最新一次。最新详情直接可读；历史条目默认只显示摘要。两者的「顾问思考」均默认收起，只有存在正文时才显示展开按钮，展开一条不会影响其他记录。
- **浏览器验收**：准备至少三条咨询，核对最新卡和历史顺序；展开一条历史，建议可读但思考仍收起；用键盘展开、收起其思考，确认最新卡不受影响。新咨询取代最新卡时，思考仍默认收起。运行 `node --test custom/tests/browser/advisor-card.mjs` 重放交互（Windows 使用 Edge，其他系统使用 Playwright Chromium；也可用 `CHROMIUM_PATH` 指向已安装的 Chromium 系浏览器）。
- **咨询中动效**：`consulting` 时胶囊图标和展开弹层的最新态图标都持续旋转；开启系统「减少动态效果」时两处都静止，状态文案仍可见。进入终态后两处都停止旋转。浏览器验收：在咨询中打开弹层，验证两处图标都在转；切换 `prefers-reduced-motion` 或将咨询更新为终态，验证两处动效都停止。

### 5.4 用量查询

- 新查询与 `queryAppUsage` 同文件同形态（`adapters/.../repositories/usage.ts`），端口契约 `session-store.port.ts:1178-1184`、结果类型 :1165-1176、委托 `sqlite-session-store.ts:1002-1008`。
- `queryTaskUsage` 排除 advisor：改 SQL（:572-588）或累加循环（:610-638）；**不动增量基线白名单**（:698-707）。
- 协议结果 schema 是 `.strict()`（`shared/src/zcode-protocol/index.ts:2109-2122`），单列展示需扩 schema + handler + UI 读取点。
- **应用级顾问单列（2026-12-05）**：`queryAdvisorAppUsage` 放 adapters 自定义托管模块 `cli-advisor-app-usage`（不写进官方 `repositories/usage.ts`，零冲突）；协议 `usage/stats` 入参新增可选 `scope: "all" | "advisor"`（`zcodeUsageStatsParamsSchema`），handler 按 scope 分派，快照仍由官方 `buildAppUsageSnapshot` 组装，UI 复用官方热力图 / 趋势 / 饼图。
- 顾问不产生 `turn_usage` / `tool_usage` 行：单列查询把 `turnTotals`、`toolTotals` 置零、`tools` 置空，顾问用量面板不展示会话数、轮次、工具调用与最长会话。
- 官方应用级口径不变：`queryAppUsage` 仍计入 advisor 行，顾问只做单列展示。

## 6. 事件顺序

```text
步级（周期 / 阶段结论）
  turn-loop 迭代顶 → microcompact → autoCompact → 请求前公告
    → [接缝] collectionReason 为真？
        否 → 跳过（恢复/重试路径）
        是 → 过七道闸 → 取租约(turnId, modelStepCount)
             → 冻结模型快照 → 剥思维链投影 → 只读请求 → 分次记 usage(advisor)
             → 正常完成但正文无判定？同一租约/时限/历史，本桶本轮有剩余才纠正一次
             → 最终判定或失败 → 发 AdvisorConsult 终态
             → 有建议时 persistAnnouncements(建议)：落库 → 进历史 → 进本次请求
    → requestEntries 快照 → prepareRuntimeProviderRequest → 主模型请求

工具级（高危）
  PreToolUse 钩子 → 谓词 + 去重 + 预算 → 快判请求
    → approve/advise：additionalContext
    → reject（仅高危）：permissionDecision deny + 理由 → 工具被拦，模型重新决策

回复前
  Stop 钩子 → 深审请求
    → 无阻塞：空输出，正常结束
    → 有阻塞：block + 非空 reason → 同轮续跑（≤3 次，stopHookActive 去重）

失效
  abort / 轮次切换 / compact → 丢弃建议，发 skipped 或 unavailable 事件
  autoCompact 发生（turn-loop.ts:195）→ 顾问前缀缓存冷一次，预期全价读取
```

## 7. 缓存与成本硬约束

- **禁止调用 `rebuildContextPrefix`**：它写回 contextBuilder、latestContextBuildResult 与 `messageHistory.replaceMessages`（`context-refresh.ts:62/78/95/96`），用顾问模型调它会污染主会话前缀、打断主模型缓存。
- 前缀字节稳定三段：固定 system（自建）+ 确定性剥离投影（历史只追加）+ 尾部 prompt（`skipCacheWrite: true`，prompt 不进缓存）。
- **压缩不破坏 1+n 命中（2026-12-06）**：压缩是逐条纯函数（§5.1 第 3 条），前缀只追加；断点仍锚在稳定前缀最后一条，只有新增条目与提问落在断点之后。**命中按档分链**：快判（effort low / 2048）与深审（effort high / 16384）各用一套缓存，跨档不共享，每档在会话内首次咨询是冷启动。实测见 §12.16。
- **缓存断点锚到「最后一条工具全配对的稳定历史条目」，不是最后一条投影条目**（2026-12-05 快判恒 0% 根因修复）：快判在 PreToolUse 时刻当前批工具调用已入历史、结果未入，`dropUnresolvedToolCalls`（projection.ts）会剥掉/删掉该条，使**最后一条投影条目易变**——同一条历史 assistant 在快判被剥、深审（结果已到）保留。旧逻辑 `skipCacheWrite` 把唯一断点放「倒数第二条非 system」=最后投影条目（provider-request-messages.ts `finalizeLatestNonSystemMessageCacheControl`），缓存写下的前缀含易变字节，下次咨询前缀对不上 → 快判恒 0%（深审在 Stop 工具全配对、跨轮只追加，故命中 73–78%）。修法：`buildAdvisorProjection` 暴露 `cacheAnchorEntry`＝**首条含未配对工具调用之前的最后一条投影条目**（无未配对时＝最后条目）；请求侧把断点放它上面，待结果尾部 + prompt 不进缓存。深审（Stop/连败时刻）anchor＝最后条目，行为同旧；**方案批准层虽是 deep 档，但 PreToolUse 时刻 ExitPlanMode 调用未配对，anchor 同快判＝稳定前缀最后条目**（代码按配对状态 tier-agnostic 处理，无需改）。
- **system 指引段与主链路缓存**（§3.7）：`advisor_guidance` 段落进 stable body 末尾（缓存断点内），装上新段首次请求该段全价一次，此后会话内字节稳定；**中途开关顾问不改本会话 system 字节**（runtime 快照门），开关自下一 runtime 生效。
- **步级建议必须落历史（2026-12-07）**：曾用 `appendTurnRequestEntries` 只进轮内请求列表（`turnRequestState.entries`，`turn.ts:904` 轮首从历史借一次）。轮内后续请求都带着它、前缀稳定；下一轮首请求从历史重建、建议消失，前缀从它的位置起对不上——缓存只命中到注入点，之后整段全价。改走官方 `persistAnnouncements`（先落库再提交进历史与本次请求）后历史只追加；顾问只读历史，投影同样只在尾部增长，不拖累顾问侧缓存。落库失败时既不进请求也不进历史（接缝 try/catch 记 warn），live 与冷恢复不会各看到一份前缀。实测见 §12.18。
- **断点锚定是共享 helper 的附加可选参数**（`cacheControlAnchorEntry`，按 `originEntries` 引用匹配定位消息）：主模型不传 → 默认行为逐字节不变；**不得全局改共享断点逻辑**（会动主模型缓存）。
- 确定性前提：顾问模型与其 capabilities 会话内不变、`toolSearch.mode` 固定、`tools` 恒 `[]`、历史只追加。换顾问模型即换字节。
- 跳过媒体预算阶段（它会按总字节从新到旧保留、丢早期媒体，`media-budget.ts:93-135`）；超窗/超媒体 fail-open。
- 顾问 ≠ 主模型；若将来允许同模型，则不得剥思维链。

## 8. 接缝清单（实现时逐条登记到 CUSTOM.md §12）

**触发侧（2 条）+ 指引侧（2 条，2026-12-06 新增）**

1. `core/src/runtime/helpers/runtime-tools.ts:110-168`：注册顾问内部钩子（PreToolUse / Stop / PostToolUse / PostToolUseFailure 四个）与 ConsultAdvisor 工具注册门（:116-118，enabled 即注册）。**注意 :131-133 无 mailbox port 时提前返回，顾问启用时必须自己保证 runner 存在。**
2. `core/src/runtime/methods/turn-loop.ts` :208 与 :209 之间：步级咨询，整段包 `try/catch`（顾问绝不拦住主任务）。
3. `core/src/context/types.ts`：`ContextSource` union 追加 `"advisor_guidance"` 一项。
4. `core/src/runtime/methods/context.ts`：`createContextBuilderFromSnapshot` 主分支返回前调用 `applyAdvisorSystemGuidance(this, builder)`（import 一行 + 调用一行；subagent 分支提前返回不经过）。

**用量侧（2–3 条）** 3. `adapters/.../repositories/usage.ts`：新查询 + `queryTaskUsage` 排除 advisor。4. `contracts/src/interfaces/session-store.port.ts` + `sqlite-session-store.ts`：端口与委托。5. `shared/src/zcode-protocol/index.ts:2109-2122` + `server-operations.ts:3366-3402` + UI 读取点：单列展示（若 v1 只在状态行展示可省）。

**呈现侧（约 8 条官方文件接缝 + 新增文件）** 6. `contracts/src/events/session.events.ts`：枚举、payload、union。7. `core/src/runtime/methods/index.ts:249` 安装 + `agent-runtime.ts:843-845` 公开方法（record 方法本身新增文件，仿 `dynamic-workflow-run-progress.ts:26-48`；**core 内部直接 appendEvent，不需要 bootstrap sink 与 create-app 接线**）。8. `bootstrap/src/zcode-protocol-v4/product-projection.ts:2128-2129` + 新 handler（仿 :5617-5683，含水位闸）。9. `packages/shared/src/zcode-protocol-v4/`：新归约文件 + `snapshot.ts:584` + `delta.ts:63`。10. `transcript-hydration.ts:671-690`（MEMORY_ONLY 归类）+ `cold-event-merge.ts:828-831`。11. `packages/ui/src/v4/SessionPane.tsx`：`statusCapsules` 内挂顾问胶囊（组件与 join 文件新增）；复用官方 `StatusCapsule`，不新增胶囊行。12. 可选：`session-mapper.ts:366-373`（v3 剥离）、`v4-gateway.ts:1291-1300`（高频节流）、TUI 镜像。

**配置侧（照 pet-settings 链路）** 13. `shared/src/custom/advisor-settings/contract.ts`（新增）→ `shared/src/platform.ts:1132` 式可选 port → `desktop/src/preload/index.ts:289-299` → `desktop/src/renderer/src/desktopPlatform.ts:32` → `desktop/src/main/desktopMainIpcPlatform.ts:131-137` → `desktop/src/custom/advisor-settings/`（新增）→ `ui/src/custom/custom-settings/CustomSettingsSection.tsx:8-25` 加分块 + 模块内 messages。`desktop/tsconfig.main.json` 加 reference。

**新增事件种类时必须人工核对的 string 判别式 switch**（tsc 不报漏支）：`shared/.../workflow-runs-reducer.ts:177-597`、`product-projection.ts:1949-2138`、`session-mapper.ts:1507-1559`、`transcript-hydration.ts:664-692`、`cold-event-merge.ts:802-816`、`tui/app-events.ts:63`、`conversation-telemetry-facts.ts:413,896`。对照：delta.op 是封闭 union + never 穷尽，tsc 强制。

## 9. 验收场景

可执行入口：core 回归放 `core/tests/*.test.ts`，跑 `pnpm --filter @zcode/core test`；自定义检查放 `custom/tests/`（node:test + assert/strict + tsx）；运行时场景照 `bootstrap/tests/cli-session-control/runtime-fixture.ts:23-55`（mkdtemp + 真实 SqliteSessionStore + stub modelExecutor + `ZCODE_STORAGE_DIR` 隔离 + eventSink 收事件）。

| #   | 场景               | 断言                                                                                                                                                                                                                                            |
| --- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | 默认关闭           | 不注册钩子、不发事件、不产生 advisor 用量行；官方测试全绿                                                                                                                                                                                       |
| C2  | 周期触发           | 每 N 个 model step 咨询一次；恢复/重试路径不重复咨询、不重复附件                                                                                                                                                                                |
| C3  | 高危硬拦           | Bash（high/system）前 reject → 工具被拦、模型收到理由；Edit（medium）不硬拦                                                                                                                                                                     |
| C4  | 回复前驳回         | block + 非空 reason → 同轮续跑；空 reason 不续跑；续跑不超过 3 次                                                                                                                                                                               |
| C5  | 预算与去重         | 七道闸逐条生效；预算耗尽静默跳过并记 skipped                                                                                                                                                                                                    |
| C6  | fail-open          | 顾问超时/报错/超窗 → 主任务照常完成，记 unavailable/skipped，不回退主模型；事件落库失败、投影构造抛错、记账函数自身抛错、接缝自身抛错同样只降级不打断主任务；用量库写入失败只记 warn，判定照常保留                                              |
| C7  | 用量单列           | 咨询后 model_usage 有 advisor 行；`queryTaskUsage` totalTokens 与咨询前一致；应用级总量含 advisor                                                                                                                                               |
| C8  | 缓存验收           | 顾问第 2 次咨询起 `cache_read_input_tokens > 0` 且占比上升；主模型 `main_turn` 命中率开顾问前后不降                                                                                                                                             |
| C9  | 投影确定性         | 无新历史时两次投影哈希相同；autoCompact 后允许冷一次                                                                                                                                                                                            |
| C10 | 两链路一致         | desktop-continuous 与 web-remote-replayable 终态逐字节一致；冷恢复重放不抬 revision；**runtime 重启后状态行继续更新**（序号取事件日志序号，不随 runtime 重置）                                                                                  |
| C11 | 配置即时生效与降级 | 改文件下一次咨询即生效；文件缺失/损坏 → 默认关闭；**设置页开关能开启顾问，已开启时保存其它项不会把它关掉**                                                                                                                                      |
| C12 | 显式选模型         | 顾问模型解析成功且鉴权透传；解析失败 → unavailable，不影响主任务                                                                                                                                                                                |
| C13 | 主模型未知         | 钩子层拿不到主模型（镜像与会话选择都缺）→ skip(main-model-unknown)，绝不同模型自审                                                                                                                                                              |
| C14 | 连败口径           | 同签名成功后计数清零；提示词里的 "in a row" 与实际计数一致                                                                                                                                                                                      |
| C15 | 判定格式纠正       | 正常结束但返回纯文本时，在原时限与同桶当轮预算内只补问一次；两次请求分别计数、入账，只发布一条咨询终态。纠正后仍无判定、预算不足或中断时不触发硬拦；换轮不消耗下一轮名额。                                                                      |
| C16 | 长会话只按轮限频   | 在同一个 runtime 中多轮咨询，超过旧会话上限仍成功。任一桶当轮用尽只限制该桶，失败的请求也计入次数；下一轮重新按设定上限准入。                                                                                                                   |
| C17 | 设置页与旧文件     | 缺配置显示内置预设，缺配置或关闭时不发请求。桌面设置页仅显示每轮次数，保存只传每轮字段；旧文件可读且不改写，保存后只移除退役字段并保留现有预算与开关。                                                                                          |
| C18 | 主动请教指引段     | 顾问启用时主模型 system 末尾出现 `# Advisor consultation` 段（stable body、带 cacheControl），会话内字节不变（中途开关不改）；关闭或缺文件不注入；subagentContext 子代理不含该段。实机观察项：主模型开始自发调用 ConsultAdvisor（触发率另记）。 |
| C19 | 步级建议落历史     | 注入后历史与本次请求含同一条目并已落库；落库失败时既不进请求也不进历史；跨轮：带步级建议的轮次之后，下一轮首请求命中率回到无建议基线；顾问各次咨询命中率不低于改前（A/B 记录见 §12.18）                                                         |

C8 的 SQL：`select sum(cache_read_input_tokens), sum(input_tokens) from model_usage where session_id = ? and query_source = 'main_turn'`；顾问侧按 `query_source='advisor'` 查。rollout `model-io-*.jsonl` 可作交叉验证。

门禁：CUSTOM.md §9 全套，`ARCHITECTURE_BASE=origin/main` 不可省；另加 `pnpm --filter @zcode/core test`、`pnpm --filter @zcode/adapters test`。当前架构基线 0 违规。

## 10. 待实现期验证项（不阻塞 spec）

1. GLM 各 provider 在活 catalog 的 `apiType`，决定 drop/fold 能力是否对顾问模型启用。
2. legacy `task_token_usage_delta` 是否仍有独立 UI 消费者（v4 为权威链路）。
3. 显式指定辅助模型（`titleGeneration.modelSelection`）**现网无生产先例**，所有注入方只传 `{}`；C12 就是为它设的。
4. 快判/深审的推理档取值要对着活 catalog 的 `optionSpecs.reasoningLevel.values` 校准。

## 11. 风险

- 步级接缝落在 `turn-loop.ts` 这个高频文件，上游同步冲突概率高；接缝行压到最少并登记。
- 呈现侧约 8 条官方文件接缝，是本功能最大的同步成本；新状态键走 `state.updated` 已省掉增量 op、能力位与旧端折叠。
- 缓存类缺陷"功能全绿但账单悄悄涨"，靠 C8/C9 兜住。
- 同步阻塞：快判 30s、深审 90s 上限会拉长轮次；预算与冷却是主要缓解手段。

## 12. 实现与验证记录（2026-12-04）

代码在 `custom/main` 工作区，**未提交**。接缝逐文件登记在 CUSTOM.md §12（7 行）。

### 12.1 落地位置

| 侧        | 位置                                                                                                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| core 触发 | `apps/zcode-cli/packages/core/src/custom/advisor/`（settings / signature / projection / conclusion / state / gates / prompt / consult / hooks / step + 四件套） |
| 事件契约  | `contracts/src/events/session.events.ts`：枚举 `AdvisorConsult`（wire 值 `advisor_consult`）、类型、payload、union                                              |
| 用量      | `adapters/.../repositories/usage.ts`（`queryAdvisorUsage` + 任务级 SQL 排除）、`sqlite-session-store.ts`、`session-store.port.ts`                               |
| v4 状态键 | `packages/shared/src/zcode-protocol-v4/advisor-state.ts`、`advisor-reducer.ts`，接缝在 `snapshot.ts` / `delta.ts` / `index.ts`                                  |
| 投影      | `bootstrap/src/zcode-protocol-v4/product-projection.ts`、`transcript-hydration.ts`、`zcode-protocol/session-mapper.ts`                                          |
| UI        | `packages/ui/src/custom/advisor-card/`（状态行）、`custom-settings/AdvisorSettings.tsx`（设置分块）                                                             |
| 配置      | `packages/shared/src/custom/advisor-settings/`、`packages/desktop/src/custom/advisor-settings/`、`packages/desktop/tsconfig.advisor-settings.json`              |
| 架构      | `architecture-policy.yaml`：4 个模块块（advisor-settings-protocol、desktop-advisor-settings、advisor-card、cli-advisor）+ 1 条 `unmanaged-new-file` 豁免        |

### 12.2 门禁（CUSTOM.md §9）

| 命令                                                                                                  | 结果                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node scripts/check-workspace-freshness.mjs`                                                          | 通过：custom/main，相对 origin/main ahead 13 / behind 0                                                                                                                                                                                                    |
| `pnpm install`                                                                                        | 通过：lockfile 未变                                                                                                                                                                                                                                        |
| `pnpm typecheck`                                                                                      | 通过（exit 0）                                                                                                                                                                                                                                             |
| `pnpm lint`                                                                                           | 通过（exit 0）。根 oxlint 忽略 `apps/**`，所以 core 侧另跑 `pnpm --filter @zcode/core lint`（`oxlint src --no-ignore`，642 文件、8 个既有警告、无顾问文件）；shared / ui / desktop 侧 17 个顾问文件定向 oxlint 0 warnings / 0 errors                       |
| `pnpm docs:stale-phrases:check`                                                                       | 通过（2373 个文件无陈旧短语）                                                                                                                                                                                                                              |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed`                                  | 通过：0 违规（补上 `cli-advisor` 对 `tool-discovery` 的依赖后）                                                                                                                                                                                            |
| `pnpm test:engineering:affected --base origin/main`                                                   | 选中 182/182，按仓库规则跳过执行；改为直接跑覆盖所改闸门的官方测试，见下                                                                                                                                                                                   |
| `custom/tests/`                                                                                       | 101 通过 / 1 失败：`product-name.test.mjs` 既有失败（期望 `ZCode Preview` 实得 `ZCode`），与本功能无关                                                                                                                                                     |
| `node custom/tools/preview-custom-ui.mjs`                                                             | 通过（7 个预览页）                                                                                                                                                                                                                                         |
| `node custom/tools/pet-overlay-dev.mjs --exit-after 8000`                                             | 通过                                                                                                                                                                                                                                                       |
| `git grep -c [custom]`                                                                                | 已与 CUSTOM.md §12 逐文件核对                                                                                                                                                                                                                              |
| `pnpm --filter @zcode/core exec vitest run tests/advisor-*.test.ts`                                   | 4 文件 / 49 例通过（含阶段结论的 8 个纯函数用例与 3 个步级触发用例）                                                                                                                                                                                       |
| `pnpm --filter @zcode/adapters exec vitest run tests/advisor-usage.test.ts tests/usage-query.test.ts` | 2 文件 / 8 例通过                                                                                                                                                                                                                                          |
| 官方投影与冷恢复（bootstrap 6 个文件）                                                                | 364 例通过                                                                                                                                                                                                                                                 |
| 官方钩子与轮询（core 5 个文件）                                                                       | 222 通过 / 4 失败，全在 `runtime-tool-loop.test.ts`（Windows 路径分隔符与 rewind 断言）                                                                                                                                                                    |
| `pnpm --filter @zcode/core test`                                                                      | 33 个文件 / 76 例失败，全部是 Windows 环境问题（路径分隔符、CRLF 夹具、symlink EPERM、PDF/Poppler、adb/cmd、memory 夹具），没有顾问文件。子代理做过 A/B：把两条接缝临时关掉后全量失败集合完全相同（两次都是 34 文件 / 77 例）；我的这次少 1 例，未逐条定位 |
| `pnpm --filter @zcode/adapters test`                                                                  | 顾问相关 8 例通过；全量在 Windows 上有既有失败（symlink EPERM、缺 Git Bash、路径分隔符、5s 超时），子代理只逐条复核了 3 条                                                                                                                                 |

本机 `~/.zcode/cli/advisor.json` 不存在，顾问处于默认关闭，两条 core 接缝是零行为。

### 12.3 C1–C12

| #                      | 结论                          | 依据                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 默认关闭            | 通过                          | `advisor-settings.test.ts` + `advisor-consult.test.ts`：不创建 runner、不注册钩子、不发事件、不记用量；`custom/tests/advisor-settings.test.mjs`：配置缺失即默认关闭；关闭时步级接缝不加 await 边界                                                                                                                            |
| C2 周期与阶段结论      | 通过                          | 步级用例：命中 `intervalSteps` 才咨询、第 0 步不咨询、恢复路径（`collectionReason` 为假）不咨询、Stop 续跑不咨询；间隔外遇到阶段结论按 `trigger: step` 咨询；两者同一步命中时保持 `periodic`。判定口径见 §3.1 与 12.4 第 1 条                                                                                                 |
| C3 高危硬拦            | 通过                          | 高危 reject → `permissionDecision: deny` 加理由；非 reject 只附 `additionalContext`；medium/workspace 工具不进咨询                                                                                                                                                                                                            |
| C4 回复前驳回          | 通过                          | reject 加非空 reason → `decision: block`；空 reason 不续跑；`stopHookActive` 时跳过。续跑上限 3 次是官方常量，本次未改，也没有单独用例                                                                                                                                                                                        |
| C5 预算与去重          | 通过                          | 七道闸各有独立用例断言 `skipReason`（predicate、duplicate-signature、batch-lease、in-flight、min-new-tokens、cooldown、turn-budget、session-budget、projection-unchanged），跳过时发 `skipped` 事件                                                                                                                           |
| C6 fail-open           | 通过（2026-12-05 修复后）     | 模型工厂抛错、请求抛错、**事件落库抛错、投影构造抛错、记账函数自身抛错、接缝自身抛错** → `unavailable` 加 warn，主任务照常完成，绝不回退主模型；用量库写入失败只记 warn、判定照常保留。超时与超窗仍靠 `AbortSignal.timeout` 与 provider 报错 fail-open，无专门用例                                                            |
| C7 用量单列            | 通过                          | core 断言 `querySource === advisor`；adapters 断言任务级不含顾问、应用级含顾问、`queryAdvisorUsage` 单列                                                                                                                                                                                                                      |
| C8 缓存验收            | 未执行                        | 需要真实 GLM 调用与活 catalog，本环境无凭据                                                                                                                                                                                                                                                                                   |
| C9 投影确定性          | 投影部分通过                  | `advisor-projection.test.ts`：同输入同哈希、剥思维链、attachment 原样保留、tool-search 公告过滤、剥空的 assistant 显式删除。autoCompact 后冷一次是预期行为，未单独验证                                                                                                                                                        |
| C10 两链路一致         | 部分通过（2026-12-05 修复后） | `custom/tests/advisor-reducer.test.mjs`：水位按事件日志序号拒重放、runtime 重启后序号不重置、终态不被迟到的 consulting 覆盖、无变化不产 delta（revision 不抬）、超限截断、畸形不抛错、状态符合协议 schema；core 侧断言 payload 不再自带 per-runtime 序号。未做 desktop-continuous 与 web-remote-replayable 的端到端逐字节比对 |
| C11 配置即时生效与降级 | 通过（2026-12-05 修复后）     | 缺失/损坏 → 默认关闭或 `invalid`；钩子回调每次重读配置、步级每轮重读；**设置页开关纳入表单语义**，能开启顾问、已开启时保存其它项不会关掉它。会话中途开启时工具级要等新会话，见 12.4 第 2 条                                                                                                                                   |
| C12 显式选模型         | 部分通过                      | 档位不在 catalog 时快判取 `values[0]`、深审取 `values[last]`；模型工厂抛错 → `unavailable`；顾问模型等于主模型 → 跳过。真实解析与鉴权透传未在活 catalog 上验证                                                                                                                                                                |
| C13 主模型未知         | 通过（2026-12-05 新增）       | `advisor-consult.test.ts`：钩子镜像与会话选择都拿不到主模型 → `skipped` + `main-model-unknown`，不发请求、不自审                                                                                                                                                                                                              |
| C14 连败口径           | 通过（2026-12-05 新增）       | `advisor-consult.test.ts`：同签名失败计数累加、PostToolUse 成功后清零；提示词里的次数与实际计数一致                                                                                                                                                                                                                           |

### 12.4 与 spec 的偏离

1. **阶段结论的判定口径是实现期定的**（§3.1 只写了「上一步有实质文本结论」）：取权威历史里最后一条 assistant 消息的可见文本，去空白后 ≥ `ADVISOR_CONCLUSION_MIN_CHARS`（200 字符）即算结论；思维链不算，附件条跳过，工具调用不影响判定。周期优先于阶段结论，第 0 步两个条件都不成立。阈值只用来排除一句话回复，真正的节流仍由七道闸的增量阈值、冷却与预算承担；因此阶段结论会让咨询比纯周期更密，每轮 3 次、每会话 12 次的预算会更快用完。
2. **会话中途开启时工具级不生效**：工具执行器在构造期捕获 hook runner（`ToolExecutorImpl.deps` 是 `private readonly`），中途新建的 runner 只到 `runtime.hookRunner`（Stop 级）与步级。默认桌面配置没有 mailbox 端口（`ZCODE_MESSAGE_ENABLED` 未开）且 hooks 关闭时，运行时的 hook runner 本来就是 `undefined`，此时必须新会话才补得上。修它要写进官方模块的私有字段，跨同步易碎，未修。
3. **连败阈值 = 2**（模块常量 `ADVISOR_FAILURE_THRESHOLD`）；共享设置 schema 是 strict，未加字段。
4. **连败用独立签名命名空间** `failure:<signature>`，否则同签名的工具级快判会挡掉连败深审。
5. **解析不出判定 → `unavailable` 加 `unparseable-response`**，不当成 approve。
6. **闸 3 有两个原因**：`in-flight`（并发咨询）与 `batch-lease`（同批）。
7. **模型工厂本身抛错时不记用量**（没有可归属的模型）；`generateText` 失败仍记 `status: error`。
8. **步级接缝用同步读配置加条件 await**：异步读会把真实 IO 插进轮询循环，破坏用假时钟推进的官方用例；关闭时不给主链路加任何 await 边界。
9. **注册期同步读配置**（官方 `createRuntimeHookRunner` 是同步的）。
10. **增量阈值对剥后投影计数**：`estimateRuntimeEntryTokens` 不剥思维链，所以用投影自己的 token 数。
11. **顾问呈现做会话级胶囊**（挂 `SessionPane` 的 `statusCapsules`，复用官方 `StatusCapsule` 弹层），不是 §8 第 11 条的每轮 `ConversationTurnGroup`，也不是内联可展开行（2026-12-05 二次修订：内联行展开遮挡主会话上半边）；事件刻意无 turnId。
12. **协议单列展示延后**（§8 第 5 条允许）：`queryAdvisorUsage` 已加，但没扩 `.strict()` 的 `zcodeTaskTokenUsageResultSchema` / `v4ConversationUsageResultSchema`，也没改 `server-operations.ts` 与 UI 读取点。
13. **shared v4 两个新文件用 `exceptions` 豁免**而不是托管模块：检查器的 `missing-module-artifact` 对每个 root 做 `path.join(root, artifact)`，文件级 roots 必然报缺四件套。
14. **`cli-advisor` 的 requires 含 `tool-discovery`**（`projection.ts` 引用 `tool/search/history.js`，它是该模块的公开入口）。
15. **顾问请求不追加 ModelRequest / ModelComplete 事件**，只发 `AdvisorConsult`；`recordModelUsageFact` 传 `events: []`、`networkEventStartIndex: 0`。
16. **深审建议的标签是英文**（Missing / Change / Then continue），内容由顾问按对话语言写。
17. **spec 里的路径与实际代码有出入**：Stop 判定在 `core/src/runtime/methods/hooks.ts`；`session-mailbox.ts` 在 `core/src/hooks/`；`streaming-tool-coordinator.ts` 在 `core/src/runtime/methods/`；`provider-registry-model-runtime.ts` 在 bootstrap 包。实现按实际代码走。

### 12.5 还没验证的

- C8 缓存命中：需要真实 GLM 调用与活 catalog。
- C10 两条链路的端到端逐字节一致：需要运行时场景或打包实测。
- C12 在活 catalog 上的模型解析与 zhipu-account 鉴权透传：`createAdvisorRequestBinding` 取 off-peak 绑定的 `requestAuth.source`，拿不到就传 undefined，账号类 provider 会抛 `ModelRequestAuthMissing` 并 fail-open。
- C6 的超时与超窗专门用例。
- 桌面设置页与顾问状态行的真机交互（静态预览与 SSR 用例已过）。
- `pnpm --filter @zcode/adapters test` 全量的既有失败未逐条复核。
- 阶段结论的 200 字符阈值没有对着真实会话的文本分布校准，只按「排除一句话回复」定的。

### 12.6 代码审查发现与修复（2026-12-05）

首轮实现后做了两轮独立只读审查 + 一遍接缝自查，交叉印证后确认 7 条缺陷，全部已修：

| #   | 缺陷                                                         | 根因                                                                                                                                                                                                       | 修复                                                                                                                                                                 |
| --- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 设置页「启用顾问」开关永远不生效，且会把已开启的顾问静默关掉 | 开关渲染在 `<form>` 的兄弟位置，`FormData` 收不到；Radix Switch 不在 form 内连隐藏 checkbox 都不渲染（`react-switch/dist/index.js:72` 用 `button.closest("form")` 判定），`data.has("enabled")` 恒为 false | 开关移进 `<form>`（与同目录先例 `PetSettings.tsx` 一致），保存后 `formRevision` 重挂载会按返回值回写显示值                                                           |
| 2   | 恢复会话后顾问状态行冻结                                     | 顾问自造 per-runtime 序号（`WeakMap<AgentRuntimeInternal>`，从 0 起），投影水位却是会话级持久；新 runtime 序号从 1 重来被判成重放                                                                          | 删掉顾问自造序号，状态键水位与排序改用事件信封的 `sequenceNumber`（会话级单调、跨 runtime 稳定）；payload 不再带 `sequence`                                          |
| 3   | 顾问内部故障会打断主任务                                     | `try` 从模型请求才开始，事件落库（`appendEvent` 会 rethrow）与投影构造在 try 之外；`turn.ts:920-926` 只有 `finally`；`inFlight` 在 try 外置位，异常时 `finally` 不执行                                     | 整条链路（含闸门、投影、事件、用量、租约）收进一个 `try`，`finally` 无条件复位 `inFlight` 与释放 binding；终态事件落库再包一层；步级接缝整段包 `try/catch` 只记 warn |
| 4   | 失败的咨询占用去重签名                                       | 签名与预算在发请求**之前**登记，失败不回滚                                                                                                                                                                 | 签名改到拿到可解析判定之后登记；预算与冷却仍按实际请求计（见 §3.2 第 6 条）                                                                                          |
| 5   | 钩子层可能用主模型自审                                       | 三条钩子路径不传 `mainModel`，回退的会话选择允许 `undefined`，`mainModel &&` 短路跳过同模型守卫                                                                                                            | 钩子读步级接缝同步的 `currentMainModel` 镜像；主模型仍未知时按 `main-model-unknown` 跳过，不再放行                                                                   |
| 6   | 连败计数不清零，提示词写 `in a row` 却不实                   | 只注册了 PostToolUseFailure，没有任何清零路径                                                                                                                                                              | 新增 PostToolUse 钩子，同签名成功即清零                                                                                                                              |
| 7   | Stop 级 advise 的建议永远到不了主模型                        | 只在 `reject` 时返回 `decision: "block"`，官方续跑充要条件是 block + 非空 reason，单挂 `additionalContext` 无效                                                                                            | `reject` 与 `advise` 都 block 续跑（`stopHookActive` 仍防续跑循环）                                                                                                  |

另外顺手收口一条规范项：`SessionPane.tsx` 的顾问状态行改为 `ZCODE_CUSTOM_BUILD` 收口（原先无条件渲染，违反 CUSTOM.md §6）。

### 12.7 修复轮门禁（2026-12-05）

| 命令                                                                                                  | 结果                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @zcode/contracts build`                                                                | 通过（改 contracts 源码后必须先重建，core 的 `tsc --noEmit` 读 `dist/index.d.ts`）                                                                                                                                            |
| `pnpm typecheck`                                                                                      | 通过（exit 0）                                                                                                                                                                                                                |
| `pnpm lint`                                                                                           | 通过（exit 0）。`pnpm --filter @zcode/core lint` 0 error / 8 个既有警告；定向 oxlint 顾问 UI 与协议文件 0 warning（`SessionPane.tsx` 的 28 条都在既有官方代码里，不落在本次改动行上）                                         |
| `pnpm docs:stale-phrases:check`                                                                       | 通过（2373 个文件）                                                                                                                                                                                                           |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed`                                  | 通过：0 违规                                                                                                                                                                                                                  |
| `pnpm test:engineering:affected --base origin/main`                                                   | 选中受影响文件，按仓库规则跳过执行（exit 0）                                                                                                                                                                                  |
| `custom/tests/`                                                                                       | 102 通过 / 1 失败：`product-name.test.mjs` 既有失败（期望 `ZCode Preview` 实得 `ZCode`）                                                                                                                                      |
| `pnpm --filter @zcode/core exec vitest run tests/advisor-*.test.ts`                                   | 4 文件 / 65 例通过。新增用例覆盖：主模型未知跳过、镜像同模型拒绝自审、失败不登记去重签名、事件落库失败、投影构造失败、记账函数自身抛错、跳过路径不复位别人的 in-flight 租约、Stop advise 续跑、连败清零、payload 不带自造序号 |
| `pnpm --filter @zcode/adapters exec vitest run tests/advisor-usage.test.ts tests/usage-query.test.ts` | 2 文件 / 8 例通过                                                                                                                                                                                                             |
| `node custom/tools/preview-custom-ui.mjs`                                                             | 通过（7 个预览页）                                                                                                                                                                                                            |
| `node custom/tools/pet-overlay-dev.mjs --exit-after 8000`                                             | 通过                                                                                                                                                                                                                          |
| `git grep -c [custom]`                                                                                | 已与 CUSTOM.md §12 逐文件核对                                                                                                                                                                                                 |
| `pnpm --filter @zcode/core test`                                                                      | 77 例失败，全部在官方测试文件（Windows 路径分隔符、PDF/Poppler、权限、memory 夹具），无顾问文件；与首轮基线（76–77 例）一致                                                                                                   |
| `node scripts/check-workspace-freshness.mjs`                                                          | **未通过（环境）**：`git fetch origin` 连不上 github.com（Connection reset / 超时）。本地 `git rev-list --left-right --count origin/main...HEAD` 仍是 ahead 13 / behind 0，基线未变                                           |

### 12.8 实机审查修复轮（2026-12-05 第二轮）

首轮门禁后在**安装版宿主**（`D:\Program Files\openZcode\ZCode`，已含顾问代码）的真实会话里取证，发现 3 条生产缺陷与 1 条呈现缺陷，全部已修：

| #   | 缺陷                   | 根因证据                                                                                                                                                                                                                                                         | 修复                                                                                                                                                                               |
| --- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | 工具级咨询生产必败     | PreToolUse 时刻当前批 assistant 工具调用已入历史、结果未入；投影带无结果调用发请求，AI SDK `convertToLanguageModelPrompt` 抛 `AI_MissingToolResultsError`（实机 2/2，23ms 本地失败，日志 `advisor.consult.failed_open`）。单测桩不经过该校验层，故 65 例全绿仍漏 | `buildAdvisorProjection` 先收集已有结果的调用 id，剥掉未配对调用；调用全剥且无可见正文时整条删除（`projection.ts`）                                                                |
| B   | 快判判定被截断丢弃     | 唯一成功请求 `finish_reason=length`、`output_tokens=150` 恰好卡 `fastTier.maxOutputTokens`；JSON 不完整 → `unparseable-response`                                                                                                                                 | 上限 150→400（shared 默认 + 本机 advisor.json）；`parseAdvisorVerdict` 兼容截断：按 `"verdict":"…"` salvage，理由等字段只取闭合引号串（`prompt.ts`）                               |
| C   | 失败烧预算饿死 Stop 级 | 预算按实际请求计（§3.2#6），2 次死尝试 + 1 次截断吃光 3/轮 → Stop 深审被 `turn-budget` 跳过                                                                                                                                                                      | `unavailable`/aborted 终态回滚**每轮**计数（仅回滚自己取过租约的那次）；会话预算与冷却仍按实际请求计（`consult.ts`）                                                               |
| D   | 展开遮挡主会话         | 内联 Collapsible 状态行挂在会话内容区，展开占上半边（用户截图）                                                                                                                                                                                                  | 改官方胶囊形态：`AdvisorStatusCapsule` 进 `SessionPane.statusCapsules`，复用 `ComposerStatusRow`/`StatusCapsule`（展开互斥、宽度折叠、Popover side=top）；弹层内容 = 原详情 + 历史 |

另修首轮遗留的 2 条架构违规（`AdvisorSettings.tsx` 直接 `import type … from "@zcode/services"`）：改经 ui hook 公开导出 `ModelSelectionState` 派生 `ModelSelectionView`，custom-settings 不再依赖 services。

**验证**：

| 命令                                                                                | 结果                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @zcode/core exec vitest run tests/advisor-*.test.ts`                 | 4 文件 / 75 例通过（新增：投影配对 3 例、预算回滚 3 例、截断 salvage 4 例）                                                                                                            |
| `custom/tests/` 全量                                                                | 105 通过 / 0 失败（advisor-card 改胶囊形态 9 例，含「收起态不渲染弹层」「接缝在位且旧内联行已移除」）                                                                                  |
| `pnpm typecheck` / `pnpm lint` / core lint / 定向 oxlint                            | 通过；core 8 个既有警告不变，顾问文件 0 告警                                                                                                                                           |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed`                | 0 违规（修掉 AdvisorSettings 两条后）                                                                                                                                                  |
| `pnpm exec oxfmt --check`（本次改动文件）                                           | 通过；全仓 `fmt:check` 9741 文件既有失败（HEAD 的官方文件同样失败），非本次引入                                                                                                        |
| 浏览器实机（vite 真实样式 + 真实官方胶囊组件 + 系统 Edge，一次性脚本测完已删）      | 8/8 断言通过：胶囊与待办同排；收起态内容区底边在胶囊行上方；弹层锚在胶囊上方且不透明；含建议/历史/用量；点其它胶囊互斥关闭；点外部全关。截图留 `Temp/advisor-review/{closed,open}.png` |
| `node custom/tools/preview-custom-ui.mjs` / `pet-overlay-dev.mjs --exit-after 8000` | 通过                                                                                                                                                                                   |

**C8 缓存已收口（12-05 复盘实测）**：同会话第 2 次咨询起前缀缓存生效——第 2 次命中 `cache_read=21888/42039`，第 3 次 `cache_read=41920/71831≈58%`；会话首咨询全价是设计使然（顾问独立前缀≠主链路前缀）；`cacheW` 恒 0 是该 provider 记账口径（主链路同样 cacheW=0 且命中>0）。缓存链路无需修。
**仍未验证**：C10 两链路端到端；C12 活目录鉴权；本轮修复需重新打包才在装机版生效。

### 12.9 装机复盘修复轮（2026-12-05 第三轮）

新包（3b34801c）装机后，在当前会话 `sess_f56e06c3` 取证实测：7 次咨询全部快判 `approve`，判词经 PreToolUse `additionalContext` 注入主模型上下文（与主模型收到的 hook 上下文逐字一致），但**深审一次都没运行**。用户反馈：深审"连续失败"、工具级"已跳过"刷屏、弹框只能看结论看不到细节、以为"每次全价"。逐项复核结论成立后修复：

| #   | 缺陷                                | 根因证据                                                                                                                                                                                                                                                        | 修复                                                                                                                                                                                                                                                                                                |
| --- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | 深审被快判吃光预算饿死              | `gates.ts` 的 turn/session 预算闸不分档；`consult.ts` 每次取租约都 `turnConsultCount+=1`。turn1 A/B/C、turn2 D/E/F 各 3 次快判吃光 `perTurnBudget=3`，Stop 深审（`turn-stop.ts:214` 照跑）在 turn-budget 闸被跳过。12.8 的修复 C 只回滚失败请求，救不了合法消耗 | **预算分档**：快判（步级+工具级）用 `perTurnBudget`/`perSessionBudget`；深审（回复前+连败）用独立计数 `turnDeepConsultCount`/`sessionDeepConsultCount`，限额取 `deepTier.perTurnBudget`（默认 1）/`deepTier.perSessionBudget`（默认 6）。失败回滚只动本档计数（`state.ts`/`gates.ts`/`consult.ts`） |
| E2  | skipped 事件刷屏弹框                | `skipAdvisorConsult`/`emitAdvisorSkip` 对每次闸门跳过都发 `state:"skipped"` 事件，reducer 全量收进 `consults`，弹框历史被"已跳过"占满                                                                                                                           | 跳过**不再发事件**，改记 info 日志 `advisor.consult.skipped`（带 tier/trigger/skipReason，落盘可定位）；用户裁决：跳过只留日志（`consult.ts`/`hooks.ts`）                                                                                                                                           |
| E3  | 弹框历史只有结论一行                | `AdvisorStatusCapsule` 历史条目只渲染 trigger/tier/state；advice/reasoning/usage/model/duration 数据已在状态键里但未渲染                                                                                                                                        | 历史条目改**可展开详情**（复用官方 `Collapsible`），展开显示判定/建议/思考/模型/耗时/用量，与最新条目同一套详情块（`AdvisorStatusCapsule.tsx`）                                                                                                                                                     |
| E4  | 用量行同 runtime 互相覆盖           | `recordModelUsageFact` 的 `logicalRequestId` 回退 `traceContext.spanId`；`consult.ts` 传恒定的 `runtime.rootTraceContext` → 全 session 单行 id，INSERT OR REPLACE last-write-wins（live 验证同 id 先后呈现 C→E→G 三份数据），用量被低估                         | 每次咨询用**独立 span**：`{...rootTraceContext, spanId: consultId}` 传给两处 `recordModelUsageFact`，行 id 唯一、span 语义正确（`consult.ts`）                                                                                                                                                      |
| E5  | 快判推理档静默降级 + 设置档位不对齐 | `fastTier.reasoningLevel=medium` 不在 GLM-5.4 目录 values，`resolveAdvisorReasoningLevel` 静默回退 `values[0]=low`（effort=low/variant=low）；设置页下拉是硬编码 `["low","medium","high"]`，与主会话模型设置的活 catalog 档位脱节                               | 设置页档位**对齐主会话**：复用 `resolveModelThoughtOption` 从活 catalog 读所选顾问模型的真实 `optionSpecs.reasoningLevel.values`（`AdvisorSettings.tsx`）；core 回退时记 warn（`consult.ts`）                                                                                                       |

**用户裁决（本轮）**：深审独立预算；approve 判词**维持全量注入**主上下文（不改）；弹框历史可展开详情；跳过只留日志。

**缓存结论修正**：上午"2/2 全价、缓存未生效"的判断有误——当时第二次咨询尚未发生。实测同会话第 2/3 次咨询分别命中 `cache_read=21888`、`41920`（≈58%），增量累计缓存按设计工作；全价只发生在会话首咨询（独立前缀）与跨会话/超 TTL。C8 收口，无需修缓存链路。

**档位对齐（用户追加要求）**：顾问设置页推理档下拉复用主会话模型设置的 `resolveModelThoughtOption`（`@/lib/modelThoughtOption`），从活 catalog 读所选顾问模型的真实 `optionSpecs.reasoningLevel.values`，替换硬编码 `["low","medium","high"]`；deepTier 新增 `perTurnBudget`/`perSessionBudget` 两个表单输入（默认 1/6）。core 回退保留并记 warn 兜底。

**验证（本轮实测）**：

| 命令                                                                | 结果                                                                                                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm --filter @zcode/core exec vitest run tests/advisor-*.test.ts` | 4 文件 / 78 例通过（新增：深审独立预算 1 例、用量独立 span 1 例、深审预算向后兼容 1 例；6 例跳过断言由「发事件」改「记 info 日志」） |
| `custom/tests/` 全量                                                | 106 通过 / 0 失败（新增历史可展开结构 1 例）                                                                                         |
| `pnpm --filter @zcode/core typecheck` / `pnpm typecheck`            | 均 0 错误                                                                                                                            |
| `pnpm lint`（Oxlint）                                               | 0 错误；本次改动文件（AdvisorStatusCapsule/AdvisorSettings）0 条 react-hooks 诊断（全仓 537 条既有告警不变）                         |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check --changed`   | 0 违规（AdvisorSettings 引 `@/lib/modelThoughtOption` 合规）                                                                         |
| `pnpm exec oxfmt --check`（本次改动文件）                           | 通过                                                                                                                                 |

**E1 二次根因（dev 首轮实测发现）**：预算分档后深审**仍**被共享的 `min-new-tokens` 闸跳过（dev 日志 `deep/stop skipped min-new-tokens`：最终回复不足 2000 token）。增量阈值/冷却是快判导向的防高频闸，跨档共享会饿死回复前把关。**再修**：`gates.ts` 深审豁免 min-new-tokens/cooldown（防重复改靠独立预算 + `stopHookActive`/签名去重）；§3.2 #4/#5 标注仅快判；core 单测 +1 例（62 例过）。

**Dev 端到端实测（第三次运行，全绿；CDP 9229 驱动真实会话 sess_b05e7011）**：

| 项                    | 实机证据                                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| E1 深审真正发出       | ✅ 顾问行 `variant=high`（回复前·深审）completed、out=1065；胶囊最新态="回复前·深审 通过"，弹层显示三段式建议+顾问思考                        |
| E2 跳过只留日志       | ✅ dev 日志 `advisor.consult.skipped` info；弹框无"已跳过"刷屏                                                                                |
| E3 弹层详情+历史展开  | ✅ 截图：最新深审五段详情齐全；历史条目 Collapsible 展开显示判定/建议/模型（expanded=true）                                                   |
| E4 用量行不覆盖       | ✅ 同会话 2 行、2 个独立 span（`advisor_640eee4e`/`advisor_ae9f068a`），不再 last-write-wins                                                  |
| E5 档位对齐+回退 warn | ✅ 设置页快判推理档下拉=活 catalog 真实档 `[low,high,max]`（+保留旧值 medium 置顶），非硬编码三档；dev 日志 `reasoning_fallback {medium→low}` |

**Dev 环境注意**：前两次 dev 运行十余分钟后崩溃退出（本机内存压力，叠加装机版+构建），第三次收紧流程（验完即停）成功；每个新 dev 会话默认 ask 权限，temp 写删需放行（逐命令确认或切自主模式）回合才跑完；dev 与装机版共用 homedir advisor.json/db，取证按会话 id 过滤；停 dev 后按父进程清残留 electron 树（父为 node/dev electron 才杀，父为装机版 ZCode.exe 的保留）。

**仍未验证**：装机版端到端（需重新打包安装后观察）；本轮修复需重新打包才在装机版生效（遵循迭代不每次打包约定，未自行打包）。

### 12.10 深审 60s 截断修复轮（2026-12-05，评估会话发现）

用户在评估会话中报告：当前会话深审「都失败了、提示不可用」。取证确认，第四轮修复：

| 项   | 内容                                                                                                                                                                                                                                                                                                                                                |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 现象 | 装机版（a295a778 包，14:21 装）sess_78093a31 的 Stop 深审失败；早前 dev sess_a765b3bc 也有一次同型失败                                                                                                                                                                                                                                              |
| 证据 | `hook.run.failed` `durationMs=60020 outcome=timed_out source=builtin.advisor.consult` → `advisor.consult.failed_open` `"Model request was cancelled"` skipReason=aborted；用户 advisor.json `timeoutMs.deep=120000`、`deepTier.reasoningLevel=max`                                                                                                  |
| 根因 | 钩子运行器按注册对象**顶层** `timeoutMs` 计时（`runner.ts:422`，缺省 60s），`descriptor.timeoutMs` 是展示元数据不参与计时；顾问四注册只写了 descriptor（官方 session-mailbox 同样只写 descriptor）→ 四钩子全吃 60s 默认，深审（max+16k 帽）在长会话投影上必然超 60s 被杀。12.9 曾误判"描述符 120s>深审 90s 排序性修复"，有误，运行器不读 descriptor |
| 修复 | 四个顾问注册加顶层 `timeoutMs: ADVISOR_HOOK_WATCHDOG_TIMEOUT_MS = 1_800_000`（挂死看门狗；真实时限归 consult 自身档位超时）；新增回归守卫测试断言四注册顶层 timeoutMs > 60s                                                                                                                                                                         |
| 门禁 | core advisor 84 例全过（含新守卫）、根 typecheck 0、根 lint 0、core lint 0 错（14 条既有警告均在官方文件）、oxfmt 干净                                                                                                                                                                                                                              |

**另**：同日 sess_83d4aa71/sess_219f3d95 的 `model-unavailable`（"Provider Registry 中不存在 Provider: account:…"）为 headless -p 已知限制，与本次无关。**仍未验证**：装机版端到端（需重新打包安装后观察）；`timeoutMs.deep=120s` + reasoning=max 的大投影深审能否 120s 内完成待装机观察，若仍超时可降深审档位到 high 或加大超时。

### 12.11 方案批准深审层（2026-12-05，评估会话追加）

用户提问后裁决：ExitPlanMode 批准框弹出**之前**做深审，reject→deny 硬拦，approve/advise→放行+建议回注（additionalContext）。接缝依据：PreToolUse 钩子先于权限批准流（`call-runner.ts:375` → `:450`），时序天然正确；原工具级谓词不命中 ExitPlanMode，此时刻此前无把关。**硬拦的真实轮次语义（2026-12-05 独立审查修正）**：hook deny 构造的 PermissionDenied 带 `source: "hook.PreToolUse"`、不带 `reasonSource: "plan_approval_feedback"`，落入 `withPlanExitDeniedTurnStop` 的 `stopTurnAfterResult` 分支（turn-control.ts:75-81）——批准框不出、**本轮结束**，驳回理由入历史+胶囊可见；模型同轮内不会自动改方案重提（那需要 hook deny 携带专用 reasonSource 走 followUpUserInput/steer，属官方接缝改动，未做），重提由用户输入驱动的新轮次发起。

| 侧        | 改动                                                                                                                                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| contracts | `AdvisorConsultTrigger` +`"plan"`（session.events.ts:1094），verdict 注释更新                                                                                                                                        |
| shared    | `advisorConsultTriggerSchema` +`"plan"`（advisor-state.ts）                                                                                                                                                          |
| ui        | triggerLabels zh「方案批准」/ en「Plan exit」（messages.ts，Record 全键编译强制）                                                                                                                                    |
| core      | `runPreToolUseAdvisor` 按 toolName 分流：`isPlanExit`→predicate 恒真、`tier: "deep"`、`trigger: "plan"`、专用问题词 `ADVISOR_PLAN_EXIT_QUESTION`（对照需求全审计划，要求给出具体缺口）；reject→deny 复用既有硬拦路径 |
| 测试      | +3 例：reject→deny（断言 trigger=plan/tier=deep）、approve→放行+建议回注、同 plan 重提→duplicate-signature 跳过且批准框照常弹（fail-open）                                                                           |

**防重复语义**：签名含 plan 全文——改一版计划=新签名可重审；同一份方案原样重提=跳过咨询但批准框照常弹。预算计入深审独立预算（默认 1/轮 6/会话；用户当前 2/12），预算耗尽 fail-open 放行。**延迟代价**：每次提交方案多等 ≤deep 超时（批准框在深审结束才弹）。**门禁**：core advisor 87 例（+3）全过、custom 顾问三件套 27/27（顺带修复 a295a778 漏改的既有失败：advisor-settings.test.mjs 两处 `gpt-4→invalid` 断言是 GLM 限制移除前的旧口径，改为 `modelId:""→invalid`）、根 typecheck 0、根 lint 0、core lint 0 错、oxfmt 干净、contracts 已重建。**独立审查（2026-12-05，general-purpose 子 Agent）**：approve-with-fixes——文本完整性/plan 分流/枚举三处一致/循环有界/旧断言修复全确认，门禁独立复跑一致；5 项修正已全部落（本节轮次语义重写、§3.2#6 深审档内部预算竞争记录、§7 plan 层 anchor 澄清、shared verdict 注释同步、行号 :448→:450）。

### 12.12 顾问驳回同轮自改重提（2026-12-05，用户裁决"建接缝"）

独立审查暴露"hook deny→本轮终止"的真实语义后，用户裁决补官方接缝实现**顾问驳回→模型同轮按建议修订重提**：

| 侧          | 改动                                                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| contracts   | `HookSpecificOutput`（类型+zod schema）PreToolUse 分支 +可选 `permissionDecisionReasonSource: string`                                        |
| core/hooks  | `HookRunResult` +`hookPermissionDecisionReasonSource`；`applyHookSpecificOutput` 与结果归并两处透传                                          |
| call-runner | deny 构造（:397-405）把该字段作为 `reasonSource` 注入 createPermissionErrorResult 的 context                                                 |
| 顾问 hooks  | plan reject 的 hookSpecificOutput 带上该字段；deny 理由加 `Advisor rejected the plan...` 前缀（steer 后成为 user-role 消息，前缀自解释归属） |

**复用的官方通道**：`readPlanExitDeniedFeedback`（turn-control.ts:84-98）只认 `reasonSource === "plan_approval_feedback"` → `followUpUserInput` → steer 成为真实 user message → 模型同轮修订重提。`createErrorResult` 对该 reasonSource 还会跳过展示摘要截断（errors.ts:29-38），长建议原文直达。**有界性**：重提=新签名重新深审，深审每轮预算（用户 2）耗尽后 fail-open 弹批准框；无字段的 hook deny 行为逐字节不变，未知 reasonSource 值不触发反馈分支。

**反馈分支 modelContent 中性化（同日追加）**：`EXIT_PLAN_DENIED_BY_USER_MESSAGE` 原文 "The plan was not approved by the user."（turn-control.ts:12）——顾问驳回也走该分支，user 归属不实。改为中性 "The plan was not approved."（真实归属由 steer 反馈消息自带前缀），同步更新 runtime-tool-loop.test.ts 两处官方断言。

**门禁（完整链路验证后）**：core advisor **89 例**全过（+2 链路测试：①createPermissionErrorResult→withPlanExitDeniedTurnStop→followUpUserInput 全链断言 reasonSource/input/modelContent；②无来源字段时 turn 仍按 plan_exit_denied 终止的反例）；官方 hooks 五件套 75/75、runtime-tool-loop 隔离后 **4 例 = Windows 既有基线**（两处断言更新在其中通过）；根 typecheck 0、根 lint 0、架构 `ARCHITECTURE_BASE=origin/main` 0 违规；oxfmt 干净。**环境发现（重要）**：顾问生产启用后（advisor.json enabled=true），官方 turn-loop 测试会经 homedir 回退读到真实配置 → 顾问在官方测试里激活 → 78 例假失败；**本机跑官方套件必须 `ZCODE_STORAGE_DIR=$(mktemp -d)` 隔离**。新鲜度检查被 git 网络问题挡住（"expected flush after ref listing"，环境问题）。**仍未验证**：装机版端到端（随下次打包一并观察）。

### 12.13 三节点把关层与承诺桶（2026-12-05，用户点名 #2/#3/#5 并裁决"按分量分档"+"独立承诺预算"）

深审收尾轮（§12.12 后）独立审查点名四缺口，用户裁决后同日补齐：

| 项         | 内容                                                                                                                                                                                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 三节点     | 子代理派发（toolName=Agent→深审，reject→deny 派发）；完成声明（toolName=TodoWrite 且 todos 非空全 completed→深审，reject→deny 更新）；无进展（PostToolUseFailure 跨签名连续失败 4 次→快判方向审阅，同签名连败层阈值 2 的互补层；任一成功或咨询尝试后清零，签名命名空间 `stuck:<sig>`） |
| 承诺桶     | 派发每轮可多次且签名各异，与回复前共享深审桶会饿死 Stop 把关（审查确认）→ 独立预算 `commitmentTier`（默认 2/轮、8/会话），快判/深审/承诺三桶互不挤占；gates 预算闸与 consult 计数/回滚按触发分桶（`isAdvisorCommitmentTrigger`）；settings schema +设置页两个输入                      |
| 无进展豁免 | 快判档本受 min-new-tokens/冷却约束（生产 2000 token 会挡住小增量失败），与 E1 二次根因同类 → gates 豁免 stuck 触发（防重复靠计数清零 + stuck 签名）                                                                                                                                    |
| 触发枚举   | 10 值（+subagent/todo/stuck）；UI 标签 zh/en 编译强制                                                                                                                                                                                                                                  |
| 测试       | +7：派发深审硬拦、完成声明硬拦、部分完成跳过、stuck 阈值与重置、承诺桶隔离（深审/快判计数全程 0）、生产闸下 stuck 仍触发、成功清零分支独立覆盖                                                                                                                                         |

**门禁**：core advisor **96 例**全过、根 typecheck 0、根 lint 0、架构 0 违规、oxfmt 干净、contracts/shared 已重建。**快判限定方向扫描（同日追加，用户裁决）**：工具级快判问题词追加方向职责——对照本轮近期工作与用户需求，**偏轨才加一句短语，在轨不提轨迹**（用户裁决过 approve 判词全量注入，措辞必须避免在轨废话随频次膨胀）；步级周期已是整体审，本改动补的是两个检查点之间的空窗。机制零改动（投影已含全史，只改问题词）。**仍未验证**：装机版端到端（随下次打包）。

### 12.14 主模型主动请教指引升格进 system（2026-12-06，用户裁决"方案 A"）

**取证**：ConsultAdvisor 工具自 a295a778 注册曝光（装机版实发请求 tools 数组含它），但全历史 model-io 的 assistant toolCalls **0 次自发调用**；同期被动把关正常（单日 27 次）。根因：指引只写在工具 description（被动信息，模型不"想起"就不读），主模型 system 提示词对顾问零提及（当日会话 system 三块 8129 字符 `advisor` 匹配 0）。

**改动（2026-12-06，工作区未提交未打包）**：
| 项 | 内容 |
| --- | --- |
| 指引段 | `custom/advisor/system-guidance.ts` 新增：`applyAdvisorSystemGuidance(runtime, builder)` → `builder.addSection`（source=`advisor_guidance`、injectionTarget=`system`、cacheHint=`stable`），正文三句话与工具 description 同口径 |
| 官方接缝 ×2 | `context/types.ts` ContextSource union +`"advisor_guidance"`；`context.ts` createContextBuilderFromSnapshot 主分支返回前调用（import+调用各一行） |
| 门与快照 | `readAdvisorSettingsSync()?.enabled` + WeakMap 按 runtime 快照：中途开关不改本会话 system 字节（stable 段在缓存断点内），下一 runtime 生效；子代理不注入（subagent 分支提前返回） |
| 缓存 | 段落进 stable body 末尾（断点内），装上首请求全价一次，此后会话内稳定；不触碰共享断点逻辑 |
| 测试 | `tests/advisor-system-guidance.test.ts`：启用注入且落带 cacheControl 的 stable 消息（非 "\n\n" 前缀 dynamic 块）；缺文件/关态不注入；同 runtime 快照跨改文件稳定 + 换 runtime 重读；经 createContextBuilderFromSnapshot 断言 subagentContext 分支不注入，共 4 例 |

**门禁（2026-12-06 实测，末次复跑 12:50）**：core 顾问套件 **112/112**（advisor-consult 78 + settings 10 + projection/conclusion + 指引 4：启用注入落 stable 带 cacheControl/关态缺文件不注入/runtime 快照稳定换 runtime 重读/subagentContext 分支不注入）、custom 顾问测试 **34/34**、根 typecheck **0**、oxfmt 干净、`docs:stale-phrases` 干净；官方 core 全套 5850 过 / **76 败 = 本机 Windows 环境基线**（stash 本批 3 个 tracked 改动后对照复跑 context-builder/subagent-prompt-assembly/runtime-tool-loop 同样 10 败，失败均为路径分隔符与 memory 路径类，失败块 0 处提及本批文件；套件跑于 ZCODE_STORAGE_DIR 隔离下，advisor.json 缺席时指引 no-op）；仓库级 lint/架构检查的 540 errors / 8174 violations **全部来自 `dist.bak-20261206-120309` 备份树**（当天 12:03 出现的 dist 改名备份，非本批文件，未处置待用户裁决）；git diff --check 有一条 `docs/custom/product-name.md:118` EOF 空行属桌面品牌批次既有改动，未动。**仍未验证**：实发请求是否带指引段、ConsultAdvisor 是否开始被自发调用（留装机版真实使用观察）；主动请教与回复前深审共用每轮深审预算，是否挤占收尾把关待观察。

### 12.15 顾问请求隔离主模型身份、工具调用不算判定（2026-12-06）

**取证**：15:24 一次 trigger=active 的真实调用返回 `unparseable-response`。该顾问请求 body.system 同时含 `You are the Advisor:`、`You are ZCode`、`# Advisor consultation`；顾问以主会话口吻作答并请求 `TaskOutput` 两次（`finishReason=tool-calls`），无 verdict。路径：`buildAdvisorProjection` 原样保留主会话 system 条目；通用投影还会把提醒来源提升为中途 system（`provider-mid-conversation-system.ts`）；纠正闸只覆盖 `finishReason=stop` 的纯文本无判定，且旧逻辑在正文带 verdict 时会接受同时请求工具的回复。

**改动**：
| 项 | 内容 |
| ---- | ---------------------------------------------------------------------------------------- |
| 投影 | 跳过所有非附件 system 条目；提醒附件保留为材料 |
| 发送 | `requestAdvisorText` 按正文只保留顾问自身 system，其余 system 降为 user |
| 判定 | `toolCalls` 非空或 `finishReason=tool-calls` 一律不采信（即使正文有 verdict），不交给执行器 |
| 纠正 | 与纯文本无判定共用一次纠正、原时限、原预算；纠正提示加 `Do not call tools` |
| 原因码 | 新增 `unexpected-tool-calls`（纠正后仍请求工具） |

**门禁**：core 顾问五文件 115/115（consult 81、projection 12、settings 10、conclusion 8、指引 4）、custom 顾问 21/21、根 typecheck 0、改动文件 oxlint 0；架构检查与改动前逐条一致（8174 条均来自 `dist.bak-20261206-120309` 备份树）。

**实机复测（源码构建 core + CLI 的 headless 运行，未打包；安装版未动）**：

- 全新会话、任务不提顾问：主请求含指引与 `ConsultAdvisor`；主模型直接作答未调用（1/1）；回复前把关触发顾问，顾问 system 仅自身身份、tools 0、返回合法 `advise`。
- 强制主动调用、同一诊断问题：主模型调用 `ConsultAdvisor` → 顾问 system 仅自身身份、tools 0、无工具调用 → 返回针对问题的合法 `advise`（指出四类混杂并给出 2×2 对照），主模型原样转述。

**历史口径**：12-05 00:00–12-06 14:00 结构化 `tool_usage` 中 `ConsultAdvisor` 0 次（14 会话 / 2192 主请求）；留存 model-io 已轮转，无法逐请求核对指引曝光，不能把 2192 当作「看过指引的分母」。主模型与顾问模型相同时主动调用返回 `same-model` 跳过且不发事件，界面看不到。

### 12.16 顾问上下文逐条压缩与 1+n 命中（2026-12-06，用户裁决「尽量简练 + 高命中」）

**改动**：`projection.ts` 逐条定长压缩（用户 6000 / 助手 4000 / 工具结果 800 / 工具入参 400 / 提醒 600 字符，保留首尾并标出丢弃量；超长入参换 `{ truncatedInput }`；同来源同内容的提醒只留第一次）；闸门 `hash` / `tokens` 仍取未压缩投影，`sentTokens` 只用于输出封顶；顾问 system 加一句「记录是压缩的」。规格见 §5.1 第 3 条、§7。

**门禁**：core 顾问五文件 122/122（projection 19、consult 81、settings 10、conclusion 8、指引 4）、custom 顾问 21/21、根 typecheck 0、改动文件 oxlint 0。

**实机（源码构建 core + CLI 的 headless 只读任务，未打包；安装版未动）**：

| 轮次 | 档   | 输入   | 缓存读 | 命中 |
| ---- | ---- | ------ | ------ | ---- |
| 1    | 快判 | 6,083  | 1,636  | 27%  |
| 2    | 快判 | 10,376 | 6,004  | 58%  |
| 3    | 快判 | 14,711 | 10,296 | 70%  |
| 4    | 快判 | 15,892 | 14,632 | 92%  |
| 5    | 深审 | 16,982 | 1,636  | 10%  |

- 第 5 次是本会话首次深审，冷启动；同档连续咨询逐次升温。
- 压缩比：同一会话末次主请求历史 447,925 字符，顾问发送 45,825 字符（约 1/10）。
- 前缀稳定：另一次运行里快判与深审两次请求前 30 条消息逐字节相同，只有缓存标记位置不同。
- 跨档不共享：换档只读到本档较旧的一条缓存线；长会话历史数据同样是换档约 80%、同档连续 97–100%。

**未做**：没有为跨档共享去对齐推理档或输出上限（会改变两档的成本与语义）；工具结果上限 800 字符是命中率与证据量的折中，可再收紧。

### 12.17 主动请教指引改为可判定条件、跳过留可见记录（2026-12-06，用户裁决）

**改动**：

| 项       | 内容                                                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 指引     | `system-guidance.ts` 正文改为三条可判定条件（证据冲突且选错后果严重 / 难以回滚或对外生效的动作且缺可复现验证 / 规划长任务且执行质量有风险时提前问）+ 不调用清单 + 怎么问 + 意见非权威 |
| 工具说明 | `consult-tool.ts` description 同口径                                                                                                                                                  |
| 跳过可见 | `trigger=active` 被闸门或工具入口拦下时发 `state:"skipped"` 事件（`recordSkippedAdvisorConsult`）；自动把关仍只记日志；新增原因码 `advisor-disabled` / `empty-question`               |
| 闸门     | 主动请教**不豁免**任何闸门（用户裁决）                                                                                                                                                |
| 开启门   | 指引段与工具注册都只在 `enabled` 时存在（既有门，未改）                                                                                                                               |
| 等待上限 | 工具超时由固定 120s 改为每次调用按现配置的深审超时 + 15s（用户裁决「更久一些」）                                                                                                      |

**门禁**：core 顾问五文件 126/126（consult 85、projection 19、settings 10、conclusion 8、指引 4）、custom 顾问 21/21、根 typecheck 0、改动文件 oxlint 0。

**实机（源码构建 core + CLI 的 headless；主模型是 cli-default 的 deepseek-flash，不是用户日常主模型）**：

- 同一道两难题（与 §12.15 之前那次对照同一提示词）：旧措辞 0/1 → 新措辞 **1/1**。主模型写的 `question` 含决策、冲突证据、后果与自己的倾向；顾问深审返回合法 `advise`，正面指出最可能错在把「运行时持有」当成进程内状态。
- 长任务规划场景：**0/1**（主模型改用 AskUserQuestion / Agent / Read，未主动请教）；自动把关照常 4 次。

**未做**：没有用用户日常主模型复测（headless 无 `--model`）；被跳过的记录只带原因与档位，面板不显示时钟时间。

### 12.18 步级建议落历史：修复跨轮掉缓存（2026-12-07，用户裁决「按建议改」）

**现象与根因**：步级建议原用 `appendTurnRequestEntries` 只进轮内请求列表（`turnRequestState.entries`，`turn.ts:904` 轮首从历史借一次），不写历史。轮内后续请求都带着它、前缀稳定；下一轮首请求从历史重建、建议消失，前缀从它的位置起对不上——缓存只命中到注入点，之后整段全价。

**生产取证（只读，用量库 + 留存 model-io）**：

- 上线后「上一轮带步级建议」的轮首请求 13 例加权命中 83.1%、6 例低于 80%；对照（无步级建议）58 例 97.8%、1 例低于 80%。13 例里 11 例的未命中量约等于建议注入后新增的上下文、缓存读约等于注入时的上下文（2 例 qwen4-max 未出现）。这是与机制吻合的相关性，样本小且混有四种主模型，不当作因果证明。
- 桌面会话 sess_e6a6bd58（主 GLM-5.4）直接复现：下一轮首请求输入 213,062、缓存读 136,064、未命中 76,998（上一条正常请求未命中 444），第二条请求恢复 97.4%。缓存读与第二次注入那条请求的输入（136,129）只差 65 token，即建议附件本身。按 Coding Plan 系数（未命中 4.6、缓存 1.1）多花约 27 积分，约为上一轮总花费（约 734 积分）的 3.7%。第一次注入未造成断点，原因未查清。
- 日均主命中率上线前后持平（12-01~04 为 97.4–98.5%，12-05~07 为 96.8–97.7%）：按 token 算占比小（两天约 47 万未命中 token，占主输入 0.08%），按积分看被影响的轮次约 +4%，且随轮长增长。

**修复**：`step.ts` 改走官方 `persistAnnouncements`（先落库为隐藏提醒，再 `commitTurnRequestEntries` 进历史与本次请求），与工具级 Hook 上下文、Stop 续跑理由同一条通道；不新增官方接缝。落库失败时既不进请求也不进历史，由接缝的 try/catch 记 warn。

**对顾问侧缓存**：顾问只读历史、不读轮内请求列表；建议在注入时追加到历史末尾，之后字节不变，前缀只在尾部增长。现状类比：工具级判词与 Stop 建议本就落历史，桌面会话 14 次咨询从第 2 次起顾问请求里都带着它们，快判热身后 9 次命中 81.9–95.2%（中位 87.6%）。

**A/B（源码构建 CLI 的 headless；主模型 deepseek-flash、顾问 MiniMax-M4；临时目录只读任务；第 1、2 轮各读 12 个文件触发第 10 步的周期快判，第 4 轮不到 10 步不触发；轮间隔 20–40 秒）**：

| 轮首请求 | 上一轮有步级建议 | 对照臂（未改构建）未命中（命中） | 修复臂未命中（命中） |
| -------- | ---------------- | -------------------------------- | -------------------- |
| 第 2 轮  | 有               | 4,112（93.0%）                   | 309（99.5%）         |
| 第 3 轮  | 有               | 3,025（95.8%）                   | 205（99.7%）         |
| 第 4 轮  | 无               | 154（99.8%）                     | 173（99.8%）         |
| 第 5 轮  | 无               | 232（99.7%）                     | 153（99.8%）         |

- 对照臂 sess_3fb83521 的两次轮首，缓存读分别停在 54,656 与 69,632，即上一轮注入建议时的上下文位置。
- 修复臂 sess_5992b91d：库里新增 2 条隐藏提醒记录（`synthetic`、`visibility: model-only`），对照臂 0 条；model-io 里第 1 轮注入的建议附件在后续各轮首请求中仍在消息下标 32，第 2 轮注入的在 63，前缀跨轮不变。

顾问侧逐序对比（命中）：

| 序  | 档   | 对照臂 | 修复臂 |
| --- | ---- | ------ | ------ |
| 1   | 快判 | 4.5%   | 26.4%  |
| 2   | 快判 | 47.1%  | 47.6%  |
| 3   | 深审 | 3.9%   | 22.1%  |
| 4   | 深审 | 51.7%  | 51.8%  |
| 5   | 深审 | 95.6%  | 96.2%  |
| 6   | 深审 | 98.7%  | 98.6%  |
| 7   | 深审 | 99.1%  | 98.1%  |

修复臂前几次更高，原因未核实（两臂内容相同、修复臂后跑，可能与顾问服务端缓存有关，未验证）；第 6、7 次低 0.1 和 1.0 个百分点，两臂历史并不逐字相同，属逐条差异。结论：顾问侧没有骤降。对照臂的 model-io 日志在取数时已不在 `rollout/` 目录（原因未核实），「未落历史」只有库里 0 条隐藏提醒记录这一条证据。

**门禁（2026-12-07）**：

| 命令                                                                                              | 结果                                                                                                                            |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @zcode/core exec vitest run tests/advisor-*.test.ts`（`ZCODE_STORAGE_DIR` 隔离）   | 5 文件 127 例通过；原「不写历史」一例改为「历史与请求同一条并已落库」，新增「落库失败不留半条」                                 |
| 官方轮询相关（`runtime-tool-loop` 与 turn-loop / turn-stop / context-refresh / tool-result 过滤） | `runtime-tool-loop.test.ts` 178 过 / 4 败，4 败与 Windows 既有基线同名（路径分隔符与 rewind 断言）；其余 4 文件通过             |
| `custom/tests/advisor-*.test.mjs`                                                                 | 35 例通过                                                                                                                       |
| `pnpm --filter @zcode/core typecheck`、`pnpm typecheck`                                           | 均 exit 0                                                                                                                       |
| `pnpm --filter @zcode/core lint`                                                                  | 0 error / 8 条既有警告；改动的测试文件单独 oxlint 0/0                                                                           |
| `pnpm lint`                                                                                       | **exit 1**：540 error / 67,663 warning，全部来自 17 棵 `dist.bak-20261206-120309` 备份树；排除备份树后 0 error / 537 条既有告警 |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed`                              | **exit 1**：8174 条，全部来自备份树，与改动前基线同数；无一条落在本次文件                                                       |
| `pnpm exec oxfmt --check docs/custom/advisor.md`、`pnpm docs:stale-phrases:check`                 | 通过                                                                                                                            |
| `node scripts/check-workspace-freshness.mjs`                                                      | **未通过（环境）**：`git fetch origin` 连不上 GitHub；本地相对 `origin/main` 跟踪引用领先 21 / 落后 0                           |

**未做**：未提交、未打包，安装版仍是旧行为，下次打包后生效；A/B 的主模型是 headless 默认的 deepseek-flash，不是用户日常主模型，上下文只有 3–7 万 token，单次损失量级小，机制与桌面会话 GLM-5.4 的 77k 未命中一致。
