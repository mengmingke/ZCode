# 内置桌宠 Overlay（pet-overlay）

## 背景与目标

桌宠从「插件外挂」形态升级为「内置」：装完贼Code 即可使用 GLM 小狐娘，无需另装适配器、跑部署脚本或安装 ffmpeg。overlay 透明窗口复用 ZCode 自身 Electron（不引入第二个 GUI Electron、不联网下载），dsh-pet host 以纯 Node 子进程运行。仅内置 GLM 小狐娘；蓝毛小女仆为备选，需用户按指引自行安装素材包。

## 产品规则

- 内置默认角色为 GLM 小狐娘（`glm-fox`），素材随包发布，首次启动自动部署到独立数据目录。
- 角色选择**排他**：同一时间桌面只显示选中的一只；切换角色即把选中设可见、其余隐藏。
- 蓝毛小女仆（`main`）为备选：未安装其素材包时在选择器中置灰并给出安装指引；安装后可选。
- 余额功能停用（`balanceEnabled: false`）；内置 fox 不启用 AI 碎碎念/对话。
- 内置形态**不提供人设与碎碎念设置**（2026-12-06）：桌宠没有 AI 对话能力，`whisperPrompt` / `whisperEnabled` 从设置页与协议中移除，模板不再带人设并关闭碎碎念（r9 / r10）；host 配置里已有的这两个字段按未公开字段原样保留。
- 内置形态**隐藏「打开网站 / 查看余额 / 碎碎念 / 对话」与「显示位置」子菜单**（2026-12-06）：AI SDK 是 stub、没有模型也没有 DSH 账号，碎碎念与对话必然返回 `provider-missing`，余额无可查，网站入口与贼Code 无关；「显示位置」子菜单改的是 host `display`（仅网页 / 仅桌面 / 两者 / 都不），内置形态没有网页端，「都不」还会让桌宠直接消失，而设置页的「显示位置」已经是应用内 / 桌面两种模式。裁剪只在包内 vendored 渲染端做（`patchTrimBuiltinMenu`），独立插件形态受零侵入约束保持上游菜单原样。
- 官方构建、Web、手机远控无此能力（`ZCODE_CUSTOM_BUILD` 门控）。
- 显示位置可切换（2026-12-06 新增，2026-12-06 合并）：设置页「显示位置」提供**应用内**与**桌面**两种模式，不再单列开关，也不暴露 host 的 `display`（桌面 / 网页 / 桌面和网页 / 隐藏）。
  - **桌面**：现状——全局置顶透明窗，压在所有软件之上。
  - **应用内**：overlay 窗改为 ZCode 应用窗口的**附属窗**（owned window），取消全局置顶，桌面几何换成该窗口内容区，宠物只在 ZCode 窗口内活动，不再压在其他软件或桌面上。
- 显示位置是 ZCode 侧状态，**不写进 dsh-pet 配置**（host 不认识该字段）：由 `pet-overlay` 独占，持久化在 `<pet-home>/zcode-pet-overlay.json`（线形仍为 `{ appOnly }`，`true` = 应用内）；设置页经 `pet-settings` 契约命令读写，切换立即生效并落盘。
- 设置页不再编辑 host 的 `display`：表单保存时把选中的角色归一为 `desktop`（其余角色由 `pet-settings` 的排他逻辑隐藏），既保住「选中哪只显示哪只」，也避免渲染端按 `display` 过滤后桌宠窗里没有宠物。

## 状态所有者与接口

```text
pet-overlay 模块（adapters 层，唯一所有者）
  ├─ host 子进程生命周期：spawn / 就绪轮询 / shutdown（owns 子进程句柄与端口/令牌）
  ├─ 首启部署：resources/tools/pet-runtime/fox → DSH_HOME（幂等，按版本标记）
  ├─ overlay BrowserWindow：建窗 / 销毁 /  bounds 跟随（owns 窗口句柄）
  ├─ dsh-pet-bridge:// 协议代理：renderer fetch → 主进程 → 子进程 HTTP（带 token）
  ├─ 活跃角色状态：owns activeCharacter；pet-settings 通过契约命令切换
  └─ 显示位置：owns appOnly（桌面 / 应用内）+ 持久化 + 运行期重建窗口
```

