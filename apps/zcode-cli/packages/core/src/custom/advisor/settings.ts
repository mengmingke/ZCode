import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { advisorSettingsSchema, type AdvisorSettings } from "@zcode/shared";

/**
 * 顾问配置文件的唯一路径推导。必须与桌面写入侧逐字一致（docs/custom/advisor.md §3.6）。
 *
 * 存储根与 CLI 实际存储根（cli/src/sea-runtime-tools.ts）一致：`ZCODE_STORAGE_DIR` 优先，
 * 否则 `homedir()/.zcode`，再补一层 `cli`。
 * 修复（2026-12-05）：旧实现回退到 `ZCODE_DATA_BASE_DIR`，但 CLI 存储根从不读该键；桌面给
 * agent 注入 `ZCODE_DATA_BASE_DIR=<app 数据目录>`（≠homedir）后，顾问会去该目录下找 advisor.json，
 * 而桌面写入侧与 CLI 存储都落在 homedir，路径分叉导致 agent 永远读不到配置、顾问静默禁用。
 */
export function resolveAdvisorSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  const storageRoot = env.ZCODE_STORAGE_DIR?.trim() || join(homedir(), ".zcode");
  const cliRoot = basename(storageRoot) === "cli" ? storageRoot : join(storageRoot, "cli");
  return join(cliRoot, "advisor.json");
}

/** 解析配置正文；JSON 非法或 schema 不符一律按关闭处理（默认关闭）。 */
export function parseAdvisorSettings(text: string): AdvisorSettings | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = advisorSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * 每次咨询时读：改文件下一次咨询即生效，不接 watch、不依赖 runtime 重建。
 * 文件缺失或损坏一律降级为默认关闭，绝不抛错。
 */
export async function readAdvisorSettings(
  env?: NodeJS.ProcessEnv,
): Promise<AdvisorSettings | undefined> {
  try {
    return parseAdvisorSettings(await readFile(resolveAdvisorSettingsPath(env), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * 注册期读：官方 hook runner 装配是同步函数，这里不能 await。
 * 只有「读得到且 enabled」才注册钩子；读不到一律按关闭处理。
 */
export function readAdvisorSettingsSync(env?: NodeJS.ProcessEnv): AdvisorSettings | undefined {
  try {
    return parseAdvisorSettings(readFileSync(resolveAdvisorSettingsPath(env), "utf8"));
  } catch {
    return undefined;
  }
}
