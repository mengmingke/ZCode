# liquid-glass-theme

液态玻璃主题：在 Zai Dark 之上叠加半透明的结构表面与一层缓慢流动的极光背景。规格见 docs/custom/liquid-glass-theme.md。

不变量：

- 不改官方主题取值。偏好（localStorage `zcode-custom-liquid-glass`）与 `<html>` 上的 `theme-liquid-glass` class 由本模块拥有；视觉规则只在 `theme-liquid-glass` 与官方 `dark` 同时存在时生效。
- 流动极光由 `aurora.ts` 的画布绘制：星野 + 多层绿/青/紫发光帘幕与竖直光 ray，按 devicePixelRatio、连续噪声漂移，垫在玻璃表面之下；只在玻璃开、深色、无壁纸时显示，设了壁纸或减弱动效/透明度时隐藏或画静态帧。不再保证次要文字对极光的 4.5:1 对比度。
- 打开开关时调用一次 `setTheme("zai-dark")`；关闭时不碰主题。
- 桌面 renderer 通过 `initializeLiquidGlassTheme` 在渲染前读取玻璃与壁纸偏好，并监听其他窗口的存储变化。初始化复用模块的存储读取和 DOM 同步函数。
- 自定义背景（壁纸）由本模块拥有：偏好（localStorage `zcode-custom-background`，值是接近原图、仅缩放与高质量编码后的图片 data URL）与 `<html>` 上的 `theme-custom-background` class、`--zcode-custom-background` 属性由 `writeCustomBackground` 一起写入。壁纸只在液态玻璃生效时显示，取代极光。保真优先：不做自适应压暗，不保证对壁纸的文字对比度。
- 壁纸效果由用户调：磨砂程度（`zcode-custom-background-blur` → `--zcode-custom-bg-blur`，聊天区模糊半径）与亮度（`zcode-custom-background-brightness` → `--zcode-custom-bg-dim`，整体压暗不透明度）。`readBackgroundEffect`/`writeBackgroundEffect`/`syncBackgroundEffect` 负责读取、钳制、持久化与同步，跨窗口经 `storage` 事件生效。

「设置 → 自定义 → 外观」通过公开入口渲染 `LiquidGlassThemeRow`；`styles.css` 引入 `liquidGlassTheme.css`。
