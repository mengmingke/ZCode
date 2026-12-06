import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HookEventName } from "@zcode/contracts";
import { defaultAdvisorSettings } from "@zcode/shared";
import type { HookRunner } from "../src/hooks/types.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import {
  parseAdvisorSettings,
  readAdvisorSettings,
  registerAdvisorHooks,
  resolveAdvisorSettingsPath,
} from "../src/custom/advisor/index.js";

const createdDirs: string[] = [];

afterEach(async () => {
  for (const dir of createdDirs.splice(0)) {
    await rm(dir, { force: true, recursive: true });
  }
  delete process.env.ZCODE_STORAGE_DIR;
});

async function makeStorageDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-"));
  createdDirs.push(dir);
  await mkdir(join(dir, "cli"), { recursive: true });
  return dir;
}

describe("advisor settings", () => {
  it("resolves the advisor settings path from the storage root", () => {
    expect(resolveAdvisorSettingsPath({ ZCODE_STORAGE_DIR: "C:\\store" })).toBe(
      join("C:\\store", "cli", "advisor.json"),
    );
    expect(resolveAdvisorSettingsPath({ ZCODE_STORAGE_DIR: "C:\\store\\cli" })).toBe(
      join("C:\\store\\cli", "advisor.json"),
    );
    // ZCODE_DATA_BASE_DIR 不参与 CLI 存储根解析（与 sea-runtime-tools 一致），必须被忽略，
    // 否则 agent 读取侧会偏离桌面写入侧/CLI 存储（都在 homedir），顾问静默禁用。
    expect(resolveAdvisorSettingsPath({ ZCODE_DATA_BASE_DIR: "C:\\data" })).toBe(
      join(homedir(), ".zcode", "cli", "advisor.json"),
    );
  });

  it("treats a missing or corrupted file as disabled", async () => {
    const dir = await makeStorageDir();
    process.env.ZCODE_STORAGE_DIR = dir;
    expect(await readAdvisorSettings()).toBeUndefined();

    await writeFile(join(dir, "cli", "advisor.json"), "{ not json", "utf8");
    expect(await readAdvisorSettings()).toBeUndefined();

    await writeFile(join(dir, "cli", "advisor.json"), JSON.stringify({ enabled: true }), "utf8");
    expect(await readAdvisorSettings()).toBeUndefined();
  });

  it("reads a valid settings file", async () => {
    const dir = await makeStorageDir();
    await writeFile(
      join(dir, "cli", "advisor.json"),
      JSON.stringify(defaultAdvisorSettings),
      "utf8",
    );
    process.env.ZCODE_STORAGE_DIR = dir;
    expect(await readAdvisorSettings()).toEqual(defaultAdvisorSettings);
  });

  it("parses settings and rejects invalid payloads", () => {
    expect(parseAdvisorSettings(JSON.stringify(defaultAdvisorSettings))).toEqual(
      defaultAdvisorSettings,
    );
    expect(parseAdvisorSettings("not json")).toBeUndefined();
    expect(parseAdvisorSettings(JSON.stringify({ enabled: true }))).toBeUndefined();
  });

  it("accepts a non-GLM advisor model (GLM restriction lifted 2026-12-05)", () => {
    const crossVendor = {
      ...defaultAdvisorSettings,
      model: {
        providerId: "account:alibaba-model-studio-cn",
        modelId: "qwen4-max",
        reasoningLevel: "high",
      },
    };
    const parsed = parseAdvisorSettings(JSON.stringify(crossVendor));
    expect(parsed?.model.modelId).toBe("qwen4-max");
  });

  it("omits only the legacy session limits and still rejects unknown keys and invalid turn limits", () => {
    const current = { ...defaultAdvisorSettings, enabled: true, perTurnBudget: 7 };
    const legacy = {
      ...current,
      perSessionBudget: 1,
      deepTier: { ...current.deepTier, perSessionBudget: 2 },
      commitmentTier: { ...current.commitmentTier, perSessionBudget: 3 },
    };
    expect(parseAdvisorSettings(JSON.stringify(legacy))).toEqual(current);
    expect(parseAdvisorSettings(JSON.stringify({ ...legacy, unexpected: true }))).toBeUndefined();
    expect(
      parseAdvisorSettings(
        JSON.stringify({ ...legacy, deepTier: { ...legacy.deepTier, unexpected: true } }),
      ),
    ).toBeUndefined();
    expect(
      parseAdvisorSettings(
        JSON.stringify({
          ...legacy,
          commitmentTier: { ...legacy.commitmentTier, perTurnBudget: 0 },
        }),
      ),
    ).toBeUndefined();
  });

  it("accepts a legacy deepTier without independent budgets (backward compatible)", () => {
    // 旧 advisor.json 的 deepTier 没有预算键：可选字段缺省仍能解析，不会静默禁用顾问。
    const legacy = {
      ...defaultAdvisorSettings,
      deepTier: { reasoningLevel: "high", maxOutputTokens: 2048 },
    };
    const parsed = parseAdvisorSettings(JSON.stringify(legacy));
    expect(parsed).toBeDefined();
    expect(parsed?.deepTier.perTurnBudget).toBeUndefined();
  });

  it("uses the shipped Advisor preset without enabling unconfigured installs", () => {
    expect(defaultAdvisorSettings).toEqual({
      enabled: false,
      model: {
        providerId: "account:bigmodel-individual-coding-plan",
        modelId: "GLM-5.4",
        reasoningLevel: "high",
      },
      intervalSteps: 10,
      perTurnBudget: 20,
      cooldownSteps: 3,
      minNewTokens: 2000,
      fastTier: { reasoningLevel: "low", maxOutputTokens: 2048 },
      deepTier: { reasoningLevel: "max", maxOutputTokens: 16384, perTurnBudget: 10 },
      commitmentTier: { perTurnBudget: 10 },
      timeoutMs: { fast: 60_000, deep: 120_000 },
    });
  });

  it("does not register hooks or create a runner when the advisor is disabled", async () => {
    // 显式隔离到空存储目录：配置文件缺失即禁用，不依赖宿主机真实 ~/.zcode 的状态。
    const dir = await makeStorageDir();
    process.env.ZCODE_STORAGE_DIR = dir;
    const register = vi.fn();
    const runner = { register, run: vi.fn() } as unknown as HookRunner;
    const createRunner = vi.fn(() => runner);
    const runtime = { sessionId: "session-advisor-off" } as unknown as AgentRuntimeInternal;

    const result = registerAdvisorHooks(runtime, "session-advisor-off", runner, createRunner);

    expect(result).toBe(runner);
    expect(register).not.toHaveBeenCalled();
    expect(createRunner).not.toHaveBeenCalled();
  });

  it("registers the advisor hooks when the advisor is enabled", async () => {
    const dir = await makeStorageDir();
    await writeFile(
      join(dir, "cli", "advisor.json"),
      JSON.stringify({ ...defaultAdvisorSettings, enabled: true }),
      "utf8",
    );
    process.env.ZCODE_STORAGE_DIR = dir;

    const register = vi.fn();
    const runner = { register, run: vi.fn() } as unknown as HookRunner;
    const runtime = { sessionId: "session-advisor-on" } as unknown as AgentRuntimeInternal;

    const result = registerAdvisorHooks(
      runtime,
      "session-advisor-on",
      runner,
      vi.fn(() => runner),
    );

    expect(result).toBe(runner);
    // 四个钩子：PreToolUse / Stop / PostToolUseFailure 触发咨询，PostToolUse 只清连败计数。
    expect(register).toHaveBeenCalledTimes(4);
    expect(register.mock.calls.map((call) => call[0].event)).toEqual([
      HookEventName.PreToolUse,
      HookEventName.Stop,
      HookEventName.PostToolUseFailure,
      HookEventName.PostToolUse,
    ]);
  });
});
