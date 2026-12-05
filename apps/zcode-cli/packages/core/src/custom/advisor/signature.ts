/**
 * 工具调用签名。口径逐字复制 runtime/helpers/model-anomaly.ts 的
 * buildRepeatedToolCallSignature / stableJson（那边是模块私有实现，未导出）。
 * 数组保序、对象按 key 排序，同输入同输出。
 */
export function buildAdvisorToolCallSignature(toolName: string, input: unknown): string {
  return `${JSON.stringify(toolName)}:${stableJson(input)}`;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}
