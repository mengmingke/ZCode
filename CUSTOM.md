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

| 层 | 做法 | 升级时 |
| --- | --- | --- |
| 1. 插件 / 扩展 | skill、斜杠命令、子 agent、hooks、MCP 工具用普通插件；会话内交互页用 UI Plugin；常驻代码、界面入口、侧栏视图、调用 App 能力用扩展进程（`docs/plugins/extension-host.md`）。源码放独立仓库，经本地 marketplace 或 `plugins.dirs` 安装 | 没有要合并的东西 |
| 2. 托管模块 | 插件表达不了、必须改源码时，代码放进自定义托管模块，只新增文件 | 零冲突 |
| 3. 接缝 | 模块接入官方代码所需的若干行，写在官方文件里 | 唯一会冲突的地方 |

第 1 层的边界：插件 UI 与扩展进程只在桌面本地工作区生效；扩展进程只能用能力表里的能力，插槽只收数据。超出这些边界，或要改变官方代码的既有行为，才进第 2 层。

## 4. 代码落位

- 每个功能一个托管模块，放在它要集成的那个包的源码树里：`packages/<包>/src/custom/<模块>/`。
- 用仓库命令登记：`pnpm architecture:adopt <模块id> --root <目录> --layer <domain|app|adapters|ui>`。它会生成约定的 `module.ts`、`contract.ts`、`contract.example.ts`、`CONTRACT.md`。
- 不新建 `packages/*` 包。包内目录会被 workspace、tsconfig、lint、构建自动覆盖，不需要改根 `package.json`。
- 桌面 main/host 侧的模块照 `packages/desktop/src/app-control-navigation` 的先例：独立 tsconfig，并在相关 tsconfig 的 `references` 里加一行。
- 模块只通过公开入口依赖官方代码，不深 import 官方内部路径。
- 自定义功能的 spec 和文档放 `docs/custom/`；自定义的回归检查和工具放根目录 `custom/`。这两处只新增文件，不与官方路径冲突。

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
- 文案不写进官方语言文件；自定义文案表在 `packages/ui/src/i18n/localeMessages.ts` 里各合并一行。

## 6. 编码纪律

- 不重排、不重格式化官方文件；`pnpm fmt` 只对自己的文件跑。
- 不顺手重构、不改名、不移动官方符号。
- 不新增依赖。
- 不改 `architecture-policy.yaml` 的既有条目，不碰 `.architecture-baseline.json` 和 `scripts/architecture/upstream-snapshot.json`。
- 不改官方测试的断言来迁就自定义行为。自定义行为用编译期常量等方式做成"默认关闭"，让官方测试在未开启时保持原样；自定义功能的检查放 `custom/tests/`。
- 不新增 App 业务单测（仓库已退役）。
- 自定义的 spec 和文档放 `docs/custom/`，不写进官方文档。

## 7. 远程与分支

