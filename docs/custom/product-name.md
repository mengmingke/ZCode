# 产品显示名「贼Code」

## 背景与触发场景

- 用户要在同一台机器上保留官方版和自定义版，靠标题区分正在用的是哪一个。要求：软件标题叫「贼Code」；安装目录和主程序文件名保持官方的 `ZCode`，由用户在安装向导里选择不同的安装路径。
- 事实依据（官方 v4.0.0 `a4b44451`）：

| 项                                             | 来源                                                                                                                                | 改显示名后                   |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 用户数据目录、会话数据目录                     | `packages/desktop/src/main/desktopRuntimeEnv.ts`：应用名是写死的字面量 `ZCode`，`index.ts` 用 `app.setPath` 显式设置                | 不变，仍是 `%APPDATA%\ZCode` |
| app id、AUMID、卸载注册表键                    | `packages/desktop/scripts/desktop-product-identity.mjs` 的 `appId`                                                                  | 不变，仍是 `dev.zcode.app`   |
| 单实例锁、`zcode://` 协议                      | `packages/desktop/src/main/index.ts`、`desktopOAuthDeepLink.ts`，scheme 写死                                                        | 不变                         |
| 主程序文件名、默认安装目录名                   | electron-builder 的 `win.executableName`                                                                                            | 显式沿用官方值               |
| 快捷方式、卸载列表、安装包文件名、exe 版本信息 | electron-builder 的 `productName`                                                                                                   | 跟随                         |
| 主窗口标题                                     | `packages/desktop/src/renderer/index.html` 的 `<title>`。主窗口无边框，标题只在任务栏、Alt-Tab 等系统界面可见；渲染层没有其它写入点 | 跟随                         |

- electron-builder 的约束：`app-builder-lib` 的 `getWindowsInstallationDirName` 只在产品名匹配 `^[-_+0-9a-zA-Z .]+$` 时拿它当默认安装目录名，否则回退成包名（得到 `@zcodedesktop`）；主程序文件名直接取产品名（会得到中文名）。所以要让目录和文件名保持官方值，必须显式设置 `win.executableName`。
- 不能用 `ZCODE_DESKTOP_APPLICATION_NAME` 改名：它是运行时应用名的覆盖入口，会连带把用户数据目录改掉。

## 产品规则

1. 自定义构建的显示名是「贼Code」，出现在：窗口标题、任务栏与 Alt-Tab、快捷方式、卸载列表、安装包文件名、exe 版本信息里的产品名。
2. Windows 主程序文件名和默认安装目录名保持官方值 `ZCode.exe`、`ZCode`。
3. 只改显示名。app id、运行时应用名、用户数据目录、单实例锁、协议注册保持官方值：两版共用全部数据，同一时间只能运行其中一个。
4. 官方身份模块与官方测试不变。`resolveDesktopProductIdentity` 仍返回 `productName: "ZCode"`；显示名只在两个打包入口被替换：`electron-builder.config.js` 和 `scripts/bundle.mjs`（后者用同一个身份算产物文件名和 mac 应用名）。
5. 两版的 app id 相同。安装器在安装前会静默卸载同一注册表分支里的旧版本，与所选的安装目录无关（electron-builder 的 `uninstallOldVersion`，仓库的安装脚本保留了这一步）：选"所有用户"安装时，会卸载已按所有用户安装的官方版；选"仅当前用户"安装时只查 HKCU，官方版保留。两版并存时，一版按"所有用户"、另一版按"仅当前用户"安装，并指定不同的安装目录。
6. 任务栏上正在运行的应用，图标取自与它 app id 相同的快捷方式，而不是窗口自己的图标。机器上留有同 app id 的失效快捷方式（旧安装、早期实验）时，任务栏图标会变成白纸。Electron 在首次注册通知时会把当前用户开始菜单里的 `<应用名>.lnk` 重写成正确的目标；已经显示的任务栏按钮要等应用重启后才更新。

## 状态所有者与事件顺序

显示名只有一个所有者：`packages/desktop/scripts/custom-product-name.mjs`。它是纯常量和纯函数，不持有运行时状态，只在构建期被读取。

