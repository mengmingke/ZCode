import { useEffect, useState } from "react";
import type { Locale } from "@zcode/shared";
import { SettingsRow } from "@/settings/SettingsPageParts.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { resolveTheme } from "@/useTheme.js";
import type { LiquidGlassThemeRowProps } from "./contract.js";
import {
  isLiquidGlassActive,
  readLiquidGlassPreference,
  writeLiquidGlassPreference,
} from "./liquidGlassTheme.js";
import { CustomBackgroundRow } from "./CustomBackgroundRow.js";

type MessageId = "label" | "description";

// 自定义文案放模块内，按当前语言取值，不合并进官方语言文件（CUSTOM.md 第 5 节）。
const MESSAGES: Partial<Record<Locale, Record<MessageId, string>>> = {
  "zh-CN": {
    label: "液态玻璃",
    description: "在深色主题上叠加半透明玻璃表面与极光背景",
  },
  "en-US": {
    label: "Liquid Glass",
    description: "Layer translucent glass surfaces and an aurora backdrop over the dark theme",
  },
};

export function LiquidGlassThemeRow({ theme, setTheme }: LiquidGlassThemeRowProps) {
  const { locale } = useZCodeIntl();
  const messages = MESSAGES[locale] ?? MESSAGES["en-US"]!;
  const [preference, setPreference] = useState(() =>
    readLiquidGlassPreference(window.localStorage),
  );

  // 其他窗口切换开关时，<html> 的 class 由 模块的初始化入口同步，这里只跟住开关显示。
  useEffect(() => {
    const onStorage = () => setPreference(readLiquidGlassPreference(window.localStorage));
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const checked = isLiquidGlassActive(preference, resolveTheme(theme));

  const handleCheckedChange = (next: boolean) => {
    writeLiquidGlassPreference(next, window.localStorage, document.documentElement);
    setPreference(next);
    if (next) setTheme("zai-dark");
  };

  return (
    <>
      <SettingsRow
        label={messages.label}
        description={messages.description}
        control={
          <Switch
            data-testid="liquid-glass-switch"
            aria-label={messages.label}
            checked={checked}
            onCheckedChange={handleCheckedChange}
          />
        }
      />
      <CustomBackgroundRow />
    </>
  );
}