- 应用内模式依附哪个窗口：main 接缝给出**候选列表**（`resolveAppWindows`，取 `getMainApplicationWindows()`），本模块用 `pickAppWindow`（`app-window.ts`）挑——排除已销毁窗口与**自己的 overlay 窗**，优先可见、未最小化、非模态的窗口，否则退到第一个存活候选；建窗时解析一次并同时用于父窗口与事件绑定，不再建窗后重新解析。

- 数据目录隔离：host 子进程用独立 `DSH_HOME`（app userData 下），避免与外部插件版 dsh-pet 冲突。
- host 以 `ELECTRON_RUN_AS_NODE=1` + `DSH_PET_NO_DESKTOP=1` 启动，永不拉自带 helper/下载 Electron。
- 工作状态联动复用 host 现成 `POST/DELETE /dsh-pet-7340/work-status`；会话事件桥接沿用独立插件同源 hook（见下节）。
-  renderer（dsh-pet `runtime/electron-helper` 五件套 + preload）原样复用，`bridge=1`、`scale=1`，经 `dsh-pet-bridge://` 取配置/状态/素材。

## 工作状态联动（builtin-hook）

内置 host 的数据目录隔离在 `<userData>/pet-home`，独立插件 hook 默认按 `~/.dsh` 寻址——不接线则小狐娘永远待机。接线分两段，hook 逻辑本身零改动（与独立插件 `glm-fox-pet/builtin-hook` 同源，插件侧为源、仓库 `custom/pet/glm-fox/hook-plugin/` 为镜像）：

```text
main 模块作用域（userData 已定型）：process.env.DSH_HOME = <userData>/pet-home
  → buildHostProcessEnv 全量透传 → Host utility → sanitizeZCodeRuntimeEnv（保留 DSH_HOME）
  → Agent CLI → hook 子进程 → 读 pet-home/dsh-pet/standalone-runtime.json → POST /work-status
pet-overlay.start()：把包内 tools/pet-runtime/hook-plugin 幂等注册进 ~/.zcode/cli/config.json
  的 plugins.dirs（CLI 内联插件默认启用）；清理指向已不存在旧安装路径的同名条目
```

- 事件→状态映射沿用插件：UserPromptSubmit→thinking、PreToolUse→working（AskUserQuestion→waiting）、PermissionRequest→waiting、PostToolUse→result、PostToolUseFailure→error、Stop→success；终态 60s 后自清除。
- `pet-settings` 注册同样按 `process.env.DSH_HOME` 定位运行文件，设值后设置页自动对齐内置 host。
- 终端独立 CLI 不继承该 env，外部插件版仍指向 `~/.dsh`，两形态互不干扰；已装独立插件的机器上两个 hook 重复 POST 相同状态，幂等无害。
- CLI 配置损坏时注册函数不覆盖（避免丢用户设置），仅日志暴露。

## 无缝循环（待机接缝不闪烁）

现象：待机循环在尾帧→首帧处闪一下。用 dev 宿主（见下节）直连透明窗逐帧截图，量出三个叠加的原因，分别修：

| 原因 | 证据 | 修法 | 归属 |
| --- | --- | --- | --- |
| 素材不闭环：片源首帧偏暗、尾首不闭合 | `待机呼吸` 整片 97 帧循环，尾首差是片内相邻帧的 2.7 倍、亮度整体跳 1.4 级（源片 4.9 级） | 循环类素材只保留一个完整周期：`custom/pet/glm-fox/install-glm-fox.mjs` 的 `loop: [起始帧, 帧数]`，转码先 `trim` 再缩放 | 插件先行（SPEC §2.2-6），仓库镜像 |
| 换缓冲吃 180ms opacity 交叉淡化 | 两层同画面做 source-over，合成不透明度最低 0.75；实测接缝处 0.70，持续约 120ms | `prepare-pet-runtime.mjs` 的 `patchSeamlessReplay`：目标与前台视频同源时原地 `seek(0)+play`，不换缓冲 | 仅内置（插件受零侵入约束） |
| `turn` 池复用 `待机呼吸` | `handleEnded` 见 turn 池里的动画播完就翻朝向 → 每段待机播完镜像一次，再经交叉淡化叠成重影 | 先用模板 `turn: []` + `animationWeights.turn = 0` 止血；2026-12-04 `d1 东张西望` 到位后改为 `turn: ["东张西望"]` + 权重 5（真正的转向片段：单次播放，播完才翻朝向） | 插件先行，仓库镜像 |

