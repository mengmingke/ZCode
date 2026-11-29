# 液态玻璃主题

## 背景与触发场景

- 自定义构建需要一个新的界面主题选项"液态玻璃"：半透明的结构表面、模糊身后内容、细高光描边，垫一层深色极光背景。
- 用户选择（2026-11-29）：做成"设置 → 外观"里主题选择下方的一个独立开关，不改官方主题取值；玻璃后面透出的是应用内的极光背景，不依赖系统窗口材质。
- 现状核对基于官方 v4.0.0（`a4b44451`）的源码阅读：
  - 官方主题值是 5 个成员的封闭类型 `Theme`（`packages/ui/src/useTheme.ts`）。`resolveTheme`、代码高亮、Mermaid、原生标题栏、首帧内联脚本、Web 远控等 9–12 处按这个类型分支。给它加成员，漏掉任何一处都会在该处退回浅色，并且每次同步官方都是冲突点。
  - 主题靠 `<html>` 上的 class 生效：`dark`、`theme-zai-light`、`theme-zai-dark`。`applyTheme` 只用 `classList.toggle` 增删这三个 class，不动其他 class。
  - 界面背景 96% 走语义 token（`bg-background`、`bg-panel`、`bg-card`、`bg-popover` 等），所以视觉层只需要覆盖 CSS 变量。
  - `html`、`body`、`#root` 的背景已是透明（`packages/ui/src/styles.css`）。

## 产品规则

1. 自定义构建的"设置 → 外观"里，主题选择下方多一行"液态玻璃"开关。未注入 `ZCODE_CUSTOM_BUILD` 的构建不显示这一行。
2. 打开开关：记录偏好，并把主题切到 Zai Dark。关闭开关：只撤销效果，主题不变。
3. 液态玻璃只在深色基底上生效，即 `<html>` 同时带 `theme-liquid-glass` 与 `dark`。切到浅色或 system 解析为浅色时效果不显示、开关显示为关；偏好保留，回到深色时恢复。
4. 视觉规则：
   - 应用内一层静态极光渐变垫底，不动效。
   - 侧栏、面板、弹层、菜单等结构表面变为半透明并模糊身后内容，带 1px 顶部高光。卡片、输入框、标签页只变半透明，不加模糊。
   - 前景色、品牌色、状态色沿用 Zai Dark，不另起一套。
5. 偏好保存在 `localStorage["zcode-custom-liquid-glass"]`，多窗口之间经 `storage` 事件同步；首帧即生效，不闪。
6. 关闭开关或主题不是深色时，不产生任何视觉差异。

## 状态所有者与事件顺序

- 官方主题值：仍由官方 store 拥有。本模块只在"打开开关"时调用一次 `setTheme("zai-dark")`。
- 液态玻璃偏好：本模块拥有，存储键 `zcode-custom-liquid-glass`，界面表现是 `<html>` 上的 `theme-liquid-glass` class。

```text
启动     main.tsx 首帧脚本 ──读 localStorage──▶ html.theme-liquid-glass（有偏好时）
         官方首帧脚本 ──────────────────────▶ html.dark / theme-zai-dark
                                                            │
运行期   html.theme-liquid-glass.dark ──▶ 液态玻璃样式生效
         任一 class 缺失 ────────────────▶ 不生效
                                                            │
开关     打开：写 localStorage、加 class、setTheme("zai-dark")
         关闭：写 localStorage、移除 class
其他窗口 storage 事件 ──▶ 同步 class
```

class 与偏好始终一致；"是否显示"由 CSS 的 `.dark` 条件决定，没有第二份运行时状态。

## 接口

- `packages/ui/src/custom/liquid-glass-theme/index.ts` 导出 `LiquidGlassThemeRow`，属性 `theme` 与 `setTheme` 来自设置页同一作用域。
- `packages/ui/src/custom/liquid-glass-theme/liquidGlassTheme.css` 是全部视觉规则，由 `styles.css` 引入。
- 开关文案放模块内，按当前语言取值（zh-CN、en-US），不合并进官方语言文件。

## 接缝

官方文件里的改动都带 `[custom] liquid-glass-theme` 标记（编译期常量的行标 `[custom] custom-build`），清单见 `CUSTOM.md` 第 12 节。

| 文件                                                                                                                               | 改动                            | 用途                            |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------- |
| `packages/ui/src/settingsCodePreview.tsx`                                                                                          | import 两行；主题行之后一段 JSX | 渲染开关                        |
| `packages/ui/src/styles.css`                                                                                                       | `@import` 一行                  | 引入样式                        |
| `packages/desktop/src/renderer/src/main.tsx`                                                                                       | 首帧脚本一段                    | 首帧加 class、监听 `storage`    |
| `packages/shared/src/env.ts`、`packages/shared/src/index.ts`、`packages/desktop/tsup.config.ts`、`packages/desktop/vite.config.ts` | 各一到两行                      | 编译期常量 `ZCODE_CUSTOM_BUILD` |

