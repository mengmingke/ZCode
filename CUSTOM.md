# 自定义分支开发规范

本仓库是 [zai-org/ZCode](https://github.com/zai-org/ZCode) 的自定义分支。本文是 `custom/*` 分支的开发规范。根目录 `AGENTS.md` 的规则继续适用，本文只补充与官方基线长期共存所需的约定。

## 1. 目标

自定义功能在官方基线上定期同步：冲突少，每次同步后都能验证它仍然生效。

## 2. 依据的仓库事实

- 官方仓每个版本是一条 squash 提交（`chore: sync ZCode source vX.Y.Z`），几天到两三周一发，大版本一次改动数千个文件。没法挑提交、没法二分，只能整版跟。
- 冲突量只取决于两件事：在官方文件里留了多少行，这些行落在多活跃的文件里。
- 架构门禁按内容识别上游原样文件（`scripts/architecture/upstream-snapshot.json`）并豁免，只检查我们动过的部分。
- `packages/`、`apps/` 下新增的源码文件必须属于已登记的托管模块（规则 `unmanaged-new-file`）。

## 3. 归层规则

每个需求从上往下匹配，停在能做到的最高一层。

| 层             | 做法                                                                                                                                                                                                                                 | 升级时           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| 1. 插件 / 扩展 | skill、斜杠命令、子 agent、hooks、MCP 工具用普通插件；会话内交互页用 UI Plugin；常驻代码、界面入口、侧栏视图、调用 App 能力用扩展进程（`docs/plugins/extension-host.md`）。源码放独立仓库，经本地 marketplace 或 `plugins.dirs` 安装 | 没有要合并的东西 |
| 2. 托管模块    | 插件表达不了、必须改源码时，代码放进自定义托管模块，只新增文件                                                                                                                                                                       | 零冲突           |
| 3. 接缝        | 模块接入官方代码所需的若干行，写在官方文件里                                                                                                                                                                                         | 唯一会冲突的地方 |

第 1 层的边界：插件 UI 与扩展进程只在桌面本地工作区生效；扩展进程只能用能力表里的能力，插槽只收数据。超出这些边界，或要改变官方代码的既有行为，才进第 2 层。

## 4. 代码落位

- 每个功能一个托管模块，放在它要集成的那个包的源码树里：`packages/<包>/src/custom/<模块>/`。
- 用仓库命令登记：`pnpm architecture:adopt <模块id> --root <目录> --layer <domain|app|adapters|ui>`。它会生成约定的 `module.ts`、`contract.ts`、`contract.example.ts`、`CONTRACT.md`，并从模块的实际 import 反推 `requires`。先把源码写好再登记，生成的 `requires` 才准确；`index.ts` 要自己写。
- `architecture:adopt` 会用 YAML 库把整个 `architecture-policy.yaml` 重写一遍（流式写法全变，约 500 行差异）。登记后先 `git diff architecture-policy.yaml` 核对，用 `git checkout` 还原文件，再按文件原有的写法把新增的模块块手工追加到 `modules` 末尾，块前一行注释带标记。`module.ts` 里的 `requires` 要与它一致。
- 不新建 `packages/*` 包。包内目录会被 workspace、tsconfig、lint、构建自动覆盖，不需要改根 `package.json`。
- 桌面 main/host 侧的模块照 `packages/desktop/src/app-control-navigation` 的先例：独立 tsconfig，并在相关 tsconfig 的 `references` 里加一行。
- 模块只通过公开入口依赖官方代码，不深 import 官方内部路径。
- 自定义功能的 spec 和文档放 `docs/custom/`；自定义的回归检查和工具放根目录 `custom/`。这两处只新增文件，不与官方路径冲突。
- 构建期专用的脚本（`.mjs`）不进 TS 托管模块，放在它服务的包的 `scripts/` 下，与官方的 `desktop-product-identity.mjs` 并列。该目录被架构门禁的 `scripts/` 规则豁免，不需要登记模块。

## 5. 接缝规则

- 官方文件里的改动压到最少，每一处都带标记注释，格式为 `[custom] <模块id>`，写在接缝行的上方或同一行末尾。
- 接缝的典型形态是一个 import 加一句调用，逻辑留在自定义模块里。编译期常量这类无法独立成模块的少量声明和条件，可以直接作为接缝。
- 接缝清单用一条命令得到，文档自身不计入：

  ```sh
  git grep -n "\[custom\]" -- . ':!CUSTOM.md' ':!docs/custom'
  ```

- 每条接缝登记到文末的接缝登记表。
- 接缝优先放在低频文件里。开源后 10 次同步中，`packages/shared/src/channels.ts`、`packages/services/src/node.ts`、`packages/ui/src/i18n/locales/zh-CN.ts` 被改了约 9 次，`packages/ui/src/hooks/useServices.tsx` 只有 2 次。
- 同一个功能在同一进程里尽量只留一条接缝，功能内的多处注册由模块自己完成。
- 改动上游近期引入、尚未纳入托管模块的文件（在 `scripts/architecture/upstream-snapshot.json` 的 `introduced` 名单里），会让它失去门禁对原样文件的豁免，报 `unmanaged-new-file`。处理方式是在 `architecture-policy.yaml` 的 `exceptions` 里登记一条豁免，`id` 行带标记；不要为此把整个目录纳入托管。
- 文案不写进官方语言文件，也不合并进 `localeMessages.ts`。自定义文案表放模块内，按当前语言取值，缺省回退英文。
- 有设置项的自定义功能统一放在设置页独立的「自定义」页签内，按功能分块。新增设置项只在自定义页签内注册和渲染，避免反复改动上游的官方设置分区。页签接入见 [自定义设置规格](docs/custom/custom-settings.md)。

## 6. 编码纪律

- 不重排、不重格式化官方文件；`pnpm fmt` 只对自己的文件跑。
- 不顺手重构、不改名、不移动官方符号。
- 不新增依赖。
- 不改 `architecture-policy.yaml` 的既有条目，不碰 `.architecture-baseline.json` 和 `scripts/architecture/upstream-snapshot.json`。
- 不改官方测试的断言来迁就自定义行为。自定义行为做成"默认关闭"，让官方测试在未开启时保持原样；自定义功能的检查放 `custom/tests/`。
- 自定义功能在官方代码里的入口统一用编译期常量 `ZCODE_CUSTOM_BUILD`（`packages/shared/src/env.ts`）做开关，调用处写成 `ZCODE_CUSTOM_BUILD && <组件 />`。桌面构建注入 `true`；单测、web、CLI 等未注入的环境得到 `false`，入口被整段摇掉。
- 不新增 App 业务单测（仓库已退役）。
- 自定义的 spec 和文档放 `docs/custom/`，不写进官方文档。

## 7. 远程与分支

| 名称               | 指向                     | 用途                                                                            |
| ------------------ | ------------------------ | ------------------------------------------------------------------------------- |
| `origin`           | 官方仓                   | 只拉不推：取官方新版本和 tag。仓库脚本把 `origin/` 下的分支当默认基线，不要改名 |
| `mine`             | 自定义 fork              | 只推：备份、换机器、代码评审                                                    |
| `custom/main`      | 跟踪 `mine/custom/main`  | 长期集成分支：官方基线 + 全部自定义提交                                         |
| `custom/<feature>` | 跟踪 `mine` 上的同名分支 | 功能分支，短命，尽快合回 `custom/main`                                          |

仓库级配置（换机器或重新克隆后重设）：

```sh
git remote add mine https://github.com/mengmingke/ZCode.git
git config remote.pushDefault mine     # 不带远程名的 git push 一律进自定义 fork
git config push.autoSetupRemote true   # 新分支第一次 git push 自动建立跟踪
```

查看全部自定义改动：

```sh
git log --oneline origin/main..custom/main
git diff --stat origin/main...custom/main
```

## 8. 同步官方版本

每个官方版本发布后尽快同步。用 merge 不用 rebase：上游是 squash 提交，rebase 不会让历史更干净，只会让同一批冲突每次重放都重解一遍。

```sh
git switch custom/main
git fetch origin --tags
git merge origin/main                  # 或指定 tag
# 解冲突后执行第 9 节的门禁，全绿后：
git push
git tag custom-v<官方版本>+<序号>
git push mine custom-v<官方版本>+<序号>
```

推送前钩子（`.husky/pre-push`）有三条规则会拦住上面最后两步（2026-12-08 同步 v4.2.0 时逐条踩到），都按规则处理，不要用 `--no-verify`：

- 每个被推送的引用（标签先剥到 commit）必须等于当前 HEAD。标签不要和别的提交放进同一次 `git push`。
- 推新标签时远端还没有 SHA，工程测试的选择器会退回 `origin/staging`（公开仓库没有这个分支）而失败。推送时显式给基线，钩子照常完整运行：

  ```sh
  ZCODE_AFFECTED_TEST_BASE=<上一个已推送的提交> git push mine custom-v<官方版本>+<序号>
  ```

- `mine/main` 要跟着官方主干走时（可选），推送目标不是 `custom/main` 的 HEAD，要先有 `main` 的干净检出。主检出里可能有只在 `custom/*` 上被忽略的未跟踪文件（如根目录 `Temp/`），这时用独立工作树：

  ```sh
  git worktree add --detach <临时目录> main
  cd <临时目录>
  pnpm install --frozen-lockfile --ignore-scripts
  node node_modules/husky/bin.js     # 上一步跳过了 prepare；不生成 .husky/_ 推送时就没有钩子
  git push mine main
  cd - && git worktree remove --force <临时目录>
  ```

冲突的固定解法：

- `pnpm-lock.yaml`：取上游版本，重跑 `pnpm install` 生成，不手改。
- 接缝所在文件：取上游版本，对照合并前的接缝清单把接缝行贴回去，不把两边逻辑揉在一起。
- `architecture-policy.yaml`：保留双方追加的模块块。

## 9. 门禁与验证

每次同步后、以及每次合并功能前执行，全部通过才算完成：

```sh
node scripts/check-workspace-freshness.mjs
pnpm install
pnpm typecheck
pnpm lint
pnpm docs:stale-phrases:check
ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed
pnpm test:engineering:affected --base origin/main
TSX_TSCONFIG_PATH=packages/ui/tsconfig.json node --import tsx --test custom/tests/   # 自定义功能的回归检查
node custom/tools/preview-custom-ui.mjs   # 自定义界面的静态预览，生成页面后用浏览器打开
node custom/tools/pet-overlay-dev.mjs     # 内置桌宠的免打包 dev 宿主（可加 --exit-after 8000 做冒烟），见 docs/custom/pet-overlay.md
git grep -c "\[custom\]" -- . ':!CUSTOM.md' ':!docs/custom'   # 与接缝登记表逐文件核对
```

- `ARCHITECTURE_BASE=origin/main` 不可省略：不指定时检查范围只有未推送的提交，指定后才是全部自定义增量。
- `TSX_TSCONFIG_PATH` 不可省略：状态栏的视图是 TSX，回归检查用 SSR 直接渲染它；tsx 要读 `packages/ui/tsconfig.json` 才会用自动 JSX 运行时。
- 静态预览用仓库真实的 Tailwind 构建管线编译 `packages/ui/src/styles.css`，配一份仿照官方组件类名的页面，并把状态栏组件渲染成真实标记。它核对的是样式与渲染结果，代替不了打包实测；产物在 `node_modules/.cache/zcode-custom-preview/`，不入库。
- 行为改动先写 spec（`docs/custom/<功能>.md`），写明产品规则、状态所有者、接口和验收场景，再实现。
- 每个功能至少有一条可重复的运行时场景并实际执行；"合并没报冲突"不算验证，上游挪走注册逻辑时 git 能合并成功而功能已经失效。
- `pnpm test:engineering:affected` 选中整个工程套件时会按仓库规则跳过执行。这时直接运行覆盖了所改闸门的官方测试文件，并在 spec 的验证记录里写明。
- 推送时 `.husky/pre-push` 会自动执行 `pnpm verify:pre-push`；失败时查原因，不用 `--no-verify` 绕过。

## 10. 提交与版本标记

- 提交说明写清背景、设计意图和修改前后的行为；修 bug 时逐项写触发场景、根因证据、修复机制和回归验证。
- 版本标记命名为 `custom-v<官方版本>+<序号>`，对应"某个官方基线 + 自定义提交"。随安装包发布的发版标签改用版本号全文 `custom-v<官方版本>.xm.<N>`（如 `custom-v4.2.0.xm.1`，与安装包版本同名，见 `docs/custom/version-suffix.md`）；`+<序号>` 继续用于同步里程碑标记。
- 功能在 `custom/<feature>` 上开发，合回 `custom/main` 后再推送。

## 11. 构建与运行

- 自定义安装包必须用正式身份构建，不要设置 `ZCODE_PREVIEW_IDENTITY`。app id、运行时应用名和全部数据（`~/.zcode` 下的配置、插件、工作区，以及 Electron 用户数据目录）与官方版共用，同一时间只能运行其中一个。这是明确要求，不要为了并排安装改用 Preview 身份。
- 自定义构建的显示名是「贼Code」，用来与官方版区分；安装目录和主程序文件名保持官方值。规则见 `docs/custom/product-name.md`。
- 自定义构建不自动更新，也不执行强更，规则见 `docs/custom/no-auto-update.md`。构建时不要设置 `ZCODE_AUTO_UPDATE`；代码已保证即使设置了也不会启用更新器。
- 打安装包：`ZCODE_ENV=production pnpm bundle:desktop -- --os win --arch x64`。加 `--dry-run` 只打印命令。默认目标是 mac/arm64，在 Windows 上必须显式指定。
- 首次使用先初始化：`pnpm bootstrap`。Node 与 pnpm 版本以 `mise.toml` 为准。
- 没装 mise 时，`pnpm install` 和 `pnpm bootstrap` 之前手动导出 `mise.toml` `[env]` 里的变量（至少 `ELECTRON_MIRROR`），否则 Electron 会从 GitHub 下载。
- 在 Git Bash 里跑 `pnpm bootstrap` 会命中 MSYS 自带的 `tar`，它把 `G:/x.tgz` 当成"远程主机:文件"而失败。构建类命令先把 `C:\Windows\System32` 提到 PATH 最前，让 `tar` 解析到系统自带的 `tar.exe`。
- 日常开发用 `pnpm dev:desktop`（生产后端）或 `pnpm dev:desktop:test`（测试后端）。开发态默认用独立的 "ZCode Dev" 数据目录。

## 12. 接缝登记表

每新增一条接缝，在这里登记一行；同步官方版本后对照本表核对。

| 文件                                                                                                                                | 接缝                                                      | 用途                                                                                                              | 验证                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `AGENTS.md`                                                                                                                         | 文末"自定义分支"一节                                      | 让仓库内的会话自动读到本规范                                                                                      | 打开 `AGENTS.md` 可见                                                        |
| `packages/shared/src/env.ts`                                                                                                        | 声明两行、常量两段                                        | 定义 `ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED` 与自定义构建开关 `ZCODE_CUSTOM_BUILD`                                  | `custom/tests/no-auto-update.test.mjs`、`custom/tests/custom-build.test.mjs` |
| `packages/shared/src/index.ts`                                                                                                      | 导出两行                                                  | 从包入口暴露两个常量                                                                                              | 类型检查                                                                     |
| `packages/desktop/tsup.config.ts`                                                                                                   | `createSharedDefines()` 两行                              | main、host、preload 注入 define                                                                                   | `custom/tests/no-auto-update.test.mjs`、`custom/tests/custom-build.test.mjs` |
| `packages/desktop/vite.config.ts`                                                                                                   | define 两行；`plugins` 一项                               | renderer 注入 define；把主窗口标题换成自定义显示名                                                                | 同上两个测试文件、`custom/tests/product-name.test.mjs`                       |
| `packages/desktop/electron-builder.config.js`                                                                                       | import 两行；身份解析处一次调用；`win` 块一行；窗口图标映射、托盘图标映射、`extraFiles` 一块 | 打包配置用自定义显示名，主程序文件名保持官方值；2026-12-06 图标改映射自定义镜像资源，快捷方式图标落到安装目录根 | `custom/tests/product-name.test.mjs`                                         |
| `packages/desktop/build/installer.nsh`                                                                                               | 头部身份宏一块；`ZCodeRetargetShortcutIcon` 宏；`ZCodeRepairShortcutIfNeeded` 内图标源与 AUMID；`customInstall` 内首次安装图标改指向与 `DisplayIcon` | 2026-12-06：安装器注册键与 AUMID 隔离，快捷方式/卸载项图标与 exe 解耦，修掉并存时图标被覆盖成白色空白 | `custom/tests/product-name.test.mjs`                                         |
| `packages/desktop/src/main/index.ts`、`packages/desktop/src/main/desktopTray.ts`                                                     | 各一处开发态图标文件名（托盘另加 import 一行）           | 2026-12-06：窗口与托盘图标在开发态也读镜像资源，与打包态一致                                                  | `custom/tests/product-name.test.mjs`、类型检查                               |
| `packages/desktop/scripts/bundle.mjs`                                                                                               | import 一行；身份解析处一次调用；`main()` 内构建入口一处条件                 | 产物文件名、mac 应用名跟随显示名；prepare 之后不再经 `pnpm build` 重复跑 `prepare:runtime-assets`（省约 95s） | 同上；全量打包日志里 `prepare-runtime-assets` 计时只出现一组              |
| `packages/desktop/scripts/build-metadata.mjs`、`packages/desktop/scripts/custom-product-name.mjs` | import 一行；`collectBuildMetadata` 内 appVersion 拼接一处（后缀 `.xm.{N}`，N 在 custom-product-name.mjs 的 `CUSTOM_RELEASE_NUMBER`） | 自定义发版号 = 官方版本号 + `.xm.{N}`：exe 元数据/asar/产物文件名/About 同源生效，根 package.json 保持官方值 | `custom/tests/version-suffix.test.mjs` |
| `packages/ui/src/lib/settingsNavigation.ts`                                                                                         | 页签 ID、解析和构建开关                                   | 复用设置导航和最后打开页签                                                                                        | 自定义设置交互验收                                                           |
| `packages/ui/src/settings/settingsPageConfig.ts`                                                                                    | 注册桌面页签                                              | 自定义桌面构建显示一个导航项                                                                                      | 自定义设置交互验收                                                           |
| `packages/ui/src/SettingsPage.tsx`                                                                                                  | 文案与内容挂载                                            | 使用自定义模块的标题与分块                                                                                        | 自定义设置交互验收                                                           |
| `packages/shared/src/platform.ts`、`packages/shared/src/index.ts`                                                                   | 可选平台能力与公开契约                                    | 桌宠设置只走桌面平台接口；2026-12-06 增加全局字段（通知 / 锁定屏幕 / 物理 / 字体）与显示位置命令的导出 | 类型检查、桌宠回归检查                                                       |
| `packages/client/src/globals.d.ts`、`packages/desktop/src/preload/index.ts`、`packages/desktop/src/renderer/src/desktopPlatform.ts` | 预加载桥类型、专用 IPC、平台注入                          | 提供桌宠设置读写；2026-12-06 增加显示位置读写两个 IPC                                                                 | 自定义设置交互验收                                                           |
| `packages/desktop/src/main/desktopMainIpcPlatform.ts`、`packages/desktop/src/main/desktopWindowChrome.ts`                           | 注册桌宠 IPC 并复用窗口来源校验                           | 受信桌面顶层页面访问本机桌宠设置                                                                                  | 桌宠回归检查、自定义设置交互验收                                             |
| `packages/desktop/tsconfig.main.json`                                                                                               | 桌宠与 Windows Git 探测模块的 project references           | 主进程类型检查                                                                                                    | 类型检查                                                                     |
| `packages/desktop/src/main/index.ts`                                                                                                | import；ready 前 `registerPetOverlayProtocol` + `process.env.DSH_HOME = petHome()`；ready 后 `ensureWindowsGitBinaryEnv` + `createPetOverlay(logger, { resolveAppWindows })` + `bindPetOverlayScope(controller)` + `.start`；`prepareAppQuit` 内 `stop` | Windows 非 C 盘/无 PATH 自动探测 Git 注入 Host/CLI；内置桌宠 overlay 复用 App Electron：注册 bridge scheme、拉起 host 子进程与透明窗、退出关停；应用内模式的依附窗口由接缝给候选、模块自己排除 overlay 窗 | `custom/tests/windows-git-discovery.test.mjs`、`custom/tests/pet-overlay-app-window.test.mjs`、打包实机验收，见 `docs/custom/windows-git-discovery.md`、`docs/custom/pet-overlay.md` |
| `packages/desktop/electron-builder.config.js`、`packages/desktop/scripts/prepare-runtime-assets.mjs`、`packages/desktop/package.json` | extraResources 映射 `tools/pet-runtime`；挂 `prepare:pet-runtime` | 内置桌宠运行时与 GLM 小狐娘素材随包发布；`prepare-pet-runtime.mjs` 给 vendored 的 dsh-pet 渲染端打同片重播、plus-lighter、内置菜单裁剪（隐藏打开网站 / 查看余额 / 碎碎念 / 对话与显示位置子菜单）补丁                                                                            | 打包体积审计、`custom/tests/pet-runtime-patch.test.mjs`、`custom/tests/pet-loop-seam.test.mjs` |
| `packages/ui/src/styles.css`                                                                                                        | `@import` 一行                                            | 引入液态玻璃样式                                                                                                  | 静态预览                                                                     |
| `packages/desktop/src/renderer/src/main.tsx`                                                                                        | import 与初始化调用                                       | 渲染前应用液态玻璃和壁纸偏好                                                                                      | `custom/tests/liquid-glass-theme.test.mjs`、桌面运行时验收                   |
| `packages/ui/src/index.ts`                                                                                                          | 初始化入口导出                                            | 桌面 renderer 通过包入口接入液态玻璃                                                                              | 类型检查                                                                     |
| `packages/ui/src/v4/SessionPane.tsx`                                                                                                | import 三行；props 解构两行（`gitSummary`、`gitDirtyFileCount`；官方 v4.2.0 起不再解构，类型与调用方未变，2026-12-08 同步时加回）；`{composerNode}` 之后一段 JSX                | 在输入框下方同行挂载 Git 分支栏与模型状态栏                                                                        | `custom/tests/model-status-bar.test.mjs`、`custom/tests/composer-git-branch.test.mjs`、静态预览 |
| `packages/desktop/src/main/index.ts`                                                                                                | import 一行；`initAutoUpdater` 的 `enabled`；强更守卫两处 | 更新器永不启用；跳过强更                                                                                          | 打包实测，见 spec 的 C2                                                      |
| `packages/desktop/src/main/desktopApplicationMenu.ts`                                                                               | import 一行；两处条件                                     | 应用菜单不露出"检查更新"                                                                                          | 打包实测，见 spec 的 C3                                                      |
| `packages/desktop/src/main/desktopTray.ts`                                                                                          | import 一行；一处条件                                     | 托盘不露出"检查更新"                                                                                              | 打包实测，见 spec 的 C3                                                      |
| `packages/ui/src/lib/desktopUpdateMenu.ts`                                                                                          | import 一行；函数签名与返回值                             | 帮助菜单、标题栏菜单不露出"检查更新"                                                                              | `custom/tests/no-auto-update.test.mjs`                                       |
| `architecture-policy.yaml`                                                                                                          | `exceptions` 末尾一条豁免；`modules` 末尾八个模块块       | 豁免 `desktopUpdateMenu.ts` 的 `unmanaged-new-file`；登记液态玻璃、模型状态栏、自定义设置、输入框下方 Git 分支栏、Windows Git 探测、桌宠协议、桌宠桌面与内置桌宠模块 | 以官方 main 为基线的架构检查                                                 |
| `apps/zcode-cli/packages/core/src/runtime/helpers/runtime-tools.ts`、`apps/zcode-cli/packages/core/src/runtime/methods/turn-loop.ts` | 各 import 一行 + 各一处调用（turn-loop 那处整段包 try/catch） | 注册顾问内部钩子（PreToolUse / Stop / PostToolUseFailure / PostToolUse 四个）；每次正常新请求前跑步级咨询（周期 + 阶段结论），顾问异常只记 warn 不打断主任务 | `pnpm --filter @zcode/core exec vitest run tests/advisor-consult.test.ts tests/advisor-projection.test.ts tests/advisor-settings.test.ts` |
| `apps/zcode-cli/packages/core/src/context/types.ts`、`apps/zcode-cli/packages/core/src/runtime/methods/context.ts` | union 一项；import 一行 + 返回前一处调用 | 顾问启用时主模型 system 末尾注入主动请教指引段（`advisor_guidance`，stable；enabled 按 runtime 快照，中途开关不改本会话字节，下一 runtime 生效；子代理不注入） | `pnpm --filter @zcode/core exec vitest run tests/advisor-system-guidance.test.ts` |
| `apps/zcode-cli/packages/contracts/src/events/session.events.ts` | 枚举一项、类型与 payload 一段、union 一项 | 新增 `advisor_consult` 事件：出回合追加（无 turnId），冷恢复归 memory-only；payload 不带序号（序号取事件信封 `sequenceNumber`） | 类型检查、`advisor-consult.test.ts` |
| `apps/zcode-cli/packages/adapters/src/storage/session-store/repositories/usage.ts`、`apps/zcode-cli/packages/adapters/src/storage/session-store/sqlite-session-store.ts`、`apps/zcode-cli/packages/contracts/src/interfaces/session-store.port.ts` | 任务级 SQL 一处排除条件；新查询一段、端口类型与可选方法、委托一处 | 顾问用量按会话单列；任务级 totalTokens 不含顾问，应用级仍计入 | `apps/zcode-cli/packages/adapters/tests/advisor-usage.test.ts` |
| `packages/shared/src/zcode-protocol-v4/snapshot.ts`、`packages/shared/src/zcode-protocol-v4/delta.ts`、`packages/shared/src/zcode-protocol-v4/index.ts`、`apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/product-projection.ts`、`apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/transcript-hydration.ts`、`apps/zcode-cli/packages/bootstrap/src/zcode-protocol/session-mapper.ts` | import 与状态键各一处；桶导出两行；case 一处 + handler；memory-only 一项；v3 剥离一处 | 顾问事件归约成 `advisor` 状态键（走 `state.updated`，旧端剥未知键）；冷恢复归 memory-only | `custom/tests/advisor-reducer.test.mjs`、类型检查 |
| `packages/ui/src/v4/SessionPane.tsx` | import 一行 + `advisorCapsule` 一段 + 胶囊行两个使用点各加一个 child | 会话级顾问胶囊进官方 `ComposerStatusRow`（与待办/文件变更/活动同排），详情走 `StatusCapsule` 弹层，展开不占内容区；`snapshot.advisor` 缺席时不渲染 | `custom/tests/advisor-card.test.mjs`、浏览器实机几何断言 |
| `packages/shared/src/index.ts`、`packages/shared/src/platform.ts`、`packages/client/src/globals.d.ts`、`packages/desktop/tsconfig.main.json`、`packages/desktop/src/preload/index.ts`、`packages/desktop/src/renderer/src/desktopPlatform.ts`、`packages/desktop/src/main/desktopMainIpcPlatform.ts` | 导出块、可选 port、预加载桥类型、project reference、IPC 与平台注入 | 顾问设置读写（`~/.zcode/cli/advisor.json`），只在自定义构建注入 | `custom/tests/advisor-settings.test.mjs`、类型检查 |
| `apps/zcode-cli/packages/contracts/src/hooks/index.ts`、`apps/zcode-cli/packages/core/src/hooks/types.ts`、`apps/zcode-cli/packages/core/src/hooks/output.ts`、`apps/zcode-cli/packages/core/src/tool/executor/call-runner.ts` | PreToolUse 钩子输出 schema/类型 +可选 `permissionDecisionReasonSource`；聚合层两处透传；deny 构造注入 `reasonSource` | 顾问驳回方案时标记反馈来源，复用官方 `plan_approval_feedback` 通道实现 ExitPlanMode 同轮修订重提（无字段=行为逐字节不变） | `tests/advisor-consult.test.ts`（plan reject 断言）、类型检查 |
| `architecture-policy.yaml` | `modules` 末尾四个模块块；`exceptions` 末尾一条豁免 | 登记 advisor-settings-protocol、desktop-advisor-settings、advisor-card、cli-advisor；豁免 shared v4 两个新文件的 `unmanaged-new-file` | 以官方 main 为基线的架构检查 |
| `apps/zcode-cli/packages/contracts/src/interfaces/session-store.port.ts` | 可选方法一处 | 顾问应用级用量单列查询端口 `queryAdvisorAppUsage?` | `pnpm --filter @zcode/adapters exec vitest run tests/advisor-usage.test.ts` |
| `apps/zcode-cli/packages/adapters/src/storage/session-store/sqlite-session-store.ts` | import 一行；委托方法一处 | 顾问应用级单列查询落到自定义模块实现 | 同上 |
| `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts` | `getUsageStats` 内两处条件 | `scope=advisor` 分派到单列查询；单列查询缺席时返回空快照，不回退全应用口径 | `pnpm --filter @zcode/bootstrap exec vitest run tests/advisor-usage-stats.test.ts` |
| `packages/shared/src/usage-stats.ts`、`packages/shared/src/zcode-protocol/index.ts` | scope 常量与类型两处；入参 schema 一行 + import 一行 | `usage/stats` 接受可选 `scope`（all / advisor） | `custom/tests/advisor-usage.test.mjs` |
| `packages/services/src/usage-stats/usageStatsService.ts`、`packages/services/src/zcode-agent/zcodeAgent.ts`、`packages/services/src/zcode-agent/zcodeAgentService.ts` | 透传三处 | 宿主把 `scope` 传到协议；缺省不发字段，老 CLI 的 strict 入参校验不受影响 | 类型检查、`custom/tests/advisor-usage.test.mjs` |
| `architecture-policy.yaml` | `modules` 末尾两个模块块；custom-settings 的 `requires` 一行 | 登记 cli-advisor-app-usage、advisor-usage | 以官方 main 为基线的架构检查 |
| `architecture-policy.yaml` | `pet-overlay` 的 `requires` 一行 | 2026-12-06：pet-overlay 用 shared 的显示范围协议（`pet-settings-protocol` + `shared`） | 以官方 main 为基线的架构检查 |
