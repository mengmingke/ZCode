# 产品显示名「贼Code」

## 背景与触发场景

- 用户要在同一台机器上保留官方版和自定义版，靠标题和图标区分正在用的是哪一个。要求：软件标题叫「贼Code」；安装目录和主程序文件名保持官方的 `ZCode`，由用户在安装向导里选择不同的安装路径。
- 2026-12-06 追加：两版并发安装时，后装版本会挤占先装版本的图标，自定义版图标会被替换成白色空白文件图标；要求修复安装、升级与共存场景下的图标关联冲突，并把自定义版图标做成官方图标的左右镜像。
- 事实依据（官方 v4.0.0 `a4b44451`）：

| 项                                             | 来源                                                                                                                                | 改显示名后                   |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 用户数据目录、会话数据目录                     | `packages/desktop/src/main/desktopRuntimeEnv.ts`：应用名是写死的字面量 `ZCode`，`index.ts` 用 `app.setPath` 显式设置                | 不变，仍是 `%APPDATA%\ZCode` |
| app id、AUMID、卸载注册表键                    | `packages/desktop/scripts/desktop-product-identity.mjs` 的 `appId`                                                                  | appId 不变；安装器注册键改自定义值，见「图标关联隔离」 |
| 单实例锁、`zcode://` 协议                      | `packages/desktop/src/main/index.ts`、`desktopOAuthDeepLink.ts`，scheme 写死                                                        | 不变                         |
| 主程序文件名、默认安装目录名                   | electron-builder 的 `win.executableName`                                                                                            | 显式沿用官方值               |
| 快捷方式、卸载列表、安装包文件名、exe 版本信息 | electron-builder 的 `productName`                                                                                                   | 跟随                         |
| 主窗口标题                                     | `packages/desktop/src/renderer/index.html` 的 `<title>`。主窗口无边框，标题只在任务栏、Alt-Tab 等系统界面可见；渲染层没有其它写入点 | 跟随                         |

- electron-builder 的约束：`app-builder-lib` 的 `getWindowsInstallationDirName` 只在产品名匹配 `^[-_+0-9a-zA-Z .]+$` 时拿它当默认安装目录名，否则回退成包名（得到 `@zcodedesktop`）；主程序文件名直接取产品名（会得到中文名）。所以要让目录和文件名保持官方值，必须显式设置 `win.executableName`。
- 不能用 `ZCODE_DESKTOP_APPLICATION_NAME` 改名：它是运行时应用名的覆盖入口，会连带把用户数据目录改掉。

## 图标关联隔离（2026-12-06）

### 根因

三条共用叠加，导致后装版本顶掉先装版本：

1. **exe 同名**：`CUSTOM_WINDOWS_EXECUTABLE_NAME = "ZCode"`，两版主程序完全同名。
2. **安装器注册键共用**：`INSTALL_REGISTRY_KEY` / `UNINSTALL_REGISTRY_KEY` 都由 `APP_GUID`（源自 appId）派生（`app-builder-lib` 的 `NsisTarget.js`、`multiUser.nsh:8-9`）。后装一方覆写先装一方的卸载项，并让对方 exe 被当作旧版本参与清理。
3. **图标源指向 exe 本身**：官方模板 `include/installer.nsh:197,223` 与仓库 `build/installer.nsh` 都用 `CreateShortCut ... "$appExe" 0`，卸载项 `DisplayIcon` 也是 `"$appExe,0"`。exe 一旦被覆盖或删除，`.lnk` 与卸载项图标同时失效，Windows 回退成白色空白文件图标。

实测证据（2026-12-06，本机）：官方目录 `%LOCALAPPDATA%\Programs\ZCode` 的 `ZCode.exe` 已被删除，只剩卸载器；自定义版装在 `D:\Program Files\openZcode\ZCode`；两版图标资源 MD5 完全相同（从未区分）。

### 产品规则