`useTheme.ts` 与官方语言文件都不改。存储键和 class 名在 `main.tsx` 的内联脚本里各有一份字面量，因为内联脚本早于 bundle 执行、不能 import 常量；改名要同步两处（回归检查会核对）。

样式里用官方工具类名（`.bg-panel`、`.bg-popover`、`.bg-menu` 等）作为模糊的选择器。上游改名时对应表面只是保持不透明，不会出错；同步官方版本后按验收场景 L2 核对。

## 不在范围内

- 不做系统级的窗口材质透出（Acrylic / Vibrancy）。官方窗口已配好，被这里的极光层盖住；需要时另做。
- 侧栏底部的主题子菜单、手机远控的主题菜单里没有这个开关。
- 资源管理器窗口（`resource-manager.tsx`）有自己的首帧主题脚本，没有加玻璃 class。
- 不提供玻璃强度、模糊半径、极光配色等可调项。
- 液态玻璃不进 `BROADCAST_FIELDS`，跨窗口同步靠 `storage` 事件，不跨设备。

## 验收场景

| 编号 | 场景                                                                         | 预期                                                                                 | 状态                 |
| ---- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------- |
| L1   | 回归检查 `node --import tsx --test custom/tests/liquid-glass-theme.test.mjs` | 偏好读写、开关判定、样式作用域、对比度的检查通过                                     | 已通过，2026-11-29   |
| L2   | 静态预览 `node custom/tools/preview-custom-ui.mjs` 后打开生成的页面          | 深色基底上可见极光背景、半透明面板与高光描边；文字可读；关闭玻璃后与 Zai Dark 无差异 | 已执行，2026-11-29   |
| L3   | 打开设置 → 外观                                                              | 主题选择下方有"液态玻璃"开关                                                         | 待实测，需要完整打包 |
| L4   | 打开开关                                                                     | 立即切到深色并出现玻璃效果；重启后首帧即生效                                         | 待实测               |
| L5   | 开关打开时把主题切到浅色，再切回深色                                         | 浅色下无玻璃效果、开关为关；切回深色后恢复                                           | 待实测               |
| L6   | 两个窗口，在其中一个切换开关                                                 | 另一个窗口同步变化                                                                   | 待实测               |

## 验证记录

2026-11-29，分支 `custom/liquid-glass-status-bar`。环境：Windows，Node 26.13.1（仓库锁定 24.14.0），pnpm 10.33.2。依赖是 `pnpm install --ignore-scripts` 的最小安装，没有 Electron，所以没有打包实测；观感用静态预览核对。

| 检查                                                                          | 结果                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1 回归检查                                                                   | `liquid-glass-theme.test.mjs` 7 项、`custom-build.test.mjs` 4 项，全部通过                                                                                                                                                                                                                            |
| L2 静态预览                                                                   | `preview-custom-ui.mjs` 用 `@tailwindcss/vite` 编译官方 `styles.css`（575 KB），液态玻璃规则与状态栏的容器查询都在产物里。Chromium 截图核对四页：`liquid-glass`（极光、半透明对话区与卡片、毛玻璃浮层）、`zai-dark` 与 `zai-light`（对照，无玻璃差异）、`settings-liquid-glass`（开关行在主题行下方） |
| 对比度                                                                        | 测试按样式表里的数值复算：三处光晕的中心、两种底色、有无卡片，`foreground-subtle` 最低 4.58:1                                                                                                                                                                                                         |
| `pnpm typecheck`                                                              | 通过，0 个错误                                                                                                                                                                                                                                                                                        |
| `pnpm lint`                                                                   | 0 个错误。537 条告警为仓库原有；新增文件与改动行 0 条                                                                                                                                                                                                                                                 |
| React Hooks 专项扫描 `packages/ui/src/custom`                                 | 0 条                                                                                                                                                                                                                                                                                                  |
| `ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed`          | 通过，0 违规                                                                                                                                                                                                                                                                                          |
| 官方测试 `desktopProductIdentity`、`tsupChunkIsolation`、`viteRendererConfig` | 42 通过，1 跳过（官方在 Windows 上本来就跳过的那条）                                                                                                                                                                                                                                                  |
| 格式                                                                          | 新增文件 `oxfmt --check` 通过；改动的官方文件在换行符归一为 LF 后格式化无差异                                                                                                                                                                                                                         |

预览页是仿照官方组件类名手写的骨架，不是真实的桌面界面；侧栏、对话区、输入卡片的真实间距与层级要以打包实测为准。

未执行：L3–L6 需要完整打包并安装后实测。