换片（待机 ↔ 小动作）的交叉淡化本身也有同样的透明度下陷（实测中位 0.752、最低 0.625）：`patchCrossfadeBlend` 给 `video.pet-video` 加 `mix-blend-mode: plus-lighter`（预乘 alpha 的加法混合，两层不透明度互补时恰为加权平均），`.pet-stage` 加 `isolation: isolate` 把混合限制在舞台内（气泡、提示是舞台的兄弟节点、画在它下方，不加隔离会被视频加亮）。修后换片最低不透明度 0.995。

两处渲染端补丁都用「定位字符串恰好出现一次」的替换实现，上游升级后定位不到即打包失败；`custom/tests/pet-runtime-patch.test.mjs` 对 dsh-pet 原始文件验证补丁可打、可解析，并用假视频元素跑 `switchTo` 的三条路径（同片重播 / 换片 / 被顶掉的加载晚到不抢前台）。

帧节奏的边界：原地 seek 的帧间隔分布与 Chromium 原生 `loop` 同级（中位 42ms；回绕处尾帧被引擎缩短到 1–20ms、回绕后有一帧晚到约 35ms），延迟 seek、预载双缓冲瞬切都量过，没有更好，属引擎循环 VP9 的固有行为，不再加复杂度。

循环素材的闭环窗口用 `node custom/pet/glm-fox/loop-window.mjs scan <源 webm>` 对起点和长度二维扫描取最优，验收线 `ratio < 2 且 |signed| < 0.5`，`check <webm>` 自检。当前窗口与比值：

| 素材 | 窗口 | 时长 | 部署版比值 |
| --- | --- | --- | --- |
| 待机呼吸 | 帧 31–79 | 2.04s | 0.59 |
| 思考 | 帧 48–96 | 2.04s | 1.61 |
| 忙碌 | 帧 70–142 | 2.92s | 0.56 |
| 等待 | 帧 42–96 | 2.29s | 0.47 |
| 奔跑 | 帧 67–118 | 2.17s | 0.16 |
| 碎碎念 | 帧 61–113 | 2.21s | 0.44 |

`忙碌` 是 2026-12-04 用 meggy2 重做的版本（1080p/25fps；首帧还合着笔记本，窗口取翻开写字之后的一段，窗口外有角落杂讯闪现）。`等待`/`完成`/`拖拽悬空` 同日换成 sed2 V3（等待：窗口 [42..96] 比 v1 长 45%；完成 6.04s，首末 closureRatio 0.8；拖拽悬空 6.04s 全片悬空姿态，单次播放停末帧不裁窗口）。meggy2 的绿幕不稳定：这三条的 meggy2 V2/V3（含收紧背景提示词的 V3 重试，a4 脏帧 29/154、a5 脏帧 134/154）背景会变成灰雾矩形贴图、无法稳定抠像，全部废弃未采用；收紧提示词只能减少不能根除。

2026-12-04 r7 批量补 14 个插槽动作（sed2-5-flash 720p/24fps 逐条验收）：点击池 +6（开心跃动 8s、害羞惊讶 8s、傲娇生气 8s、被摸头 5s、屈膝礼 5s、求关注 6s）、小动作池 +5（打哈欠 5s、伸懒腰 6s、玩尾巴 6s、理耳朵 5s、哼歌摇摆 6s）、奔跑（moves，右侧朝向 hflip，裁 [67..118] 2.17s 循环窗口）、甩飞（drag 第二候选，6.04s 前倾飞行停末帧）、碎碎念（whisper，裁 [61..113] 2.21s 循环窗口）。once 类靠「结尾回到与第一帧完全一致姿势」的闭合提示词（closureRatio 0.6–1.7），时长按动作内容 5–8 秒。例外两点：「求关注」中段向前凑近镜头是动作语义，允许；「被摸头」素材为「撒娇」语义——动作名带「摸头」时模型会画出一只人手（v1/v2 废弃归档），改名后消失。