| 名称 | 指向 | 用途 |
| --- | --- | --- |
| `origin` | 官方仓 | 只拉不推：取官方新版本和 tag。仓库脚本把 `origin/` 下的分支当默认基线，不要改名 |
| `mine` | 自定义 fork | 只推：备份、换机器、代码评审 |
| `custom/main` | 跟踪 `mine/custom/main` | 长期集成分支：官方基线 + 全部自定义提交 |
| `custom/<feature>` | 跟踪 `mine` 上的同名分支 | 功能分支，短命，尽快合回 `custom/main` |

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
node --import tsx --test custom/tests/     # 自定义功能的回归检查
git grep -c "\[custom\]" -- . ':!CUSTOM.md' ':!docs/custom'   # 与接缝登记表逐文件核对
```

- `ARCHITECTURE_BASE=origin/main` 不可省略：不指定时检查范围只有未推送的提交，指定后才是全部自定义增量。
- 行为改动先写 spec（`docs/custom/<功能>.md`），写明产品规则、状态所有者、接口和验收场景，再实现。
- 每个功能至少有一条可重复的运行时场景并实际执行；"合并没报冲突"不算验证，上游挪走注册逻辑时 git 能合并成功而功能已经失效。
- `pnpm test:engineering:affected` 选中整个工程套件时会按仓库规则跳过执行。这时直接运行覆盖了所改闸门的官方测试文件，并在 spec 的验证记录里写明。
- 推送时 `.husky/pre-push` 会自动执行 `pnpm verify:pre-push`；失败时查原因，不用 `--no-verify` 绕过。

## 10. 提交与版本标记

- 提交说明写清背景、设计意图和修改前后的行为；修 bug 时逐项写触发场景、根因证据、修复机制和回归验证。
- 版本标记命名为 `custom-v<官方版本>+<序号>`，对应"某个官方基线 + 自定义提交"。
- 功能在 `custom/<feature>` 上开发，合回 `custom/main` 后再推送。

## 11. 构建与运行

- 自定义安装包必须用正式身份构建，不要设置 `ZCODE_PREVIEW_IDENTITY`。正式身份与官方版共用应用名、app id 和全部数据（`~/.zcode` 下的配置、插件、工作区，以及 Electron 用户数据），代价是与官方版互斥安装、互相覆盖。这是明确要求，不要为了并排安装改用 Preview 身份。
- 自定义构建不自动更新，也不执行强更，规则见 `docs/custom/no-auto-update.md`。构建时不要设置 `ZCODE_AUTO_UPDATE`；代码已保证即使设置了也不会启用更新器。
- 打安装包：`ZCODE_ENV=production pnpm bundle:desktop -- --os win --arch x64`。加 `--dry-run` 只打印命令。默认目标是 mac/arm64，在 Windows 上必须显式指定。
- 首次使用先初始化：`pnpm bootstrap`。Node 与 pnpm 版本以 `mise.toml` 为准。
- 日常开发用 `pnpm dev:desktop`（生产后端）或 `pnpm dev:desktop:test`（测试后端）。开发态默认用独立的 "ZCode Dev" 数据目录。

## 12. 接缝登记表

每新增一条接缝，在这里登记一行；同步官方版本后对照本表核对。

| 文件 | 接缝 | 用途 | 验证 |
| --- | --- | --- | --- |
| `AGENTS.md` | 文末"自定义分支"一节 | 让仓库内的会话自动读到本规范 | 打开 `AGENTS.md` 可见 |
| `packages/shared/src/env.ts` | 声明一行、常量一段 | 定义 `ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED` | `custom/tests/no-auto-update.test.mjs` |
| `packages/shared/src/index.ts` | 导出一行 | 从包入口暴露该常量 | 类型检查 |
| `packages/desktop/tsup.config.ts` | `createSharedDefines()` 一行 | main、host、preload 注入 define | `custom/tests/no-auto-update.test.mjs` |
| `packages/desktop/vite.config.ts` | define 一行 | renderer 注入 define | `custom/tests/no-auto-update.test.mjs` |
| `packages/desktop/src/main/index.ts` | import 一行；`initAutoUpdater` 的 `enabled`；强更守卫两处 | 更新器永不启用；跳过强更 | 打包实测，见 spec 的 C2 |
| `packages/desktop/src/main/desktopApplicationMenu.ts` | import 一行；两处条件 | 应用菜单不露出"检查更新" | 打包实测，见 spec 的 C3 |
| `packages/desktop/src/main/desktopTray.ts` | import 一行；一处条件 | 托盘不露出"检查更新" | 打包实测，见 spec 的 C3 |
| `packages/ui/src/lib/desktopUpdateMenu.ts` | import 一行；函数签名与返回值 | 帮助菜单、标题栏菜单不露出"检查更新" | `custom/tests/no-auto-update.test.mjs` |
| `architecture-policy.yaml` | `exceptions` 末尾一条豁免 | `desktopUpdateMenu.ts` 是上游近期引入的未受管文件，改动后需要豁免 `unmanaged-new-file` | 以官方 main 为基线的架构检查 |
