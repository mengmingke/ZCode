/**
 * windows-git-discovery 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml。
 */
export const windowsGitDiscoveryModule = {
  id: "windows-git-discovery",
  requires: [],
  provides: ["windows-git-discovery"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
