import { useState } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsGroupCard } from "@/settings/SettingsPageParts.js";
import { SegmentPill } from "@/settings/PluginStoreListView.js";
import { LiquidGlassThemeRow } from "@/custom/liquid-glass-theme/index.js";
import { AdvisorUsagePanel } from "@/custom/advisor-usage/index.js";
import type { CustomSettingsSectionProps } from "./contract.js";
import { customSettingsMessages } from "./messages.js";
import { AdvisorSettings } from "./AdvisorSettings.js";
import { PetSettings } from "./PetSettings.js";

const CUSTOM_SETTINGS_TAB_STORAGE_KEY = "zcode-custom-settings-tab";

type CustomSettingsTabId = "appearance" | "advisor" | "pets";

/** 二级菜单选择是纯 UI 偏好：存储不可用或值非法时回退「外观」，不阻断设置页。 */
function readStoredTab(): CustomSettingsTabId {
  if (typeof window === "undefined") return "appearance";
  try {
    const raw = window.localStorage.getItem(CUSTOM_SETTINGS_TAB_STORAGE_KEY);
    return raw === "advisor" || raw === "pets" ? raw : "appearance";
  } catch {
    return "appearance";
  }
}

function writeStoredTab(tab: CustomSettingsTabId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CUSTOM_SETTINGS_TAB_STORAGE_KEY, tab);
  } catch {
    // 记忆失败只影响下次回到哪个功能，不影响本次切换。
  }
}

/**
 * 「设置 → 自定义」：顶部横向分段胶囊二级菜单（外观 / 顾问 / 桌宠），一次只渲染所选功能。
 * 顾问分块里配置表单与顾问用量面板并列。规格见 docs/custom/custom-settings.md。
 */
export function CustomSettingsSection(props: CustomSettingsSectionProps) {
  const { locale } = useZCodeIntl();
  const messages = customSettingsMessages(locale);
  const [tab, setTab] = useState<CustomSettingsTabId>(readStoredTab);
  const tabs = [
    { id: "appearance" as const, label: messages.appearance },
    { id: "advisor" as const, label: messages.advisor },
    { id: "pets" as const, label: messages.pets },
  ];
  const selectTab = (next: CustomSettingsTabId) => {
    setTab(next);
    writeStoredTab(next);
  };

  return (
    <div className="space-y-6">
      <div role="group" aria-label={messages.title} className="flex flex-wrap items-center gap-1.5">
        {tabs.map((item) => (
          <SegmentPill
            key={item.id}
            active={tab === item.id}
            label={item.label}
            testId={`custom-settings-tab-${item.id}`}
            onClick={() => selectTab(item.id)}
          />
        ))}
      </div>
      {tab === "appearance" ? (
        <section aria-label={messages.appearance} className="space-y-3">
          <h2 className="text-ui-lg font-semibold">{messages.appearance}</h2>
          <SettingsGroupCard>
            <LiquidGlassThemeRow {...props} />
          </SettingsGroupCard>
        </section>
      ) : null}
      {tab === "advisor" ? (
        <section aria-label={messages.advisor} className="space-y-3">
          <h2 className="text-ui-lg font-semibold">{messages.advisor}</h2>
          <AdvisorSettings
            messages={messages}
            workspacePath={props.workspacePath}
            workspaceIdentity={props.workspaceIdentity}
          />
          <AdvisorUsagePanel />
        </section>
      ) : null}
      {tab === "pets" ? (
        <section aria-label={messages.pets} className="space-y-3">
          <h2 className="text-ui-lg font-semibold">{messages.pets}</h2>
          <PetSettings messages={messages} />
        </section>
      ) : null}
    </div>
  );
}
