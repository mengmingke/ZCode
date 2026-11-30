import type { Theme } from "@/useTheme.js";

/**
 * 「设置 → 自定义 → 外观」渲染液态玻璃开关与背景图片。
 * 两行共用的偏好与 `<html>` 上的标记都由本模块拥有。
 */
export interface LiquidGlassThemeRowProps {
  /** 官方设置使用的主题值。 */
  theme: Theme;
  /** 打开开关时用它把主题切到深色；关闭开关时不调用。 */
  setTheme: (theme: Theme) => void;
}