2026-12-04 r8 部署滤镜重写：**首帧归一化 + 边缘羽化**。此前每条素材各自按整片 bbox 裁切缩放，大动作片（跳跃/前凑/回头）里的站立帧会偏小偏移，动作切换时位置/大小跳变（实测：玩尾巴中心X 偏 +28px、完成首帧身高矮 16%）。现在按「首个部署帧的角色框」计算每条的缩放与贴位（once 用第 0 帧、循环片用窗口首帧），所有动作进入时角色同位同大小；跳类动作加「贴基线装画布」上限（缩放系数取 `min(目标身高/首帧身高, 325/脚底行)`，头顶腾空余量不裁，完成/开心跃动身高 272/280 略小于主流 294–298，换头顶不裁）。部署链末尾做 alpha 高斯羽化（σ=0.9），轮廓带 1–2px 柔和过渡，消掉硬抠图的贴纸感；plus-lighter 混合下羽化边缘无亮度台阶。渲染端换片淡化 180ms→260ms（plus-lighter 无下陷混合保持不变）。归一化复测：28 条进入帧中心X 319–321、脚底 325–327、身高 296–298（两条跳类 272/280）。

2026-12-06 拖拽交互修复：`拖拽悬空` 改循环窗口 [44..132]（89 帧 3.71s，ratio 0.53 / signed -0.14；此前 6.04s 全片单次播放停末帧，用户反馈拖住不动时动画播完定格，且 drag 池随机二选一时约 50% 概率抽到侧身「甩飞」）。`甩飞`（c9，前倾飞行朝左）经用户否决移出 drag 池，文件保留备用；配置三处（仓库/插件模板、装机 live 配置）同步改为仅 `拖拽悬空`。渲染端配套 patchDragLoop（sprite.js handleEnded 拖拽分支：仍在拖拽中即原地重播同一拖拽片，配合 patchSeamlessReplay 无缝接续；并把入口「按着指针即 return」守卫对拖拽片放行——该守卫是定格末帧的直接根因）；装机版 runtime 无此补丁，行为仍为「播完停末帧→回 idle」，随下次打包更新。dev 宿主 CDP 探针实测通过（按住 >7s，循环重播两圈无缝，2026-12-06）。

2026-12-06 入睡链接线（patchSleepChain，内置专属）：d7 入睡 → d8 沉睡 → 交互唤醒 d9 惊醒 → 回随机链。配置 `animations.sleep`（`after` 闲置秒数 / `enter` / `loop` / `wake`，模板默认 120s）驱动 awake→armed→falling→asleep 状态机：闲置计时器（3s 粒度）在无拖拽/无冻结/无菜单/无工作状态时 arm，**idle 播完时**不掷骰改入睡（不会打断正在播的动作）；入睡片 ended 接沉睡（once 播完→ended→**换缓冲交叉淡化重播**：置位 `crossfadeSeam` 绕过同片原地重播分支，走 260ms plus-lighter 双层互融——两层不同画面=加权平均、不透明像素不下陷，消掉原生 `el.loop` 首尾硬切的轻微抖动，2026-12-06 用户反馈后改定）；睡着/入睡中任意**左键**按下先唤醒（播惊醒 once 后落回随机链，本次拖拽/点击/长按语义让位；右键菜单不打断）。配置未配 `sleep` 字段时整套不启用（独立插件零侵入）；`deployRevision` 提至 r11。素材侧：d7/d8/d9 由 d789 连续母片（sed2 15s）本地裁切（见 SPEC §3.3），沉睡循环窗 [0,160] 6.67s 部署版 ratio 0.84。dev 宿主端到端实测通过（真实闲置 120s 自动入睡、左键唤醒播惊醒后回随机链，2026-12-06）。边界补测同日通过：睡眠中宿主推 workStatus 正常接管（思考 loop）、随后左键照常唤醒播惊醒、清终态后可再次入睡、armed 期间开菜单不入睡（entry 处补 `menuOpen` 守卫）。已知边界：宿主在睡眠中推 workStatus 会照常接管动画（sleepState 需下次交互复位；**顶替后点击不会再误播惊醒**——唤醒守卫校验睡姿在台上才播，且 events.js 顶替路径已补 `this.anim` 同步补丁 patchWorkAnimSync，上游直接 switchTo 不更新 this.anim 的怪癖会让「避开当前动画」比较一并失真）；沉睡改为 once 重播后，第三方占用锁（frozen）冻结期间沉睡片会定格在末帧（上游冻结语义本就是「停住」，解冻流程恢复，未特判）。