1. 自定义构建的显示名是「贼Code」，出现在：窗口标题、任务栏与 Alt-Tab、快捷方式、卸载列表、安装包文件名、exe 版本信息里的产品名。
2. Windows 主程序文件名和默认安装目录名保持官方值 `ZCode.exe`、`ZCode`。**这是红线**：改主程序名会让用户配置文件存储路径不再共用。
3. 只改显示名。app id、运行时应用名、用户数据目录、单实例锁、协议注册保持官方值：两版共用全部数据，同一时间只能运行其中一个。
4. 官方身份模块与官方测试不变。`resolveDesktopProductIdentity` 仍返回 `productName: "ZCode"`；显示名只在两个打包入口被替换：`electron-builder.config.js` 和 `scripts/bundle.mjs`（后者用同一个身份算产物文件名和 mac 应用名）。
5. **安装器注册身份隔离**：自定义版使用独立的 `INSTALL_REGISTRY_KEY`（`Software\ZCodeCustom`）、`UNINSTALL_REGISTRY_KEY`（`...\Uninstall\ZCodeCustom`）与快捷方式 AUMID（`dev.zcode.app.custom`）。官方 `multiUser.nsh` 用 `!define /ifndef` 定义前两个键并注明 "allow user to define own custom"，自定义 include 先于 `installer.nsi` 展开，抢先定义生效。
6. **图标与 exe 生命周期解耦**：快捷方式与卸载项图标改指向随安装目录落盘的独立 `custom-shortcut.ico`，不再指向 `$appExe`。exe 被官方版覆盖时 `.lnk` 仍能解析到图标。
7. **图标左右镜像**：自定义版的状态栏/托盘图标、窗口左上角图标、桌面快捷方式图标、**exe 内嵌图标**都是官方图标的水平镜像，两版可一眼分辨。
8. 数据目录仍由 `runtimeApplicationName` 决定，不经过安装器注册键，两版继续共用同一份配置。

### 任务栏图标专项（2026-12-06 二次修复）

实测：首次修复后重装，任务栏图标仍是官方 Z。**任务栏图标与窗口/托盘/快捷方式图标是不同来源**：

| 图标位置 | 来源 | 首次修复是否覆盖 |
|---|---|---|
| 窗口左上角 | `resources/icon_windows.png`（`extraResources`） | ✅ |
| 状态栏/托盘 | `resources/tray_icon.ico`（`extraResources`） | ✅ |
| 桌面/开始菜单快捷方式 | `.lnk` 的 IconLocation | ✅ |
| **任务栏、Alt-Tab、资源管理器 exe 图标** | **exe 内嵌图标（`win.icon`）** | ❌ 漏了 |

根因二：不显式配置 `win.icon` 时 electron-builder 默认取 `build/icon.ico`（官方图标，见 `app-builder-lib` 的 `winOptions` 默认值）。实测已安装 exe 内含官方 256 帧、不含镜像帧。

根因三：**运行时 AUMID 与快捷方式 AUMID 必须一致**（官方注释明写"打包态必须与 NSIS 快捷方式使用同一 AUMID，否则 Shell 把它们当成不同应用"）。首次修复只改了快捷方式 AUMID，运行时 `setAppUserModelId` 仍是官方 `dev.zcode.app`，Shell 于是去找同 AUMID 的快捷方式——而本机恰好有悬空的官方 `ZCode.lnk`（指向已删除的官方 exe），图标因此失效。

修复：
- `win.icon` 指向镜像资源 `build/custom-icon.ico`。
- 新增 `CUSTOM_INSTALLER_IDENTITY.appUserModelId`；运行时 `index.ts` 在 `ZCODE_CUSTOM_BUILD` 下用它，NSIS 侧由 `electron-builder.config.js` 的 `writeCustomAppUserModelIdDefine()` 在 makensis 前注入 `build/generated/zcode-custom-aumid.nsh`，两边同源、不漂移。
- 新增 `custom-product-name.d.mts` 类型声明（与官方 `desktop-product-identity.d.mts` 同模式），main 侧调用点保持类型校验。

**历史残留（需用户手动清理）**：本机 `Desktop\ZCode.lnk` 与开始菜单 `ZCode.lnk` 指向已删除的官方 exe，属悬空快捷方式，会持续干扰 AUMID 图标解析。已备份到 `Desktop\backup-zcode-lnk-20261206-141148\`，删除操作被沙箱只读权限拦截，需手动删除。

### 状态所有者与事件顺序

```mermaid
flowchart LR
  A["custom-product-name.mjs<br/>显示名 / 主程序名 / 安装器身份"] --> B["electron-builder.config.js<br/>productName、executableName、图标映射"]
  A --> C["scripts/bundle.mjs<br/>产物文件名、mac 应用名"]
  A --> D["vite.config.ts<br/>替换 index.html 的标题"]
  E["custom-icon-assets.mjs<br/>镜像图标生成"] --> F["build/custom-*<br/>图标资源"]
  F --> B
  A --> G["build/installer.nsh<br/>注册表键、AUMID、图标源"]
  B --> H["安装包、快捷方式、ZCode.exe"]
  D --> I["任务栏 / Alt-Tab 标题"]
