export const desktopAdvisorSettingsModule = {
  id: "desktop-advisor-settings",
  requires: ["advisor-settings-protocol", "shared"],
  provides: ["desktop-advisor-settings"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