`custom/tests/pet-loop-seam.test.mjs` 对随包的四个文件做同一检查（需 ffmpeg）。

## 免打包验证（dev 宿主）

打一轮安装包要 8–10 分钟，桌宠的渲染端 / host / 素材改动不必走这条路：

```sh
node custom/tools/pet-overlay-dev.mjs [--cdp <port>] [--exit-after <ms>] [--app-only]
```

- 用仓库自带的 Electron 直接加载**真实的** `pet-overlay` 模块源码（esbuild 现场打包），运行时目录走 `petRuntimeDir()` 的开发态回落 `packages/desktop/bundled-tools/<key>/pet-runtime`。
- 与已装的 ZCode 完全隔离、可并存：独立 userData（`node_modules/.cache/zcode-pet-dev/`，pet-home 落在里面）、独立 `ZCODE_HOME`（builtin-hook 注册不写 `~/.zcode`）。首次运行把 dev 小狐娘放到左下角并改名，避免与已装实例叠在一起。
- 每次启动都重置部署标记：素材与配置以 `bundled-tools` 里的最新产物为准（已装实例靠 `deployRevision` 递增才会重部署）。
- Ctrl+C 结束（连 host 子进程一起收）；`--exit-after` 供脚本化冒烟；`--cdp` 开远程调试端口，可直连渲染页做测量 / 截图（接缝的三组数据就是这样量的）。
- `--app-only`（2026-12-06 新增）：起一个普通窗口冒充 ZCode 应用窗口并把「显示位置」切到应用内，启动后打印 overlay 窗的 `parentId` / `alwaysOnTop` / `visible` / bounds——应用内模式应满足「有 parent + 非全局置顶 + 可见」，桌面模式相反。dev 每次启动都会重置显示位置文件，两种起点可稳定复现。

各类改动的验证路径：

| 改了什么 | 怎么看效果 |
| --- | --- |
| fox 素材、配置模板 | `pnpm --filter @zcode/desktop prepare:pet-runtime`（约 2s）→ 起 dev 宿主；要让已装实例生效，重部署（递增 `deployRevision`）或直接把文件拷进 `<userData>/pet-home/dsh-pet/` 后重启 App |
| 渲染端 / host（dsh-pet 补丁） | 同上，看 `bundled-tools/.../pet-runtime/runtime/electron-helper` 的产物；已装实例要装新包 |
| `pet-overlay` 主进程模块（index.ts 等） | 不用打包：改完直接起 dev 宿主就是新代码 |
| 设置页 / 官方代码接缝 | 需要重新构建桌面端 |

打包耗时（2026-12-02 实测一轮全量）：`prepare:runtime-assets` 约 100s、vite build 约 14s、electron-builder 打包约 90s、afterPack 清 sourcemap 约 91s、NSIS 压缩约 120s。此前 `prepare:runtime-assets` 会被 `pnpm build` 重复执行一遍，`bundle.mjs` 已改为 prepare 之后直接走 `build:no-runtime-assets`，省约 95s。

## 事件顺序与边界

```text
app ready → 部署 fox 素材（幂等）→ 注册 builtin-hook 进 plugins.dirs（幂等）→ spawn host → 轮询 /config 就绪
          → 建 overlay 窗（loadFile renderer, bridge=1）→ ready-to-show → showInactive
会话事件 → CLI hook（DSH_HOME 寻址内置 host）→ POST /work-status → renderer 动画
角色切换命令 → 写 host 配置（选中 desktop / 其余 none）→ 重建/重定向 overlay 窗
app 退出 → shutdown host（POST /shutdown 带 token）→ 销毁窗口
主窗口 move/resize/maximize → 按内容区原点差平移 overlay 窗 + 推 pet:displays（渲染端 relayout 重新夹取并重发 bounds）
主窗口 minimize/hide/关闭 → 隐藏 overlay 窗；restore/show → showInactive
显示位置切换命令 → 写 zcode-pet-overlay.json → 解绑旧应用窗口 → 销毁并重建 overlay 窗（重建后按新模式取几何）
```

