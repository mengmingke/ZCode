export const customSettingsModule = {
  id: "custom-settings",
  requires: ["advisor-settings-protocol", "liquid-glass-theme", "pet-settings-protocol", "shared", "ui"],
  provides: ["custom-settings"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
