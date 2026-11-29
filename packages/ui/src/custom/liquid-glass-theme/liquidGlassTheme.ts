/**
 * 液态玻璃偏好的读写与判定。不依赖 React，可被 custom/tests 直接导入。
 * 规格：docs/custom/liquid-glass-theme.md。
 */

/** localStorage 键。desktop renderer 的 main.tsx 首帧内联脚本里有一份同名 Literal，改名要同步。 */
export const LIQUID_GLASS_STORAGE_KEY = "zcode-custom-liquid-glass";
/** `<html>` 上的标记 class；液态玻璃样式只在它和官方的 `dark` 同时存在时生效。 */
export const LIQUID_GLASS_CLASS = "theme-liquid-glass";

interface ClassListTarget {
  classList: { toggle(className: string, force?: boolean): void };
}

/** 只有存储值恰为 "1" 才算打开；读不到存储（隐私模式、非浏览器）时为关闭。 */
export function readLiquidGlassPreference(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(LIQUID_GLASS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** 让 `<html>` 的标记 class 与偏好一致。 */
export function syncLiquidGlassClass(root: ClassListTarget, enabled: boolean): void {
  root.classList.toggle(LIQUID_GLASS_CLASS, enabled);
}

/** 写偏好并同步标记 class。写存储失败时只对本窗口生效，不抛出。 */
export function writeLiquidGlassPreference(
  enabled: boolean,
  storage: Pick<Storage, "setItem"> | undefined,
  root: ClassListTarget,
): void {
  syncLiquidGlassClass(root, enabled);
  try {
    storage?.setItem(LIQUID_GLASS_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 存储不可用：本次会话内仍然生效，重启后回到关闭。
  }
}

/** 开关的显示状态：偏好打开，且当前主题解析为深色。 */
export function isLiquidGlassActive(preference: boolean, resolvedTheme: "light" | "dark"): boolean {
  return preference && resolvedTheme === "dark";
}
