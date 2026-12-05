import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsGroupCard } from "@/settings/SettingsPageParts.js";
import { LiquidGlassThemeRow } from "@/custom/liquid-glass-theme/index.js";
import type { CustomSettingsSectionProps } from "./contract.js";
import { customSettingsMessages } from "./messages.js";
import { AdvisorSettings } from "./AdvisorSettings.js";
import { PetSettings } from "./PetSettings.js";

export function CustomSettingsSection(props: CustomSettingsSectionProps) {
  const { locale } = useZCodeIntl();
  const messages = customSettingsMessages(locale);
  return (
    <div className="space-y-6">
      <section aria-label={messages.appearance} className="space-y-3">
        <h2 className="text-ui-lg font-semibold">{messages.appearance}</h2>
        <SettingsGroupCard>
          <LiquidGlassThemeRow {...props} />
        </SettingsGroupCard>
      </section>
      <section aria-label={messages.advisor} className="space-y-3">
        <h2 className="text-ui-lg font-semibold">{messages.advisor}</h2>
        <AdvisorSettings
          messages={messages}
          workspacePath={props.workspacePath}
          workspaceIdentity={props.workspaceIdentity}
        />
      </section>
      <section aria-label={messages.pets} className="space-y-3">
        <h2 className="text-ui-lg font-semibold">{messages.pets}</h2>
        <PetSettings messages={messages} />
      </section>
    </div>
  );
}
