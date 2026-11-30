export const desktopPetSettingsModule = {
  id: "desktop-pet-settings",
  requires: ["pet-settings-protocol", "shared"],
  provides: ["desktop-pet-settings"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
