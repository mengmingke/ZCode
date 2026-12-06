import type { DesktopPetSettingsPort } from "./contract.js";

export const unavailablePetSettings: DesktopPetSettingsPort = {
  read: async () => ({ status: "unavailable" }),
  update: async () => ({ status: "unavailable" }),
  launch: async () => ({ status: "failed" }),
  openMaidGuide: async () => ({ success: false }),
  openConfigDir: async () => ({ success: false }),
  readScope: () => Promise.resolve({ status: "unavailable" as const }),
  updateScope: () => Promise.resolve({ status: "unavailable" as const }),
};
