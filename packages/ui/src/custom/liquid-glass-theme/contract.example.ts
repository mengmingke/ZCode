import type { LiquidGlassThemeRowProps } from "./contract.js";

/**
 * 调用方必须提供的一组属性。在设置 → 外观里紧跟官方主题行：
 * `<LiquidGlassThemeRow theme={theme} setTheme={setTheme} />`，两个值取自同一作用域的主题下拉。
 */
export const exampleLiquidGlassThemeRowProps: LiquidGlassThemeRowProps = {
  theme: "zai-dark",
  setTheme: () => undefined,
};