- 幂等键：部署按 fox 素材版本标记（当前 `0.3.8:r8`：r2 修复丢失 animations；r3 修复 events.balance 复用 idle 动画杀死随机链；r4 循环素材裁闭环窗口 + turn 池留空；r5 `忙碌` 换成重做版 + `东张西望` 入 turn 池、权重恢复 5；r6 `等待/完成/拖拽悬空` 换 sed2 V3；r7 批量补 14 个插槽动作入池；r8 首帧归一化 + 边缘羽化 + 换片淡化 260ms），重复启动不重复写；重部署整文件覆盖时保留用户在设置页改过的 `name/size/position/display/fixedEnabled/workStatusEnabled`（`fox-config.ts`），其余以模板为准。
- 随机动作链约束：渲染端 `handleEnded` 先查 `isEventAnim`（当前动画名在 `events.*` 任一池即命中，进事件分支重播 idle 并 return），所以 **idle/turn/drag/clicks 的动画名绝不能出现在 events 池**——r2 模板把 `待机呼吸` 填进 `events.balance` 占位，随机链 `playIdle` 永远不可达，表现为死待机（r3 修复，`custom/tests/pet-fox-config.test.mjs` 有互斥断言）。掷骰权重默认 `{idle:10, turn:5, move:5}`，小动作分类 weight 80；fox 模板 turn 权重 5（r5 起，池里是真正的转向片段 `东张西望`；r4 因没有转向片段曾设 0，见「无缝循环」）。
- stale 防护：子进程就绪轮询有超时；窗口 bounds 上报与「上次请求值」去重（不回读比较）。
- 桌面专属：overlay 与 host 仅桌面本机；远程/手机无此路径。

## 打包

- `prepare-pet-runtime.mjs` 组装 `bundled-tools/<key>/pet-runtime/`：dsh-pet `lib/standalone.js`+`runtime/electron-helper`+`assets`（剔除蓝毛 webm）、fox webm+配置、`hook-plugin`（工作状态 hook 内联插件）、真实 `zod`/`@electron/get`、openai/anthropic 轻量 stub、四处补丁（`DSH_PET_NO_DESKTOP` 守卫、`sprite.js` 同片重播、`index.html` plus-lighter 淡化、`sprite.js` 内置菜单裁剪 `patchTrimBuiltinMenu`：隐藏打开网站 / 查看余额 / 碎碎念 / 对话与显示位置子菜单）。
- `electron-builder.config.js` extraResources 映射到 `tools/pet-runtime`（node_modules 单独映射，照 cua-helper）。
- 不新增 package.json 依赖。

## 验收

| 场景 | 预期 |
| --- | --- |
| 全新安装贼Code，首次启动 | fox 自动部署并显示，无需任何额外安装/下载 |
| 设置页切换角色 | 仅显示选中角色，另一只隐藏（不再两只同显） |
| 选择未安装素材的蓝毛小女仆 | 置灰 + 安装指引；安装后可选 |
| 点击/拖拽/行走/工作状态 | 动画与联动正常，透明窗无黑边/遮挡丢画 |
| agent 思考/工具调用/提问/完成 | 小狐娘依次切 思考/忙碌/等待/完成 动画，终态 60s 后回待机 |
| 待机循环、思考/忙碌/等待的原生循环 | 接缝处无透明度下陷、无亮度台阶、朝向不变（只有转向片段播完才翻；dev 宿主 + CDP 截图实测：接缝最低不透明度 ≥ 0.99） |
| 待机随机链抽到 turn | 播一遍 `东张西望`（约 4.2s）后翻朝向，再接回随机链；不再每段待机都翻转 |
| 随机小动作换片 | 交叉淡化全程不透明（最低 0.995），无半透明闪烁 |
| app 退出 | host 子进程随之关闭，无残留 |
| 设置页把「显示位置」切到应用内 | 桌宠只出现在 ZCode 窗口内；切到其他软件或看桌面时不再压在它们上面；切换立即生效，无需重启 |
| 应用内模式下移动 / 缩放 / 最大化 ZCode 窗口 | 桌宠跟随窗口移动，位置按窗口内容区重新夹取，不越出窗口 |
| 应用内模式下最小化 / 隐藏 ZCode 窗口 | overlay 窗同步隐藏；恢复后重新显示 |
| 应用内模式下拖拽 / 点击 / 抛掷 | 仍在窗口内生效，抛掷不飞出窗口边界 |
| 设置页把「显示位置」切回桌面 | 恢复全局置顶的桌面模式 |
| 候选里含 overlay 自己的窗口（多窗口 / 刚建窗） | 仍依附真正的应用窗口，宠物可见，不出现「父窗口正确但宠物不显示」 |
| 设置页改名称 / 物理 / 字体 / 锁定当前屏幕 / 系统通知 | 保存后 host 配置生效，重新读取回显新值 |
| 设置页找不到「人设」与「碎碎念」入口 | 协议与界面都不再暴露 `whisperPrompt` / `whisperEnabled`；host 配置里已有的这两个字段不被覆盖 |
| 内置形态右键菜单 | 只有「回到初始位置 / 重载配置 / 动作 / 更多」；没有「打开网站 / 查看余额 / 碎碎念 / 对话」与「显示位置」子菜单，Ctrl+点击也不再打开外链 |
| 安装包体积 | 增量约 +20MB（audit-bundle-size） |

