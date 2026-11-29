# liquid-glass-theme

液态玻璃主题：在 Zai Dark 之上叠加半透明的结构表面与一层静态极光背景。规格见 docs/custom/liquid-glass-theme.md。

不变量：

- 不改官方主题取值。偏好（localStorage `zcode-custom-liquid-glass`）与 `<html>` 上的 `theme-liquid-glass` class 由本模块拥有；视觉规则只在 `theme-liquid-glass` 与官方 `dark` 同时存在时生效。
- 打开开关时调用一次 `setTheme("zai-dark")`；关闭时不碰主题。
- 存储键与 class 名在 `packages/desktop/src/renderer/src/main.tsx` 的首帧内联脚本里各有一份字面量，改名要同步。

与官方代码的交集：`AppearanceSectionContent`（settingsCodePreview.tsx）在主题行下方渲染 `LiquidGlassThemeRow`；`styles.css` 引入 `liquidGlassTheme.css`。
