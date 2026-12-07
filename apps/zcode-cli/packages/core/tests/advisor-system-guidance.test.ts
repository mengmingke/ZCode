import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultAdvisorSettings } from "@zcode/shared";
import { ContextBuilder } from "../src/context/index.js";
import { createContextBuilderFromSnapshot } from "../src/runtime/methods/context.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import { applyAdvisorSystemGuidance } from "../src/custom/advisor/index.js";

const createdDirs: string[] = [];

afterEach(async () => {
  for (const dir of createdDirs.splice(0)) {
    await rm(dir, { force: true, recursive: true });
  }
  delete process.env.ZCODE_STORAGE_DIR;
});

async function makeStorageDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-guidance-"));
  createdDirs.push(dir);
  await mkdir(join(dir, "cli"), { recursive: true });
  return dir;
}

function writeEnabledSettings(dir: string, enabled: boolean): Promise<void> {
  return writeFile(
    join(dir, "cli", "advisor.json"),
    JSON.stringify({ ...defaultAdvisorSettings, enabled }),
    "utf8",
  );
}

const TEST_RUNTIME = () => ({}) as AgentRuntimeInternal;

function buildSystemMessages(runtime: AgentRuntimeInternal) {
  const builder = new ContextBuilder({
    workingDirectory: "G:/zcode",
    envInfo: {
      cwd: "G:/zcode",
      platform: "win32",
      shell: "bash",
      osVersion: "10",
      nodeVersion: process.version,
    },
  });
  applyAdvisorSystemGuidance(runtime, builder);
  return builder.build().systemMessages;
}

function buildSystemText(runtime: AgentRuntimeInternal): string {
  return buildSystemMessages(runtime)
    .map((message) => String(message.content))
    .join("\n");
}

describe("advisor system guidance", () => {
  it("injects the guidance section into the cached stable system body when enabled", async () => {
    const dir = await makeStorageDir();
    process.env.ZCODE_STORAGE_DIR = dir;
    await writeEnabledSettings(dir, true);
    const messages = buildSystemMessages(TEST_RUNTIME());
    const host = messages.find((message) =>
      String(message.content).includes("# Advisor consultation"),
    );
    expect(host).toBeDefined();
    // 指引段落进带 cacheControl 的 stable system 消息（非 "\n\n" 前缀的 dynamic 块，§7 缓存约束），
    // 且因 customSections 后挂而位于 stable body 末尾。
    expect(host?.cacheControl).toBeDefined();
    expect(String(host?.content).startsWith("\n\n")).toBe(false);
    expect(String(host?.content).trimEnd().endsWith("justify your choice.")).toBe(true);
    expect(String(host?.content)).toContain("ConsultAdvisor");
    // 三条可判定的触发条件（2026-12-06 用户裁决），不再是「真的不确定」这种主观判断。
    expect(String(host?.content)).toContain("two technical choices remain");
    expect(String(host?.content)).toContain(
      "hard to reverse or takes effect outside this workspace",
    );
    expect(String(host?.content)).toContain("planning a long task");
    // 不调用清单：能查的事实先查、偏好问用户、同一决策不重复问。
    expect(String(host?.content)).toContain("verify it first");
    expect(String(host?.content)).toContain("ask the user");
    expect(String(host?.content)).not.toContain("genuinely uncertain");
  });

  it("skips injection when the settings file is missing or disabled", async () => {
    const dir = await makeStorageDir();
    process.env.ZCODE_STORAGE_DIR = dir;
    await writeEnabledSettings(dir, false);
    expect(buildSystemText(TEST_RUNTIME())).not.toContain("# Advisor consultation");
    // 缺文件 = 关闭
    const emptyDir = await makeStorageDir();
    process.env.ZCODE_STORAGE_DIR = emptyDir;
    expect(buildSystemText(TEST_RUNTIME())).not.toContain("# Advisor consultation");
  });

  it("keeps the per-runtime snapshot stable across settings changes", async () => {
    const dir = await makeStorageDir();
    process.env.ZCODE_STORAGE_DIR = dir;
    await writeEnabledSettings(dir, true);
    const runtime = TEST_RUNTIME();
    expect(buildSystemText(runtime)).toContain("# Advisor consultation");
    // 会话中途改文件不改 system 字节（§3.7 缓存稳定承诺），下一 runtime 才重读。
    await writeEnabledSettings(dir, false);
    expect(buildSystemText(runtime)).toContain("# Advisor consultation");
    expect(buildSystemText(TEST_RUNTIME())).not.toContain("# Advisor consultation");
  });

  it("does not inject into the subagent context branch", async () => {
    const dir = await makeStorageDir();
    process.env.ZCODE_STORAGE_DIR = dir;
    await writeEnabledSettings(dir, true);
    // subagentContext 分支提前返回 SubagentContextBuilder（build() 不走 customSections），
    // 子代理有工具（注册门不按 taskType 过滤）但无指引段——既有缺口的回归锚。
    const runtime = {
      config: { subagentContext: { agentPrompt: "child prompt" } },
    } as AgentRuntimeInternal;
    const builder = createContextBuilderFromSnapshot.call(
      runtime,
      {
        workingDirectory: "G:/zcode",
        currentDate: "2026-12-06",
        envInfo: {
          cwd: "G:/zcode",
          platform: "win32",
          shell: "bash",
          osVersion: "10",
          nodeVersion: process.version,
        },
      },
      undefined,
      { persistEnvInfo: false },
    );
    const text = builder
      .build()
      .systemMessages.map((message) => String(message.content))
      .join("\n");
    expect(text).toContain("child prompt");
    expect(text).not.toContain("# Advisor consultation");
  });
});