```

图标生成顺序：`custom-icon-assets.mjs` 读官方 `build/icon_windows.png` 与 `build/icon.ico` → 逐帧水平镜像 → 写 `build/custom-*`（不覆盖官方文件）→ 打包时由 `extraResources` 映射到 `resources/`、`extraFiles` 映射到安装目录根。

## 接口

`packages/desktop/scripts/custom-product-name.mjs`：

- `CUSTOM_PRODUCT_NAME`：显示名「贼Code」。
- `CUSTOM_WINDOWS_EXECUTABLE_NAME`：Windows 主程序文件名 `ZCode`，沿用官方值。
- `CUSTOM_INSTALLER_IDENTITY`：安装器独立身份，含 `installRegistryKey`、`uninstallRegistryKey`、`shortcutIconFileName`。
- `applyCustomProductName(identity)`：保留身份对象的其余字段，只替换 `productName`。
- `customProductTitlePlugin()`：Vite 插件，把 `index.html` 的 `<title>ZCode</title>` 换成显示名；没有这个标题的页面原样返回。

`packages/desktop/scripts/custom-icon-assets.mjs`（构建期脚本，不进 TS 托管模块）：

- `CUSTOM_ICON_FILE_NAMES`：`windowsPng`（窗口图标）、`trayIco`（托盘图标）、`shortcutIco`（快捷方式与卸载项图标）。
- `parseIco` / `buildIco` / `mirrorIco` / `mirrorPngBuffer`：ICO 帧解析、重组与水平镜像；只接受 PNG 编码帧。
- 运行：`node packages/desktop/scripts/custom-icon-assets.mjs`。

## 接缝

| 文件                                          | 接缝                                          | 用途                              |
| --------------------------------------------- | --------------------------------------------- | --------------------------------- |
| `packages/desktop/electron-builder.config.js` | import 两行；身份解析一次调用；`win` 块一行；窗口图标映射；托盘图标映射；`extraFiles` 一块 | 显示名、主程序文件名、镜像图标资源映射 |
| `packages/desktop/scripts/bundle.mjs`         | import 一行；身份解析处一次调用               | 产物文件名与 mac 应用名跟随显示名 |
| `packages/desktop/vite.config.ts`             | import 一行；`plugins` 里一项                 | 主窗口标题                        |
| `packages/desktop/build/installer.nsh`        | 头部身份宏一块；`ZCodeRetargetShortcutIcon` 宏；`ZCodeRepairShortcutIfNeeded` 内图标源与 AUMID；`customInstall` 内首次安装图标改指向与 `DisplayIcon` | 注册表键隔离、图标与 exe 解耦 |
| `packages/desktop/src/main/index.ts`          | 窗口图标开发态文件名一行                      | 开发态与打包态图标一致            |
| `packages/desktop/src/main/desktopTray.ts`    | import 一行；托盘图标开发态文件名一行         | 开发态与打包态图标一致            |

构建期专用的脚本不进 TS 托管模块，放在 `packages/desktop/scripts/`，与官方的 `desktop-product-identity.mjs` 并列；该目录被架构门禁的 `scripts/` 规则豁免。

## 不在范围内

- 安装目录名和主程序文件名：按用户要求保持官方值。
- 应用内部文案和主进程里的品牌字样（关于面板、托盘、应用菜单、资源管理器右键菜单、各语言文案）。
- macOS、Linux 的可执行名与包名：保持官方值；显示名跟随，未实测。镜像图标目前只覆盖 Windows 三处图标。
- 安装器自身图标（`installerIcon` / `uninstallerIcon` / `installerHeaderIcon`）：属安装流程，不是用户要求区分的三处，且改动会牵连卸载器签名链路，保持官方素材。
- `CompanyName`、安装日志文件名。

## 验收场景

- N1 官方身份不变：`resolveDesktopProductIdentity` 的 production 身份仍是 `productName: "ZCode"`、`appId: "dev.zcode.app"`；运行时应用名的字面量仍是 `ZCode`。
- N2 打包配置生效：真实加载 `electron-builder.config.js`，`productName` 是「贼Code」，`win.executableName` 是 `ZCode`，`appId` 和 Linux 包名不变。
- N3 窗口标题：Vite 插件把 `index.html` 的标题换成「贼Code」；没有官方标题的 HTML 原样返回。
- N4 产物：安装包文件名是 `贼Code-<版本>-win-x64.exe`；包内主程序是 `ZCode.exe`，版本信息里的产品名是「贼Code」；渲染层 `index.html` 的标题是「贼Code」。
- N5 安装后：窗口标题与快捷方式名是「贼Code」，数据目录仍是 `%APPDATA%\ZCode`。
- N6 图标关联隔离：快捷方式与卸载项图标不指向 `$appExe`；注册表键为自定义值；exe 名与 appId 不变。
- N7 图标镜像：镜像图标与官方图标逐点左右对称；ICO 帧结构完整。
- N8 并存安装（需实机）：两版装到不同目录后，卸载列表是两条独立条目，各自指向自己目录；任一方覆盖升级或卸载，另一方 exe 与图标完好。
- N9 配置共用（需实机）：两版并存时仍共用 `%APPDATA%\ZCode`。

## 验证记录

| 日期       | 项    | 结果                                                                                                                                                                                                                                             |
| ---------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-11-30 | N1–N3 | `custom/tests/product-name.test.mjs` 6 项通过；官方相关测试（产品身份、Linux 打包目标、vite 与 tsup 配置）49 过 1 跳过                                                                                                                           |
| 2026-11-30 | N4    | 通过。`packages/desktop/dist/贼Code-4.0.0-win-x64.exe`（193.5 MiB）；包内主程序 `ZCode.exe` 的产品名与描述为「贼Code」；`app.asar` 内主窗口标题为「贼Code」                                                                                      |
| 2026-11-30 | N5    | 部分完成。实机按"所有用户"装到 `D:\Program Files\openZcode\ZCode`：窗口标题与快捷方式名是「贼Code」；安装器先卸载了官方版，图标因同 app id 的失效快捷方式变成白纸（当时的规则 5/6，已由本次修复取代） |
| 2026-12-06 | N1–N3、N6、N7 | `custom/tests/product-name.test.mjs` 8 项全部通过（`ZCODE_ENV=production ZCODE_PREVIEW_IDENTITY=0`）；`pnpm typecheck` 通过；`pnpm lint` 0 error（537 warnings 为仓库既有）。镜像图标像素级抽样 25/25 对称，ICO 7 帧结构完整 |
| 2026-12-06 | 任务栏图标 | 二次修复：`win.icon` 指向镜像资源；运行时与 NSIS AUMID 同源（`dev.zcode.app.custom`）；新增 `custom-product-name.d.mts`。回归 9/9 通过，`pnpm typecheck` 通过。**lint 报 540 errors 全部来自并行任务生成的 17 个 `dist.bak-20261206-120309` 目录**，与本改动无关（改动前为 0 error） |
| 2026-12-06 | N8、N9 | **未执行**：需完整打包（8–10 分钟）并在实机双版本并存验证。NSIS 编译、`extraFiles` 落盘、卸载列表双条目、配置共用均待实机核对 |
| 2026-12-06 | N8 部分 | **NSIS 编译首次成功**。首轮打包报 `label "zcodeRetargetIconFailed:" already declared in section`——`installer.nsh` 的 `ZCodeRetargetShortcutIcon` 在 `customInstall` 插入两次，NSIS label 是 section 全局作用域，固定名必撞；按同文件 `ZCodeRepairShortcutIfNeeded` 既有惯例给宏加 `LABEL_PREFIX` 参数、两处调用点各给唯一前缀（`zcodeStartMenuIconRetarget` / `zcodeDesktopIconRetarget`）后编译通过。修复后的宏**首次进入安装包**，安装期行为（快捷方式图标指向独立 .ico、AUMID 盖章）无实跑证据，装后待核。产出 `packages/desktop/dist/贼Code-4.0.0-win-x64.exe`（210.9 MiB，`ZCODE_ENV=production`）。注：本次打包由顾问会话发起并修复该宏（仅参数化，未回退品牌批任何改动），负责品牌批次的会话请知悉此文件变更 |

