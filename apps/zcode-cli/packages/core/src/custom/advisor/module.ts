/**
 * cli-advisor 模块清单（architecture-governance managed 模块）。
 * 层：app。修改 requires 时同步更新 architecture-policy.yaml。
 */
export const cliAdvisorModule = {
  id: "cli-advisor",
  requires: ["shared", "tool-discovery", "zcode-cli"],
  provides: ["cli-advisor"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
