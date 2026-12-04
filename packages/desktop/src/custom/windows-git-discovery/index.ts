export {
  appendDirToPathEnv,
  buildGitExeCandidatesFromInstallRoot,
  buildWindowsFallbackGitCandidates,
  ensureWindowsGitBinaryEnv,
  parseRegInstallPath,
} from "./discovery.js";
export type {
  WindowsGitDiscoveryLogger,
  WindowsGitDiscoveryOptions,
  WindowsGitDiscoveryResult,
  WindowsGitDiscoveryStatus,
} from "./contract.js";