```mermaid
flowchart LR
  A["custom-product-name.mjs<br/>显示名 / 主程序文件名 / 标题插件"] --> B["electron-builder.config.js<br/>productName、win.executableName"]
  A --> C["scripts/bundle.mjs<br/>产物文件名、mac 应用名"]
  A --> D["vite.config.ts<br/>替换 index.html 的标题"]
  B --> G["安装包、快捷方式、ZCode.exe"]
  D --> H["任务栏 / Alt-Tab 标题"]
```

打包顺序：`bundle.mjs` 解析身份并算出产物名 → Vite 构建渲染层，替换标题 → electron-builder 读取配置，得到显示名和主程序文件名。

## 接口

`packages/desktop/scripts/custom-product-name.mjs`：

- `CUSTOM_PRODUCT_NAME`：显示名「贼Code」。
- `CUSTOM_WINDOWS_EXECUTABLE_NAME`：Windows 主程序文件名 `ZCode`，沿用官方值。
- `applyCustomProductName(identity)`：保留身份对象的其余字段，只替换 `productName`。
- `customProductTitlePlugin()`：Vite 插件，把 `index.html` 的 `<title>ZCode</title>` 换成显示名；没有这个标题的页面原样返回。

## 接缝

| 文件                                          | 接缝                                          | 用途                              |
| --------------------------------------------- | --------------------------------------------- | --------------------------------- |
| `packages/desktop/electron-builder.config.js` | import 一行；身份解析处一次调用；`win` 块一行 | 显示名与 Windows 主程序文件名     |
| `packages/desktop/scripts/bundle.mjs`         | import 一行；身份解析处一次调用               | 产物文件名与 mac 应用名跟随显示名 |
| `packages/desktop/vite.config.ts`             | import 一行；`plugins` 里一项                 | 主窗口标题                        |

构建期专用的脚本不进 TS 托管模块，放在 `packages/desktop/scripts/`，与官方的 `desktop-product-identity.mjs` 并列；该目录被架构门禁的 `scripts/` 规则豁免。

## 不在范围内

- 安装目录名和主程序文件名：按用户要求保持官方值。
- 应用内部文案和主进程里的品牌字样（关于面板、托盘、应用菜单、资源管理器右键菜单、各语言文案）。
- macOS、Linux 的可执行名与包名：保持官方值；显示名跟随，未实测。
- `CompanyName`、安装日志文件名。

## 验收场景

- N1 官方身份不变：`resolveDesktopProductIdentity` 的 production 身份仍是 `productName: "ZCode"`、`appId: "dev.zcode.app"`；运行时应用名的字面量仍是 `ZCode`。
- N2 打包配置生效：真实加载 `electron-builder.config.js`，`productName` 是「贼Code」，`win.executableName` 是 `ZCode`，`appId` 和 Linux 包名不变。
- N3 窗口标题：Vite 插件把 `index.html` 的标题换成「贼Code」；没有官方标题的 HTML 原样返回。
- N4 产物：安装包文件名是 `贼Code-<版本>-win-x64.exe`；包内主程序是 `ZCode.exe`，版本信息里的产品名是「贼Code」；渲染层 `index.html` 的标题是「贼Code」。
- N5 安装后：窗口标题与快捷方式名是「贼Code」，任务栏图标是应用图标，数据目录仍是 `%APPDATA%\ZCode`；一版按"所有用户"、另一版按"仅当前用户"装到不同目录后，两版都在；两版不能同时运行。

## 验证记录

| 日期       | 项    | 结果                                                                                                                                                                                                                                             |
| ---------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-11-30 | N1–N3 | `custom/tests/product-name.test.mjs` 6 项通过；官方相关测试（产品身份、Linux 打包目标、vite 与 tsup 配置）49 过 1 跳过                                                                                                                           |
| 2026-11-30 | N4    | 通过。`packages/desktop/dist/贼Code-4.0.0-win-x64.exe`（193.5 MiB）；包内主程序 `ZCode.exe` 的产品名与描述为「贼Code」；`app.asar` 内主窗口标题为「贼Code」                                                                                      |
| 2026-11-30 | N5    | 部分完成。实机按"所有用户"装到 `D:\Program Files\openZcode\ZCode`：窗口标题与快捷方式名是「贼Code」；安装器先卸载了官方版，规则 5 的这一分支得到确认；任务栏图标因同 app id 的失效快捷方式变成白纸（规则 6）。数据目录、两版并存、互斥启动未核对 |
