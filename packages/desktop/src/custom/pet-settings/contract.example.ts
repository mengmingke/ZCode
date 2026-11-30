import type { DesktopPetSettingsPort } from "./contract.js";

export const unavailablePetSettings: DesktopPetSettingsPort = {
  read: async () => ({ status: "unavailable" }),
  update: async () => ({ status: "unavailable" }),
  launch: async () => ({ status: "failed" }),
};
