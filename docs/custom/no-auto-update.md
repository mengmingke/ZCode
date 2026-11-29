# 自定义构建禁用自动更新

## 背景与触发场景

- 历史实测现象：用开源代码自己编译的安装包装上后，官方发新版本时它会收到更新提示，确认后自定义版本被换成官方版本。
- 现状核对基于官方 v4.0.0（`a4b44451`）的源码阅读，未做打包实测。
  - 自 v3.15.1（`aac47556`）起有编译期开关 `ZCODE_AUTO_UPDATE`，开源检出默认关闭（`scripts/build-time-config.mjs`、`packages/shared/src/env.ts`、`packages/desktop/src/main/index.ts` 调用 `initAutoUpdater` 处）。默认构建不再检查、下载、安装更新，也不弹更新提示。
  - 用正式身份（`ZCODE_PRODUCT_FLAVOR === "production"`）打的自建包仍有两条路径没有关掉：
    1. 强更守卫只看产品身份，不看开关（`packages/desktop/src/main/index.ts` 调用 `maybeBlockStartupForForceUpdate` 处）。官方抬高最低版本时会弹出阻塞性的强制升级窗，主窗口不会创建。
    2. 应用菜单、托盘菜单、帮助菜单、Windows 标题栏菜单里的"检查更新"入口只看产品身份，仍然显示。
- 仓库自带的零改动解法是 Preview 身份（`ZCODE_PREVIEW_IDENTITY=1`），但它会改变应用名、app id 和 Electron 数据目录。本分支要求自定义版与官方版共用全部数据，因此保留正式身份，用代码关掉这两条路径。

## 根因证据

| 入口                                               | 位置                                                                       | 原判据                                                               |
| -------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 更新器启动                                         | `packages/desktop/src/main/index.ts`，`initAutoUpdater` 的 `enabled`       | `ZCODE_PRODUCT_FLAVOR === "production" && ZCODE_AUTO_UPDATE_ENABLED` |
| 强更守卫                                           | `packages/desktop/src/main/index.ts`，`maybeBlockStartupForForceUpdate`    | `ZCODE_PRODUCT_FLAVOR === "production" && app.isPackaged`            |
| 应用菜单（macOS 应用菜单、Windows/Linux 帮助菜单） | `packages/desktop/src/main/desktopApplicationMenu.ts`                      | `ZCODE_PRODUCT_FLAVOR === "production"`                              |
| 托盘菜单                                           | `packages/desktop/src/main/desktopTray.ts`                                 | `ZCODE_PRODUCT_FLAVOR === "production"`                              |
| 帮助菜单、Windows 标题栏菜单                       | `packages/ui/src/lib/desktopUpdateMenu.ts`，`shouldShowDesktopUpdateEntry` | `flavor === "production"`                                            |

## 产品规则

1. 自定义构建不检查、不下载、不安装应用更新，与构建环境是否设置 `ZCODE_AUTO_UPDATE` 无关。
2. 自定义构建不执行强更守卫，不弹强制升级窗。
3. 自定义构建不露出"检查更新"入口：应用菜单、托盘菜单、帮助菜单、Windows 标题栏菜单。
4. 自定义构建保持正式身份：应用名、app id、数据目录与官方版一致。
5. 未注入编译期常量的环境（官方单测、web、CLI）行为不变。

## 状态所有者与事件顺序

判定事实"自定义构建压制自动更新"是编译期常量，没有运行时状态，也没有时序问题。

- 所有者：`@zcode/shared` 的 `packages/shared/src/env.ts`，导出只读常量 `ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED`。
- 来源：`packages/desktop/tsup.config.ts`（main、host、preload）与 `packages/desktop/vite.config.ts`（renderer）注入 `__ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED__ = true`。
- 未注入 define 的环境得到 `false`。

```text
构建期  tsup.config.ts / vite.config.ts ── define ──▶ __ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED__ = true
                                                            │
运行期                                   @zcode/shared 的 ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED
                                                            │
        ┌──────────────────┬──────────────────┬────────────┴─────────┬──────────────────┐
   更新器启动         强更守卫           应用菜单 / 托盘        帮助菜单 / 标题栏菜单    命令处理
   enabled 为 false   跳过，不弹窗       不生成"检查更新"       shouldShow 为 false    不改，沿用既有兜底
```

