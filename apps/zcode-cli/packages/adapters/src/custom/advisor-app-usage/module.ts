/**
 * cli-advisor-app-usage 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const advisorAppUsageModule = {
  id: "cli-advisor-app-usage",
  requires: ["zcode-cli"],
  provides: ["cli-advisor-app-usage"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
