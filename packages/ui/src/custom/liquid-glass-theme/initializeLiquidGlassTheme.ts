import {
  LIQUID_GLASS_STORAGE_KEY,
  readLiquidGlassPreference,
  syncLiquidGlassClass,
} from "./liquidGlassTheme.js";
import {
  CUSTOM_BACKGROUND_BLUR_KEY,
  CUSTOM_BACKGROUND_BRIGHTNESS_KEY,
  CUSTOM_BACKGROUND_STORAGE_KEY,
  readBackgroundEffect,
  readCustomBackground,
  syncBackgroundEffect,
  syncCustomBackground,
} from "./customBackground.js";
import { mountAurora } from "./aurora.js";

export function initializeLiquidGlassTheme(target: Window = window): void {
  const root = target.document.documentElement;
  const sync = (key: string | null) => {
    if (key === null || key === LIQUID_GLASS_STORAGE_KEY) {
      syncLiquidGlassClass(root, readLiquidGlassPreference(target.localStorage));
    }
    if (key === null || key === CUSTOM_BACKGROUND_STORAGE_KEY) {
      syncCustomBackground(root, readCustomBackground(target.localStorage));
    }
    if (
      key === null ||
      key === CUSTOM_BACKGROUND_BLUR_KEY ||
      key === CUSTOM_BACKGROUND_BRIGHTNESS_KEY
    ) {
      syncBackgroundEffect(root, readBackgroundEffect(target.localStorage));
    }
  };
  sync(null);
  target.addEventListener("storage", (event) => sync(event.key));
  // 极光画布随 html 上的 class 启停，玻璃/壁纸/主题变化都由它自己的观察器接管。
  mountAurora(target);
}
