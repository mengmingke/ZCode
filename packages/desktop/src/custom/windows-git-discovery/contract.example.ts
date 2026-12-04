import type { WindowsGitDiscoveryOptions } from "./contract.js";

/** 主进程 app.whenReady() 早期调用，在 spawnHostProcess 前补齐 Windows 非 C 盘 Git 路径。 */
export const exampleWindowsGitDiscoveryOptions: WindowsGitDiscoveryOptions = {
  platform: "win32",
};
