/**
 * model-status-bar 模块清单（architecture-governance managed 模块）。
 * 层：ui。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const modelStatusBarModule = {
  id: "model-status-bar",
  requires: ["shared", "ui"],
  provides: ["model-status-bar"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