启动顺序：强更守卫在创建主窗口之前执行；更新器在主窗口流程中初始化，`enabled` 为 `false` 时立即返回并记录日志。

## 接口

- `@zcode/shared` 新增导出 `ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED: boolean`。
- `shouldShowDesktopUpdateEntry(flavor?, suppressed?)` 新增第二个可选参数 `suppressed`，默认取上述常量；既有调用方不受影响。

## 接缝

官方文件里的改动都带 `[custom] no-auto-update` 标记，清单见 `CUSTOM.md` 第 12 节。

`packages/ui/src/lib/desktopUpdateMenu.ts` 是上游近期引入、尚未纳入托管模块的文件，改动后不再享有架构门禁对上游原样文件的豁免，会报 `unmanaged-new-file`。为此在 `architecture-policy.yaml` 的 `exceptions` 里登记了豁免 `custom-no-auto-update-desktop-update-menu`。

## 不在范围内

- 设置页的"接收 preview 版本""自动下载并安装更新"两个开关仍会显示，在自定义构建里不起作用。
- 远程 Source Server 要求升级桌面端时，远程连接向导与 Source Server 管理面板里的按钮仍会触发"检查更新"命令。命令层的既有兜底（`packages/desktop/src/main/autoUpdater.ts` 的 `autoUpdaterDisabledForProductFlavor`）会直接跳过，界面提示"开发环境不检查更新"。
- `packages/desktop/src/main/desktopCommandHandlers.ts` 的 `CheckForUpdates` 分支未改，原因同上。
- 官方与更新相关的单测和 E2E 用例描述的是官方构建的行为，未修改；它们在未注入常量的环境下结论不变。
- 官方版被安装或更新时会覆盖自定义版，因为两者是同一个安装身份。这是共用全部数据的必然结果。

## 验收场景

| 编号 | 场景               | 预期                                                                                                                                                             | 状态                 |
| ---- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| C1   | 回归检查           | `node --import tsx --test custom/tests/no-auto-update.test.mjs` 通过                                                                                             | 已通过，2026-11-29   |
| C2   | 自定义安装包启动   | 日志出现 `[auto-update] disabled for this desktop product flavor` 和 `[force-update] 自定义构建跳过远端强制升级检查`；没有对 `releases/electron/manifest` 的请求 | 待实测，需要完整打包 |
| C3   | 菜单与托盘         | 应用菜单、托盘菜单、帮助菜单、Windows 标题栏菜单都没有"检查更新"                                                                                                 | 待实测               |
| C4   | 官方发布更高版本后 | 自定义版没有更新提示，也没有强制升级窗                                                                                                                           | 待实测               |
| C5   | 数据共用           | 自定义版与官方版先后安装，任务、设置、插件、工作区一致                                                                                                           | 待实测               |

## 验证记录

2026-11-29，分支 `custom/no-auto-update`。环境：Windows，Node 26.13.1（仓库锁定 24.14.0），pnpm 10.33.2。依赖是用 `pnpm install --ignore-scripts` 做的最小安装，没有做完整初始化，所以没有打包实测。

| 检查                                                                          | 结果                                                                                                                      |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| C1 回归检查                                                                   | 4 项通过                                                                                                                  |
| `pnpm typecheck`                                                              | 通过，0 个错误                                                                                                            |
| `pnpm lint`                                                                   | 0 个错误。537 条告警为仓库原有；改动的文件里有 3 条，位于 `packages/desktop/src/main/index.ts` 第 81–83 行未改动的 import |
| `pnpm docs:stale-phrases:check`                                               | 通过                                                                                                                      |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed`          | 通过，0 违规。登记豁免前报 1 条 `unmanaged-new-file`                                                                      |
| `pnpm test:architecture`                                                      | 60 通过，1 跳过                                                                                                           |
| 官方测试 `desktopProductIdentity`、`tsupChunkIsolation`、`viteRendererConfig` | 42 通过，1 跳过。跳过的是官方在 Windows 上本来就跳过的那条                                                                |
| `node --test scripts/test/build-time-config.test.mjs`                         | 5 项通过                                                                                                                  |
| `pnpm test:engineering:affected --base origin/main`                           | 选中整个工程套件（182 个规格），按仓库规则跳过执行；完整套件没有运行                                                      |
| 格式                                                                          | 改动行与 `oxfmt` 的输出一致（换行符归一为 LF 后比对）                                                                     |

未执行：C2–C5 需要完整打包并安装后实测。
