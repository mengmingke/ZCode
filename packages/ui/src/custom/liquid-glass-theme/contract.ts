import type { Theme } from "@/useTheme.js";

/** 液态玻璃开关行：渲染在"设置 → 外观"的主题选择下方。 */
export interface LiquidGlassThemeRowProps {
  /** 当前主题选择值，与同一组里主题下拉的取值一致。 */
  theme: Theme;
  /** 打开开关时用它把主题切到深色；关闭开关时不调用。 */
  setTheme: (theme: Theme) => void;
}