## 风险

- **Windows 透明窗渲染**：dsh-pet 原靠进程级 `disableHardwareAcceleration`/`force-device-scale-factor=1` 规避黑边/DPI 问题；内置后不动 ZCode 全局开关，`scale=1`。须实机验证透明窗质量，必要时窗口级缓解或回退评估。
- **vendored bundle 补丁**：`DSH_PET_NO_DESKTOP` 守卫为最小一处；若字符串定位不稳，回退「代理层改写 /config display」零补丁方案。同片重播、plus-lighter 与内置菜单裁剪同理，定位不到即打包失败；plus-lighter 让视频层多一道合成混合，dev 宿主（与安装包同一 Electron）实测正常，个别显卡驱动若出现闪烁可单独去掉 `patchCrossfadeBlend`（代价仅是换片恢复透明度下陷，循环接缝不受影响）。菜单裁剪另有一层兜底：主进程 `pet:open-site` 已停用，补丁失效也不会从桌宠里弹出外链。

- **附属窗层级**：Windows 上 owned window 始终在 owner 之上、但会被其它应用窗口遮住（这正是应用内模式要的效果）；macOS / Linux 的 owner 语义不同，应用内模式在这些平台只保证「取消全局置顶 + 限制在应用窗口内容区」。多窗口时按 `pickAppWindow` 取可见、未最小化、非模态的候选，不随焦点窗口切换；候选窗口增删或显隐变化时重建 overlay 窗。
- **候选顺序不是创建顺序**：`BrowserWindow.getAllWindows()` 在本机 Electron 44 实测返回最新创建的窗口在前（`[overlay, app]`）。应用内模式若直接取候选第一个，建窗后再解析一次会拿到 overlay 自己：`appWindow` 指向自己 → `isVisible()` 恒为 false → `showIfAllowed` 永不 show，且指针轮询里「解析到的 id === 已挂载 id」不会触发重建，于是死锁在「父窗口正确但宠物完全不可见」。修复即 `pickAppWindow` 排除自身 + 建窗时只解析一次（`custom/tests/pet-overlay-app-window.test.mjs` 覆盖）。
- **应用内模式与 dsh-pet 几何**：渲染端把应用窗口内容区当成唯一一块「屏幕」，漫游 / 抛掷 / 角落定位都按它算；窗口小于宠物时宠物会被夹进窗口但可能部分出窗，属预期。

## 蓝毛小女仆备选安装指引

内置仅 GLM 小狐娘。蓝毛小女仆（`main`）为备选，需用户自行安装其素材包与配置（不随包发布，约 53MB）：

1. 获取 `dsh-pet@0.3.8` 包内 `assets/webm/`（蓝毛小女仆全部动画）。
2. 复制到独立数据目录 `<userData>/pet-home/dsh-pet/main-animation/webm/`（内置 fox 已占用主角色位；备选建议经外部插件版 dsh-pet 的 `~/.dsh/dsh-pet/` 安装并在设置页选择）。
3. 在「设置 → 自定义 → 桌宠」选择蓝毛小女仆；选择排他，选中后小狐娘隐藏。

未安装素材时选择器中蓝毛小女仆不可用，界面给出本指引提示。
