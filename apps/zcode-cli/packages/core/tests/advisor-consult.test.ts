import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HookEventName,
  SessionEventType,
  type HookInput,
  type ModelRequest,
  type ModelResult,
  type SessionEvent,
  type TraceContext,
} from "@zcode/contracts";
import { defaultAdvisorSettings, type AdvisorSettings } from "@zcode/shared";
import { createInMemoryHookRunner } from "../src/hooks/index.js";
import type { HookRegistration, HookRunner } from "../src/hooks/types.js";
import { createPermissionErrorResult } from "../src/tool/executor/errors.js";
import { withPlanExitDeniedTurnStop } from "../src/tool/executor/turn-control.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import {
  createRuntimeAssistantEntry,
  type RuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../src/agent/message-history.js";
import type { RegularTurnLoopState } from "../src/runtime/methods/turn-loop-state.js";
import {
  advisorRuntimeState,
  buildAdvisorProjection,
  createAdvisorConsultTool,
  parseAdvisorVerdict,
  readAdvisorSettings,
  registerAdvisorHooks,
  runAdvisorConsult,
  runAdvisorStepConsult,
  syncAdvisorTurnScope,
  type AdvisorConsultRequest,
} from "../src/custom/advisor/index.js";
import { createTestModelFactory } from "./test-runtime-model.js";

const createdDirs: string[] = [];

afterEach(async () => {
  for (const dir of createdDirs.splice(0)) {
    await rm(dir, { force: true, recursive: true });
  }
  delete process.env.ZCODE_STORAGE_DIR;
});

function emptyUsage() {
  return {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };
}

function advisorSettings(overrides: Partial<AdvisorSettings> = {}): AdvisorSettings {
  return {
    ...defaultAdvisorSettings,
    enabled: true,
    cooldownSteps: 0,
    minNewTokens: 0,
    model: { providerId: "zhipu", modelId: "glm-5.3", reasoningLevel: "high" },
    ...overrides,
  };
}

interface AdvisorFixture {
  addEntries: ReturnType<typeof vi.fn>;
  /** 权威历史：测试可以往里追加，模拟「历史只追加」。 */
  entries: RuntimeMessageEntry[];
  events: SessionEvent[];
  generateTextCalls: number;
  modelFactoryCalls: number;
  reasoningLevels: string[];
  runtime: AgentRuntimeInternal;
  usageFacts: Array<Record<string, unknown>>;
}

function createAdvisorFixture(
  options: {
    /** 前 N 次 appendEvent 抛错：模拟事件库不可用（appendEvent 在 events.ts 明确 rethrow）。 */
    appendEventFailures?: number;
    /** 借用历史抛错：模拟投影构造失败。 */
    borrowEntriesError?: Error;
    entries?: RuntimeMessageEntry[];
    generateText?: (request: ModelRequest) => Promise<ModelResult>;
    mainModel?: { providerId: string; modelId: string };
    /** 会话选择拿不到主模型：钩子镜像与会话选择都缺时必须跳过，绝不能自审。 */
    mainModelUnknown?: boolean;
    modelFactoryError?: Error;
    /** 用量库写入抛错：recordModelUsageFact 自己吞掉并记 warn，判定照常保留。 */
    recordUsageError?: Error;
    /** 记账函数自身抛错（读 sessionStore 就失败）：必须由顾问外层 try 兜成 unavailable。 */
    sessionStoreAccessError?: Error;
  } = {},
): AdvisorFixture {
  const events: SessionEvent[] = [];
  const usageFacts: Array<Record<string, unknown>> = [];
  const reasoningLevels: string[] = [];
  const addEntries = vi.fn();
  const entries = options.entries ?? [createRuntimeAssistantEntry("hello")];
  let appendFailuresLeft = options.appendEventFailures ?? 0;
  const fixture: AdvisorFixture = {
    addEntries,
    entries,
    events,
    generateTextCalls: 0,
    modelFactoryCalls: 0,
    reasoningLevels,
    runtime: undefined as unknown as AgentRuntimeInternal,
    usageFacts,
  };
  const modelFactory = createTestModelFactory({
    generateText: async (request, observation) => {
      fixture.generateTextCalls += 1;
      if (observation.model.options.reasoningLevel) {
        reasoningLevels.push(observation.model.options.reasoningLevel);
      }
      if (options.generateText) return options.generateText(request);
      return {
        text: '{"verdict":"approve","reason":"looks fine"}',
        finishReason: "stop",
        usage: emptyUsage(),
      };
    },
    reasoningLevels: ["low", "high"],
  });
  const runtime = {
    sessionId: "session-advisor",
    rootTraceContext: {
      traceId: "trace-advisor",
      sessionId: "session-advisor",
    } as TraceContext,
    shutdownSignal: new AbortController().signal,
    now: () => new Date(0),
    persistMessage: vi.fn(async () => {}),
    persistPart: vi.fn(async () => {}),
    config: { toolSearch: { mode: "off" } },
    sessionFeatures: new Set(),
    logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
    messageHistory: {
      addEntries,
      borrowReadOnlyRuntimeEntries: () => {
        if (options.borrowEntriesError) throw options.borrowEntriesError;
        return entries;
      },
    },
    createEvent: (type: SessionEventType, payload: unknown, traceContext: TraceContext) => ({
      id: `advisor-event-${events.length}`,
      payload,
      sequenceNumber: events.length,
      sessionId: "session-advisor",
      timestamp: new Date(),
      traceId: traceContext.traceId,
      type,
    }),
    appendEvent: async (event: SessionEvent) => {
      if (appendFailuresLeft > 0) {
        appendFailuresLeft -= 1;
        throw new Error("session event store unavailable");
      }
      events.push(event);
    },
    modelFactory: (input: Parameters<typeof modelFactory>[0]) => {
      fixture.modelFactoryCalls += 1;
      if (options.modelFactoryError) throw options.modelFactoryError;
      return modelFactory(input);
    },
    getSessionModelSelection: () =>
      options.mainModelUnknown
        ? undefined
        : (options.mainModel ?? { providerId: "test", modelId: "main-model" }),
    createModelStatusSink: () => ({
      publish: async () => {},
      [Symbol.dispose]: () => {},
    }),
    get sessionStore() {
      if (options.sessionStoreAccessError) throw options.sessionStoreAccessError;
      return {
        recordModelUsage: async (fact: Record<string, unknown>) => {
          if (options.recordUsageError) throw options.recordUsageError;
          usageFacts.push(fact);
        },
        upsertToolUsage: async () => {},
        upsertTurnUsage: async () => {},
        removeMessage: async () => {},
      };
    },
  } as unknown as AgentRuntimeInternal;
  fixture.runtime = runtime;
  return fixture;
}

function baseRequest(overrides: Partial<AdvisorConsultRequest> = {}): AdvisorConsultRequest {
  return {
    modelStep: 1,
    predicateMatched: true,
    question: "Should this proceed?",
    tier: "fast",
    trigger: "tool",
    ...overrides,
  };
}

function advisorEvents(events: SessionEvent[]) {
  return events.filter((event) => event.type === SessionEventType.AdvisorConsult);
}

function lastPayload(events: SessionEvent[]) {
  const payloads = advisorEvents(events).map((event) => event.payload as Record<string, unknown>);
  return payloads.at(-1);
}

/** 跳过现在只记 info 日志、不发事件（2026-12-05）：从 logger.info 调用里取最后一条跳过上下文。 */
function lastSkipLog(fixture: ReturnType<typeof createAdvisorFixture>) {
  const calls = vi.mocked(fixture.runtime.logger.info).mock.calls;
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const context = calls[index]?.[1] as Record<string, unknown> | undefined;
    if (context?.event === "advisor.consult.skipped") return context;
  }
  return undefined;
}

async function enableAdvisorStorage(
  settings: Partial<AdvisorSettings> = advisorSettings(),
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-"));
  createdDirs.push(dir);
  await mkdir(join(dir, "cli"), { recursive: true });
  await writeFile(join(dir, "cli", "advisor.json"), JSON.stringify(settings), "utf8");
  process.env.ZCODE_STORAGE_DIR = dir;
}

describe("advisor gates", () => {
  it("skips on the predicate gate", async () => {
    const fixture = createAdvisorFixture();
    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ predicateMatched: false }),
    );

    expect(outcome.state).toBe("skipped");
    expect(outcome.skipReason).toBe("predicate");
    expect(lastSkipLog(fixture)?.skipReason).toBe("predicate");
    expect(advisorEvents(fixture.events)).toHaveLength(0);
  });

  it("skips a repeated tool signature", async () => {
    const fixture = createAdvisorFixture();
    const state = advisorRuntimeState(fixture.runtime);
    state.judgedSignatures.add("seen");

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ signature: "seen" }),
    );

    expect(outcome.skipReason).toBe("duplicate-signature");
  });

  it("skips a batch that already consulted", async () => {
    const fixture = createAdvisorFixture();
    const state = advisorRuntimeState(fixture.runtime);
    state.batchLeaseKey = "batch-1";

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ batchKey: "batch-1" }),
    );

    expect(outcome.skipReason).toBe("batch-lease");
  });

  it("skips while another consultation is in flight", async () => {
    const fixture = createAdvisorFixture();
    advisorRuntimeState(fixture.runtime).inFlight = true;

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.skipReason).toBe("in-flight");
  });

  it("skips when too few new tokens arrived", async () => {
    const fixture = createAdvisorFixture();
    const state = advisorRuntimeState(fixture.runtime);
    state.lastConsultTokens = 1_000_000;

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings({ minNewTokens: 2000 }),
      baseRequest(),
    );

    expect(outcome.skipReason).toBe("min-new-tokens");
  });

  it("skips during the cooldown window", async () => {
    const fixture = createAdvisorFixture();
    const state = advisorRuntimeState(fixture.runtime);
    state.lastConsultModelStep = 5;

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings({ cooldownSteps: 3 }),
      baseRequest({ modelStep: 6 }),
    );

    expect(outcome.skipReason).toBe("cooldown");
  });

  it("skips when the turn budget is exhausted", async () => {
    const fixture = createAdvisorFixture();
    const state = advisorRuntimeState(fixture.runtime);
    state.turnConsultCount = 3;

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings({ perTurnBudget: 3 }),
      baseRequest(),
    );

    expect(outcome.skipReason).toBe("turn-budget");
  });

  it("skips when the projection did not change", async () => {
    const entries = [createRuntimeAssistantEntry("hello")];
    const fixture = createAdvisorFixture({ entries });
    const state = advisorRuntimeState(fixture.runtime);
    state.lastProjectionHash = buildAdvisorProjection(entries).hash;

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.skipReason).toBe("projection-unchanged");
  });
});

describe("advisor consultation", () => {
  it("skips when the advisor model equals the main model", async () => {
    const fixture = createAdvisorFixture({
      mainModel: { providerId: "zhipu", modelId: "glm-5.3" },
    });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("skipped");
    expect(outcome.skipReason).toBe("same-model");
    expect(fixture.generateTextCalls).toBe(0);
  });

  it("falls back to the catalog reasoning level when the configured tier is unknown", async () => {
    const fixture = createAdvisorFixture();

    await runAdvisorConsult(
      fixture.runtime,
      advisorSettings({
        fastTier: { maxOutputTokens: 150, reasoningLevel: "medium" },
      }),
      baseRequest({ tier: "fast" }),
    );

    expect(fixture.reasoningLevels).toEqual(["low"]);
  });

  it("fails open when the model factory throws and never falls back to the main model", async () => {
    const fixture = createAdvisorFixture({
      modelFactoryError: new Error("advisor model unavailable"),
    });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("unavailable");
    // 模型没建出来：按「模型不可用」记账，区别于请求发出后的 request-failed。
    expect(outcome.skipReason).toBe("model-unavailable");
    expect(fixture.generateTextCalls).toBe(0);
    expect(lastPayload(fixture.events)?.state).toBe("unavailable");
  });

  it("fails open when the model request throws and records advisor usage", async () => {
    const fixture = createAdvisorFixture({
      generateText: async () => {
        throw new Error("provider exploded");
      },
    });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("unavailable");
    expect(fixture.usageFacts).toHaveLength(1);
    expect(fixture.usageFacts[0]?.querySource).toBe("advisor");
    expect(fixture.usageFacts[0]?.status).toBe("error");
  });

  it("records advisor usage on success", async () => {
    const fixture = createAdvisorFixture();

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("approved");
    expect(fixture.usageFacts).toHaveLength(1);
    expect(fixture.usageFacts[0]?.querySource).toBe("advisor");
    expect(fixture.usageFacts[0]?.status).toBe("completed");
  });

  it("gives each consult a unique usage span so rows do not overwrite", async () => {
    const fixture = createAdvisorFixture();
    const settings = advisorSettings();
    await runAdvisorConsult(fixture.runtime, settings, baseRequest());
    // 清掉 freshness 闸门让第二次咨询能发出（夹具投影静态不变）；预算分档后深审/快判各计各的。
    const state = advisorRuntimeState(fixture.runtime);
    state.lastProjectionHash = undefined;
    state.lastConsultTokens = undefined;
    state.lastConsultModelStep = undefined;
    await runAdvisorConsult(fixture.runtime, settings, baseRequest({ modelStep: 9 }));

    expect(fixture.usageFacts).toHaveLength(2);
    const spans = fixture.usageFacts.map((fact) => fact.spanID);
    // 行 id 由 spanId 派生：span 唯一即行 id 唯一，不再 last-write-wins 互相覆盖（2026-12-05）。
    expect(spans[0]).not.toBe(spans[1]);
    expect(new Set(spans).size).toBe(2);
  });

  it("emits a consulting event before the terminal state", async () => {
    const fixture = createAdvisorFixture();

    await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    const states = advisorEvents(fixture.events).map(
      (event) => (event.payload as Record<string, unknown>).state,
    );
    expect(states).toEqual(["consulting", "approved"]);
  });

  it("skips when the main model identity is unknown", async () => {
    const fixture = createAdvisorFixture({ mainModelUnknown: true });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("skipped");
    // 「没法比较」不等于「可以自审」：主模型未知时必须跳过。
    expect(outcome.skipReason).toBe("main-model-unknown");
    expect(fixture.modelFactoryCalls).toBe(0);
    expect(fixture.generateTextCalls).toBe(0);
  });

  it("does not carry a self-made sequence in the payload", async () => {
    const fixture = createAdvisorFixture();

    await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    const events = advisorEvents(fixture.events);
    expect(events).toHaveLength(2);
    for (const event of events) {
      // 序号权威源是事件日志信封；顾问自造的 per-runtime 序号会在重启后从 1 重来。
      expect((event.payload as Record<string, unknown>).sequence).toBeUndefined();
      expect(typeof event.sequenceNumber).toBe("number");
    }
  });

  it("keeps the in-flight lease of a running consultation when another trigger is skipped", async () => {
    const fixture = createAdvisorFixture();
    const state = advisorRuntimeState(fixture.runtime);
    state.inFlight = true;

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.skipReason).toBe("in-flight");
    // 跳过路径也会走 finally：不能顺手把另一个正在跑的咨询的租约复位掉。
    expect(state.inFlight).toBe(true);
  });

  it("does not register the dedupe signature for a failed consultation", async () => {
    const fixture = createAdvisorFixture({
      generateText: async () => {
        throw new Error("provider exploded");
      },
    });
    const state = advisorRuntimeState(fixture.runtime);

    const first = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ signature: "sig-1" }),
    );

    expect(first.state).toBe("unavailable");
    // 失败的咨询没有「判过」，同一签名可以重试。
    expect(state.judgedSignatures.has("sig-1")).toBe(false);

    // 历史只追加：投影变了才不会被「投影哈希未变」闸挡下。
    fixture.entries.push(createRuntimeAssistantEntry("more history"));

    const second = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ signature: "sig-1" }),
    );

    expect(second.state).toBe("unavailable");
    expect(fixture.generateTextCalls).toBe(2);
  });

  it.each([
    ["fast", "tool", "turnConsultCount"],
    ["deep", "stop", "turnDeepConsultCount"],
    ["deep", "plan", "turnCommitmentCount"],
  ] as const)(
    "repairs a prose-only %s %s reply within the same consultation",
    async (tier, trigger, turn) => {
      const generateText = vi
        .fn<(request: ModelRequest) => Promise<ModelResult>>()
        .mockResolvedValueOnce({
          text: "The recent work is on track, but the verification evidence is incomplete.",
          finishReason: "stop",
          usage: { ...emptyUsage(), inputTokens: 80, outputTokens: 35, totalTokens: 115 },
        })
        .mockResolvedValueOnce({
          text:
            tier === "fast"
              ? '{"verdict":"reject","reason":"Complete the verification first"}'
              : '{"verdict":"reject","gap":"No verification","change":"Run the checks","next":"Review results"}',
          finishReason: "stop",
          usage: { ...emptyUsage(), inputTokens: 82, outputTokens: 20, totalTokens: 102 },
        });
      const fixture = createAdvisorFixture({ generateText });

      const outcome = await runAdvisorConsult(
        fixture.runtime,
        advisorSettings(),
        baseRequest({ tier, trigger, signature: "sig-format" }),
      );

      expect(outcome).toMatchObject({
        state: "rejected",
        verdict: "reject",
        adviceText:
          tier === "fast"
            ? "Complete the verification first"
            : "Missing: No verification\nChange: Run the checks\nThen continue: Review results",
        usage: { input: 162, output: 55 },
      });
      expect(generateText).toHaveBeenCalledTimes(2);
      const [first, second] = generateText.mock.calls.map(([request]) => request);
      expect(first.abortSignal).toBeDefined();
      expect(second.abortSignal).toBe(first.abortSignal);
      expect(first.messages.at(-1)?.content).toContain('Use "verdict" as the first key');
      expect(second.messages.slice(0, -1)).toEqual(first.messages.slice(0, -1));
      expect(second.messages.at(-1)?.content).toContain(
        "The previous reply did not contain a usable verdict.",
      );
      expect(second.messages.at(-1)?.content).not.toContain(
        "the verification evidence is incomplete",
      );
      const terminal = lastPayload(fixture.events);
      expect(terminal).toMatchObject({ state: "rejected", usage: outcome.usage });
      expect(advisorEvents(fixture.events).map((event) => event.payload)).toMatchObject([
        { consultId: terminal?.consultId, state: "consulting" },
        { consultId: terminal?.consultId, state: "rejected" },
      ]);
      expect(fixture.usageFacts).toMatchObject([
        {
          logicalRequestId: terminal?.consultId,
          attemptIndex: 0,
          status: "completed",
          outputTokens: 35,
        },
        {
          logicalRequestId: terminal?.consultId,
          attemptIndex: 1,
          status: "completed",
          outputTokens: 20,
        },
      ]);
      expect(new Set(fixture.usageFacts.map((fact) => fact.id)).size).toBe(2);
      expect(advisorRuntimeState(fixture.runtime)).toMatchObject({
        [turn]: 2,
        inFlight: false,
      });
    },
  );

  it("sends only the advisor identity as system and keeps history evidence", async () => {
    const generateText = vi
      .fn<(request: ModelRequest) => Promise<ModelResult>>()
      .mockResolvedValue({
        text: '{"verdict":"approve"}',
        finishReason: "stop",
        usage: emptyUsage(),
      });
    const fixture = createAdvisorFixture({
      generateText,
      entries: [
        { message: { role: "system", content: "You are ZCode" } },
        { message: { role: "system", content: "# Advisor consultation" } },
        { message: { role: "user", content: "Compare both choices" } },
        {
          kind: "attachment",
          metadata: { source: "tool_hook_context" },
          content: "Evidence from review",
        },
        createRuntimeAssistantEntry("Both choices passed"),
      ],
    });
    await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ trigger: "active", tier: "deep" }),
    );
    const [{ messages, tools }] = generateText.mock.calls[0]!;
    expect(tools).toEqual([]);
    expect(messages.filter((m) => m.role === "system").map((m) => m.content)).toEqual([
      expect.stringContaining("You are the Advisor:"),
    ]);
    expect(JSON.stringify(messages)).not.toMatch(/You are ZCode|# Advisor consultation/);
    expect(JSON.stringify(messages)).toContain("Evidence from review");
    // 提醒来源会被通用投影提升为中途 system；顾问侧只能以材料身份出现。
    expect(
      messages.find(
        (m) => typeof m.content === "string" && m.content.includes("Evidence from review"),
      )?.role,
    ).toBe("user");
    expect(messages).toContainEqual(
      expect.objectContaining({ role: "assistant", content: "Both choices passed" }),
    );
    expect(messages.at(-1)?.content).toContain("Should this proceed?");
  });

  it.each([true, false])(
    "rejects unsolicited calls even alongside a verdict; repair succeeds: %s",
    async (repairSucceeds) => {
      const invalid = {
        text: '{"verdict":"approve"}',
        finishReason: "stop",
        toolCalls: [{ id: "bad", name: "TaskOutput", input: {} }],
        usage: emptyUsage(),
      };
      const generateText = vi
        .fn<(request: ModelRequest) => Promise<ModelResult>>()
        .mockResolvedValueOnce(invalid)
        .mockResolvedValueOnce(
          repairSucceeds
            ? {
                text: '{"verdict":"advise","change":"Compare matched cases"}',
                finishReason: "stop",
                usage: emptyUsage(),
              }
            : { text: "", finishReason: "tool-calls", usage: emptyUsage() },
        );
      const fixture = createAdvisorFixture({ generateText });
      const outcome = await runAdvisorConsult(
        fixture.runtime,
        advisorSettings(),
        baseRequest({ trigger: "active", tier: "deep" }),
      );
      expect(generateText).toHaveBeenCalledTimes(2);
      expect(generateText.mock.calls[1]![0].messages.at(-1)?.content).toContain(
        "Do not call tools",
      );
      expect(outcome).toMatchObject(
        repairSucceeds
          ? { verdict: "advise", adviceText: "Change: Compare matched cases" }
          : { state: "unavailable", skipReason: "unexpected-tool-calls" },
      );
    },
  );

  it("records a visible skipped event for a gated active consult and stays silent for passive ones", async () => {
    const active = createAdvisorFixture();
    advisorRuntimeState(active.runtime).inFlight = true;

    const activeOutcome = await runAdvisorConsult(
      active.runtime,
      advisorSettings(),
      baseRequest({ trigger: "active", tier: "deep" }),
    );

    expect(activeOutcome).toMatchObject({ state: "skipped", skipReason: "in-flight" });
    // 模型明确请教却被闸门拦下：面板要能看到「已跳过」+ 原因。
    expect(advisorEvents(active.events).map((event) => event.payload)).toMatchObject([
      { trigger: "active", tier: "deep", state: "skipped", skipReason: "in-flight" },
    ]);

    const passive = createAdvisorFixture();
    advisorRuntimeState(passive.runtime).inFlight = true;

    const passiveOutcome = await runAdvisorConsult(
      passive.runtime,
      advisorSettings(),
      baseRequest(),
    );

    expect(passiveOutcome.skipReason).toBe("in-flight");
    // 自动把关的跳过仍只记日志，不发事件（避免弹框刷屏）。
    expect(advisorEvents(passive.events)).toHaveLength(0);
  });

  it("records a visible skipped event when the active consult hits the same model", async () => {
    const fixture = createAdvisorFixture({
      mainModel: { providerId: "zhipu", modelId: "glm-5.3" },
    });

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ trigger: "active", tier: "deep" }),
    );

    expect(outcome.skipReason).toBe("same-model");
    expect(lastPayload(fixture.events)).toMatchObject({
      trigger: "active",
      state: "skipped",
      skipReason: "same-model",
    });
  });

  it("waits longer than the deep deadline: the tool timeout follows the configured deep timeout", async () => {
    await enableAdvisorStorage(advisorSettings({ timeoutMs: { fast: 60_000, deep: 240_000 } }));
    const tool = createAdvisorConsultTool(createAdvisorFixture().runtime);

    // 固定 120s 会早于深审自身时限把工具砍掉；现在按现配置解析，留 15s 让顾问自己报超时。
    expect(tool.metadata.timeoutMs).toBe(255_000);
    expect(tool.resolveTimeoutBudgetMs?.({}, undefined)).toBe(255_000);

    await enableAdvisorStorage(advisorSettings({ timeoutMs: { fast: 60_000, deep: 600_000 } }));
    expect(tool.resolveTimeoutBudgetMs?.({}, undefined)).toBe(615_000);
  });

  it("records a visible skipped event when the tool entry rejects the call", async () => {
    const context = { toolCallId: "call-1", abortSignal: new AbortController().signal } as never;
    await enableAdvisorStorage(advisorSettings({ enabled: false }));
    const disabled = createAdvisorFixture();

    const disabledResult = await createAdvisorConsultTool(disabled.runtime).handler(
      { question: "Which owner?" },
      context,
    );

    expect(disabledResult).toMatchObject({ state: "skipped", skipReason: "advisor-disabled" });
    expect(lastPayload(disabled.events)).toMatchObject({
      trigger: "active",
      tier: "deep",
      state: "skipped",
      skipReason: "advisor-disabled",
    });

    await enableAdvisorStorage(advisorSettings());
    const empty = createAdvisorFixture();

    const emptyResult = await createAdvisorConsultTool(empty.runtime).handler(
      { question: "   " },
      context,
    );

    expect(emptyResult).toMatchObject({ state: "skipped", skipReason: "empty-question" });
    expect(lastPayload(empty.events)).toMatchObject({
      trigger: "active",
      state: "skipped",
      skipReason: "empty-question",
    });
  });

  it("does not spend a format repair beyond the turn budget", async () => {
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: "No explicit decision",
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings({ perTurnBudget: 1 }),
      baseRequest(),
    );

    expect(outcome).toMatchObject({ state: "unavailable", skipReason: "unparseable-response" });
    expect(outcome.verdict).toBeUndefined();
    expect(fixture.generateTextCalls).toBe(1);
    expect(advisorRuntimeState(fixture.runtime).turnConsultCount).toBe(1);
  });

  it("does not attempt a format repair after the original consultation is cancelled", async () => {
    const controller = new AbortController();
    const fixture = createAdvisorFixture({
      generateText: async () => {
        controller.abort();
        return { text: "No explicit decision", finishReason: "stop", usage: emptyUsage() };
      },
    });

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ abortSignal: controller.signal }),
    );

    expect(outcome).toMatchObject({ state: "unavailable", skipReason: "aborted" });
    expect(outcome.verdict).toBeUndefined();
    expect(fixture.generateTextCalls).toBe(1);
    expect(advisorRuntimeState(fixture.runtime).turnConsultCount).toBe(1);
  });

  it("does not start a format repair in the next turn for a late reply", async () => {
    const generateText = vi.fn<(request: ModelRequest) => Promise<ModelResult>>();
    const fixture = createAdvisorFixture({ generateText });
    const state = advisorRuntimeState(fixture.runtime);
    syncAdvisorTurnScope(state, "turn-1");
    generateText.mockImplementationOnce(async () => {
      syncAdvisorTurnScope(state, "turn-2");
      return { text: "No explicit decision", finishReason: "stop", usage: emptyUsage() };
    });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome).toMatchObject({ state: "unavailable", skipReason: "aborted" });
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(state.turnConsultCount).toBe(0);
    expect(state.inFlight).toBe(false);
  });

  it("preserves completed usage if the format repair times out", async () => {
    const generateText = vi
      .fn<(request: ModelRequest) => Promise<ModelResult>>()
      .mockResolvedValueOnce({
        text: "This needs more evidence.",
        finishReason: "stop",
        usage: { ...emptyUsage(), outputTokens: 15, totalTokens: 15 },
      })
      .mockRejectedValueOnce(new DOMException("advisor deadline", "TimeoutError"));
    const fixture = createAdvisorFixture({ generateText });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome).toMatchObject({
      state: "unavailable",
      skipReason: "timeout",
      usage: { output: 15 },
    });
    expect(outcome.verdict).toBeUndefined();
    expect(lastPayload(fixture.events)).toMatchObject({
      state: "unavailable",
      usage: { output: 15 },
    });
    expect(fixture.usageFacts).toMatchObject([
      { attemptIndex: 0, status: "completed", outputTokens: 15 },
      { attemptIndex: 1, status: "error" },
    ]);
    expect(advisorRuntimeState(fixture.runtime)).toMatchObject({
      turnConsultCount: 2,
      inFlight: false,
    });
  });

  it("does not register the dedupe signature for an unparseable verdict", async () => {
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: "not json at all",
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const state = advisorRuntimeState(fixture.runtime);

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ signature: "sig-unparseable" }),
    );

    expect(outcome).toMatchObject({ state: "unavailable", skipReason: "unparseable-response" });
    expect(outcome.verdict).toBeUndefined();
    expect(fixture.generateTextCalls).toBe(2);
    expect(state.judgedSignatures.has("sig-unparseable")).toBe(false);
    expect(state.turnConsultCount).toBe(2);
  });

  it("registers the dedupe signature once a verdict is parsed", async () => {
    const fixture = createAdvisorFixture();
    const state = advisorRuntimeState(fixture.runtime);

    await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ signature: "sig-ok" }),
    );

    expect(state.judgedSignatures.has("sig-ok")).toBe(true);
  });

  it("counts a failed request against its own turn budget but not the Stop budget", async () => {
    let calls = 0;
    const fixture = createAdvisorFixture({
      generateText: async () => {
        calls += 1;
        if (calls === 1) throw new Error("model request failed");
        return {
          text: '{"verdict":"approve","reason":"ok"}',
          finishReason: "stop",
          usage: emptyUsage(),
        };
      },
    });
    const settings = advisorSettings({ perTurnBudget: 1 });
    const state = advisorRuntimeState(fixture.runtime);

    const failed = await runAdvisorConsult(fixture.runtime, settings, baseRequest());
    expect(failed.state).toBe("unavailable");
    expect(state.turnConsultCount).toBe(1);
    const retry = await runAdvisorConsult(fixture.runtime, settings, baseRequest());
    expect(retry.skipReason).toBe("turn-budget");
    expect(fixture.generateTextCalls).toBe(1);

    const stop = await runAdvisorConsult(
      fixture.runtime,
      settings,
      baseRequest({ modelStep: 9, tier: "deep", trigger: "stop" }),
    );
    expect(stop.state).toBe("approved");
    expect(state.turnDeepConsultCount).toBe(1);
    expect(state.turnConsultCount).toBe(1);
  });

  it("deep review still consults when the fast turn budget is exhausted", async () => {
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"approve","reason":"ok"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const settings = advisorSettings({ perTurnBudget: 1 });
    const state = advisorRuntimeState(fixture.runtime);
    // 快判每轮预算已被吃光（装机版深审饿死的根因）：深审用独立预算，仍须把关。
    state.turnConsultCount = settings.perTurnBudget;

    const stop = await runAdvisorConsult(
      fixture.runtime,
      settings,
      baseRequest({ modelStep: 9, tier: "deep", trigger: "stop" }),
    );

    expect(stop.state).toBe("approved");
    expect(state.turnDeepConsultCount).toBe(1);
    expect(state.turnConsultCount).toBe(settings.perTurnBudget);
  });

  it("deep stop review bypasses the fast freshness gates (min-new-tokens/cooldown)", async () => {
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"approve","reason":"ok"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const state = advisorRuntimeState(fixture.runtime);
    // 制造快判必被新鲜度闸挡下的状态：增量不足、冷却不足（dev 实测深审曾因此被跳过）。
    state.lastConsultTokens = Number.MAX_SAFE_INTEGER;
    state.lastConsultModelStep = 999;

    const fast = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ modelStep: 9 }),
    );
    expect(fast.skipReason).toBe("min-new-tokens");

    // 深审豁免新鲜度闸：回复前把关仍运行（防重复靠独立预算 + stopHookActive/签名）。
    const deep = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings(),
      baseRequest({ modelStep: 9, tier: "deep", trigger: "stop" }),
    );
    expect(deep.state).toBe("approved");
    expect(state.turnDeepConsultCount).toBe(1);
  });

  it("counts the truncated response without starting a format repair", async () => {
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: "no json here",
        finishReason: "length",
        usage: emptyUsage(),
      }),
    });
    const state = advisorRuntimeState(fixture.runtime);

    const outcome = await runAdvisorConsult(
      fixture.runtime,
      advisorSettings({ perTurnBudget: 1 }),
      baseRequest(),
    );

    expect(outcome.skipReason).toBe("unparseable-response");
    expect(fixture.generateTextCalls).toBe(1);
    expect(state.turnConsultCount).toBe(1);
  });

  it("does not change the turn budget when the failure precedes the request", async () => {
    const fixture = createAdvisorFixture({ borrowEntriesError: new Error("history unavailable") });
    const state = advisorRuntimeState(fixture.runtime);
    state.turnConsultCount = 2;

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("unavailable");
    expect(state.turnConsultCount).toBe(2);
  });

  it("fails open when the consulting event cannot be persisted", async () => {
    const fixture = createAdvisorFixture({ appendEventFailures: 1 });
    const state = advisorRuntimeState(fixture.runtime);

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("unavailable");
    // 请求还没发出就失败：顾问自身故障，不是模型不可用。
    expect(outcome.skipReason).toBe("internal-error");
    expect(fixture.generateTextCalls).toBe(0);
    // in-flight 必须在 finally 复位，否则顾问在本 runtime 内永久静默。
    expect(state.inFlight).toBe(false);
    expect(lastPayload(fixture.events)?.state).toBe("unavailable");
  });

  it("fails open when every event append fails and never throws to the caller", async () => {
    const fixture = createAdvisorFixture({ appendEventFailures: 10 });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("unavailable");
    expect(outcome.skipReason).toBe("internal-error");
    expect(fixture.events).toHaveLength(0);
    expect(advisorRuntimeState(fixture.runtime).inFlight).toBe(false);
  });

  it("fails open when the projection cannot be built", async () => {
    const fixture = createAdvisorFixture({ borrowEntriesError: new Error("history unavailable") });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("unavailable");
    expect(outcome.skipReason).toBe("internal-error");
    expect(fixture.generateTextCalls).toBe(0);
  });

  it("keeps the verdict when the advisor usage ledger write fails", async () => {
    const fixture = createAdvisorFixture({ recordUsageError: new Error("usage store down") });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    // recordModelUsageFact 自己吞掉写入错误并记 warn：不能因为记账丢一份已经到手的判定。
    expect(outcome.state).toBe("approved");
    expect(fixture.usageFacts).toHaveLength(0);
    expect(lastPayload(fixture.events)?.state).toBe("approved");
  });

  it("fails open when the usage recorder itself throws", async () => {
    const fixture = createAdvisorFixture({
      sessionStoreAccessError: new Error("usage recorder broken"),
    });

    const outcome = await runAdvisorConsult(fixture.runtime, advisorSettings(), baseRequest());

    expect(outcome.state).toBe("unavailable");
    expect(outcome.skipReason).toBe("request-failed");
    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.state).toBe("unavailable");
  });
});

describe("advisor verdict parsing", () => {
  it("parses a complete verdict JSON", () => {
    const verdict = parseAdvisorVerdict('{"verdict":"advise","reason":"check the diff"}');
    expect(verdict?.verdict).toBe("advise");
    expect(verdict?.reason).toBe("check the diff");
  });

  it("salvages the verdict from a truncated reply but drops the half-written reason", () => {
    const verdict = parseAdvisorVerdict('{"verdict":"reject","reason":"the command deletes');
    expect(verdict?.verdict).toBe("reject");
    expect(verdict?.reason).toBeUndefined();
  });

  it("salvages a complete reason even when the JSON tail is cut", () => {
    const verdict = parseAdvisorVerdict('{"verdict":"approve","reason":"looks fine","extra":"cut');
    expect(verdict?.verdict).toBe("approve");
    expect(verdict?.reason).toBe("looks fine");
  });

  it("returns undefined when no verdict key survives the truncation", () => {
    expect(parseAdvisorVerdict('{"verdict":"appr')).toBeUndefined();
  });
});

describe("advisor hook mapping", () => {
  it("reviews a plan submission with legacy settings missing commitmentTier", async () => {
    const legacy: Partial<AdvisorSettings> = advisorSettings();
    delete legacy.commitmentTier;
    await enableAdvisorStorage(legacy);
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    await runner.run(
      preToolUseInput({
        riskLevel: "low",
        toolName: "ExitPlanMode",
        toolInput: { plan: "1. implement A" },
      }),
    );

    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)).toMatchObject({
      trigger: "plan",
      tier: "deep",
      state: "approved",
    });
  });

  it("denies a high-risk tool when the advisor rejects it", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"reject","reason":"dangerous rewrite"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(preToolUseInput({ riskLevel: "high" }));

    expect(result.permissionBehavior).toBe("deny");
    expect(result.hookPermissionDecisionReason).toContain("dangerous rewrite");
  });

  it("registers advisor hooks with a top-level watchdog timeout above the runner default", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture();
    // 修复回归守卫：钩子运行器只认注册对象顶层 timeoutMs（缺省 60s），descriptor.timeoutMs
    // 只是展示元数据；顶层缺失会让深审在 60s 被运行器截断（见 spec §12.10）。
    const captured: HookRegistration[] = [];
    const runner = {
      register: (registration: HookRegistration) => captured.push(registration),
    } as unknown as HookRunner;
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    expect(captured).toHaveLength(4);
    for (const registration of captured) {
      expect(registration.timeoutMs).toBeGreaterThan(60_000);
    }
  });

  it("deep-reviews an ExitPlanMode call and denies the approval dialog on reject", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"reject","gap":"requirement X uncovered","change":"add it","next":"revise the plan"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(
      preToolUseInput({
        riskLevel: "low",
        toolName: "ExitPlanMode",
        toolInput: { plan: "1. implement A" },
      }),
    );

    expect(result.permissionBehavior).toBe("deny");
    expect(result.hookPermissionDecisionReason).toContain("requirement X");
    expect(result.hookPermissionDecisionReasonSource).toBe("plan_approval_feedback");
    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.trigger).toBe("plan");
    expect(lastPayload(fixture.events)?.tier).toBe("deep");
  });

  it("routes an advisor plan deny into the in-turn revision feedback branch", () => {
    const toolCall = { id: "call-plan-deny", name: "ExitPlanMode" } as Parameters<
      typeof createPermissionErrorResult
    >[0];
    const denyResult = createPermissionErrorResult(
      toolCall,
      "Advisor rejected the plan. Revise it accordingly and resubmit via ExitPlanMode. Feedback: missing tests",
      { source: "hook.PreToolUse", reasonSource: "plan_approval_feedback" },
    );
    const routed = withPlanExitDeniedTurnStop(denyResult, {
      mode: "plan",
      planEnabled: true,
      toolName: "ExitPlanMode",
    });

    expect(routed.followUpUserInput?.reasonSource).toBe("plan_approval_feedback");
    expect(routed.followUpUserInput?.input).toContain("Advisor rejected the plan");
    expect(routed.modelContent).toBe("The plan was not approved.");
  });

  it("stops the turn for an ExitPlanMode hook deny without a feedback source", () => {
    const toolCall = { id: "call-plan-deny-plain", name: "ExitPlanMode" } as Parameters<
      typeof createPermissionErrorResult
    >[0];
    const denyResult = createPermissionErrorResult(toolCall, "policy hook rejected this plan", {
      source: "hook.PreToolUse",
    });
    const routed = withPlanExitDeniedTurnStop(denyResult, {
      mode: "plan",
      planEnabled: true,
      toolName: "ExitPlanMode",
    });

    expect(routed.followUpUserInput).toBeUndefined();
    expect(routed.turnControl?.reason).toBe("plan_exit_denied");
    expect(routed.turnControl?.stopTurnAfterResult).toBe(true);
  });

  it("opens the approval dialog with advice attached when the advisor approves the plan", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"approve","reason":"plan covers all requirements"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(
      preToolUseInput({
        riskLevel: "low",
        toolName: "ExitPlanMode",
        toolInput: { plan: "1. implement A" },
      }),
    );

    expect(result.permissionBehavior).toBeUndefined();
    expect(result.additionalContexts.join("\n")).toContain("plan covers all requirements");
    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.trigger).toBe("plan");
  });

  it("skips a duplicate plan resubmission and lets the approval dialog proceed", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"approve","reason":"plan covers all requirements"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);
    const planInput = preToolUseInput({
      riskLevel: "low",
      toolName: "ExitPlanMode",
      toolInput: { plan: "1. implement A" },
    });

    await runner.run(planInput);
    const second = await runner.run(planInput);

    expect(fixture.generateTextCalls).toBe(1);
    expect(second.permissionBehavior).toBeUndefined();
    expect(lastSkipLog(fixture)?.skipReason).toBe("duplicate-signature");
  });

  it("only attaches advice for a non-reject verdict", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"advise","reason":"check the tests"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(preToolUseInput({ riskLevel: "high" }));

    expect(result.permissionBehavior).toBeUndefined();
    expect(result.additionalContexts.join("\n")).toContain("check the tests");
  });

  it("does not consult for a medium-risk workspace tool", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(
      preToolUseInput({ riskLevel: "medium", sideEffectScope: "workspace" }),
    );

    expect(result.additionalContexts).toEqual([]);
    expect(fixture.generateTextCalls).toBe(0);
    expect(lastSkipLog(fixture)?.skipReason).toBe("predicate");
    expect(advisorEvents(fixture.events)).toHaveLength(0);
  });

  it("blocks the stop with a non-empty reason when the advisor rejects", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"reject","gap":"tests are missing","change":"add them","next":"rerun the suite"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(stopInput({ stopHookActive: false }));

    expect(result.stopShouldContinue).toBe(true);
    expect(result.additionalContexts.join("\n")).toContain("add them");
  });

  it("does not continue the stop when the reason is empty", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"reject"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(stopInput({ stopHookActive: false }));

    expect(result.stopShouldContinue).toBeUndefined();
    expect(result.additionalContexts).toEqual([]);
  });

  it("skips the stop while the stop hook is already active", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(stopInput({ stopHookActive: true }));

    expect(result.stopShouldContinue).toBeUndefined();
    expect(fixture.generateTextCalls).toBe(0);
    expect(lastSkipLog(fixture)?.skipReason).toBe("stop-hook-active");
    expect(advisorEvents(fixture.events)).toHaveLength(0);
  });

  it("blocks the stop with the advice itself when the advisor advises", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"advise","gap":"tests are missing","change":"add them","next":"rerun the suite"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(stopInput({ stopHookActive: false }));

    // 官方续跑的充要条件是 block + 非空 reason：advise 只挂 additionalContext 永远到不了主模型。
    expect(result.stopShouldContinue).toBe(true);
    expect(result.additionalContexts.join("\n")).toContain("add them");
  });

  it("skips the hook consult when the main model mirror is unknown", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({ mainModelUnknown: true });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(preToolUseInput({ riskLevel: "high" }));

    expect(result.permissionBehavior).toBeUndefined();
    expect(fixture.generateTextCalls).toBe(0);
    expect(lastSkipLog(fixture)?.skipReason).toBe("main-model-unknown");
    expect(advisorEvents(fixture.events)).toHaveLength(0);
  });

  it("refuses to self-audit when the mirrored main model equals the advisor model", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);
    // 钩子输入里没有模型字段：必须读步级接缝同步的镜像，而不是回退会话选择。
    advisorRuntimeState(fixture.runtime).currentMainModel = {
      providerId: "zhipu",
      modelId: "glm-5.3",
    };

    const result = await runner.run(preToolUseInput({ riskLevel: "high" }));

    expect(result.permissionBehavior).toBeUndefined();
    expect(fixture.generateTextCalls).toBe(0);
    expect(lastSkipLog(fixture)?.skipReason).toBe("same-model");
    expect(advisorEvents(fixture.events)).toHaveLength(0);
  });

  it("clears the failure count after the same signature succeeds", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);
    const state = advisorRuntimeState(fixture.runtime);

    await runner.run(postToolUseFailureInput());
    await runner.run(postToolUseFailureInput());

    expect([...state.failureCounts.values()]).toEqual([2]);
    expect(fixture.generateTextCalls).toBe(1);

    await runner.run(postToolUseInput());

    // 同签名成功一次就不再算「连续失败」，提示词里的 in a row 才与实际计数一致。
    expect(state.failureCounts.size).toBe(0);

    await runner.run(postToolUseFailureInput());

    expect([...state.failureCounts.values()]).toEqual([1]);
    expect(fixture.generateTextCalls).toBe(1);
  });

  it("deep-reviews a subagent dispatch and denies it on reject", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"reject","gap":"scope mismatch","change":"narrow to X","next":"do it inline"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(
      preToolUseInput({
        riskLevel: "low",
        toolName: "Agent",
        toolInput: { description: "explore repo" },
      }),
    );

    expect(result.permissionBehavior).toBe("deny");
    expect(result.hookPermissionDecisionReason).toContain("scope mismatch");
    expect(result.hookPermissionDecisionReasonSource).toBeUndefined();
    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.trigger).toBe("subagent");
    expect(lastPayload(fixture.events)?.tier).toBe("deep");
  });

  it("deep-reviews an all-completed TodoWrite claim and denies it on reject", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"reject","gap":"requirement Y unverified","change":"verify it","next":"keep working"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(
      preToolUseInput({
        riskLevel: "low",
        toolName: "TodoWrite",
        toolInput: { todos: [{ content: "a", status: "completed" }] },
      }),
    );

    expect(result.permissionBehavior).toBe("deny");
    expect(result.hookPermissionDecisionReason).toContain("requirement Y");
    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.trigger).toBe("todo");
    expect(lastPayload(fixture.events)?.tier).toBe("deep");
  });

  it("does not consult for a partial TodoWrite update", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    const result = await runner.run(
      preToolUseInput({
        riskLevel: "low",
        toolName: "TodoWrite",
        toolInput: {
          todos: [
            { content: "a", status: "completed" },
            { content: "b", status: "pending" },
          ],
        },
      }),
    );

    expect(result.permissionBehavior).toBeUndefined();
    expect(fixture.generateTextCalls).toBe(0);
    expect(lastSkipLog(fixture)?.skipReason).toBe("predicate");
  });

  it("fires a fast stuck consult after cross-signature failures and resets on success", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"advise","reason":"change approach"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);
    const state = advisorRuntimeState(fixture.runtime);

    for (const command of ["a", "b", "c", "d"]) {
      await runner.run(postToolUseFailureInput({ command }));
    }

    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.trigger).toBe("stuck");
    expect(lastPayload(fixture.events)?.tier).toBe("fast");
    expect(state.stuckCount).toBe(0);

    await runner.run(postToolUseInput());
    for (const command of ["e", "f", "g"]) {
      await runner.run(postToolUseFailureInput({ command }));
    }

    expect(fixture.generateTextCalls).toBe(1);
    expect(state.stuckCount).toBe(3);
  });

  it("keeps commitment budgets separate from the deep-review budget", async () => {
    await enableAdvisorStorage(advisorSettings({ commitmentTier: { perTurnBudget: 1 } }));
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);
    const state = advisorRuntimeState(fixture.runtime);

    await runner.run(
      preToolUseInput({
        riskLevel: "low",
        toolName: "Agent",
        toolInput: { description: "task A" },
      }),
    );
    // 清批租约：真实场景两次派发分属不同批次；同批会被 batch-lease 先跳过，到不了预算闸。
    state.batchLeaseKey = undefined;
    await runner.run(
      preToolUseInput({
        riskLevel: "low",
        toolName: "Agent",
        toolInput: { description: "task B" },
      }),
    );

    // 第一个派发吃掉承诺桶（每轮 1），第二个被 turn-budget 跳过；
    // 深审桶（回复前/连败）与快判桶全程未被触碰。
    expect(fixture.generateTextCalls).toBe(1);
    expect(lastSkipLog(fixture)?.skipReason).toBe("turn-budget");
    expect(state.turnCommitmentCount).toBe(1);
    expect(state.turnDeepConsultCount).toBe(0);
    expect(state.turnConsultCount).toBe(0);
  });

  it("fires the stuck consult despite production freshness gates", async () => {
    await enableAdvisorStorage(advisorSettings({ minNewTokens: 2000, cooldownSteps: 3 }));
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);

    for (const command of ["a", "b", "c", "d"]) {
      await runner.run(postToolUseFailureInput({ command }));
    }

    // 无进展层豁免增量阈值/冷却（E1 二次根因同类）：生产口径的闸不再挡住方向审阅。
    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.trigger).toBe("stuck");
    expect(lastPayload(fixture.events)?.tier).toBe("fast");
  });

  it("resets the stuck counter on any tool success before the threshold", async () => {
    await enableAdvisorStorage();
    const fixture = createAdvisorFixture();
    const runner = createInMemoryHookRunner();
    registerAdvisorHooks(fixture.runtime, "session-advisor", runner, () => runner);
    const state = advisorRuntimeState(fixture.runtime);

    for (const command of ["a", "b", "c"]) {
      await runner.run(postToolUseFailureInput({ command }));
    }
    expect(state.stuckCount).toBe(3);

    await runner.run(postToolUseInput());
    expect(state.stuckCount).toBe(0);

    for (const command of ["d", "e", "f"]) {
      await runner.run(postToolUseFailureInput({ command }));
    }

    expect(state.stuckCount).toBe(3);
    expect(fixture.generateTextCalls).toBe(0);
  });
});

function preToolUseInput(overrides: {
  riskLevel: "low" | "medium" | "high" | "critical";
  sideEffectScope?:
    | "none"
    | "workspace"
    | "git"
    | "network"
    | "system"
    | "session"
    | "userInteraction";
  toolName?: string;
  toolInput?: unknown;
}): HookInput {
  return {
    cwd: "C:\\workspace",
    hookEventName: HookEventName.PreToolUse,
    mode: "build",
    riskLevel: overrides.riskLevel,
    sessionId: "session-advisor",
    sideEffectScope: overrides.sideEffectScope,
    timestamp: new Date().toISOString(),
    toolCallId: "call-advisor",
    toolInput: overrides.toolInput ?? { command: "rm -rf build" },
    toolName: overrides.toolName ?? "Bash",
    traceId: "trace-advisor",
    turnId: "turn-advisor",
  };
}

function stopInput(overrides: { stopHookActive: boolean }): HookInput {
  return {
    cwd: "C:\\workspace",
    hookEventName: HookEventName.Stop,
    mode: "build",
    responsePreview: "done",
    sessionId: "session-advisor",
    stopHookActive: overrides.stopHookActive,
    timestamp: new Date().toISOString(),
    toolCallCount: 1,
    traceId: "trace-advisor",
    turnId: "turn-advisor",
  };
}

function postToolUseInput(): HookInput {
  return {
    cwd: "C:\\workspace",
    hookEventName: HookEventName.PostToolUse,
    mode: "build",
    sessionId: "session-advisor",
    timestamp: new Date().toISOString(),
    toolCallId: "call-advisor",
    toolInput: { command: "rm -rf build" },
    toolName: "Bash",
    toolResponse: { ok: true },
    toolResultPreview: "done",
    traceId: "trace-advisor",
    turnId: "turn-advisor",
  };
}

function postToolUseFailureInput(overrides: { command?: string } = {}): HookInput {
  return {
    cwd: "C:\\workspace",
    error: { message: "command failed", type: "ToolError" },
    hookEventName: HookEventName.PostToolUseFailure,
    mode: "build",
    sessionId: "session-advisor",
    timestamp: new Date().toISOString(),
    toolCallId: "call-advisor",
    toolInput: { command: overrides.command ?? "rm -rf build" },
    toolName: "Bash",
    traceId: "trace-advisor",
    turnId: "turn-advisor",
  };
}

describe("advisor step consult", () => {
  function stepState(overrides: Partial<RegularTurnLoopState> = {}) {
    const turnRequestState = {
      entries: [] as RuntimeMessageEntry[],
      outputTokenContinuationCount: 0,
    };
    const state = {
      modelStepCount: 4,
      normalInputPreparationPending: "turn_input",
      stopHookContinuationCount: 0,
      turnAbortSignal: new AbortController().signal,
      turnId: "turn-advisor",
      turnTraceContext: {
        traceId: "trace-advisor",
        sessionId: "session-advisor",
        turnId: "turn-advisor",
      } as TraceContext,
      turnRequestState,
      model: { providerId: "test", modelId: "main-model" },
      ...overrides,
    } as unknown as RegularTurnLoopState;
    return { state, turnRequestState };
  }

  it.each([
    ["fast", "tool"],
    ["deep", "stop"],
    ["deep", "plan"],
  ] as const)("renews the %s %s quota across a long session", async (tier, trigger) => {
    const defaults = advisorSettings({ perTurnBudget: 1 });
    const legacy = {
      ...defaults,
      perSessionBudget: 1,
      deepTier: { ...defaults.deepTier, perTurnBudget: 1, perSessionBudget: 1 },
      commitmentTier: { perTurnBudget: 1, perSessionBudget: 1 },
    };
    await enableAdvisorStorage(legacy);
    const settings = await readAdvisorSettings();
    if (!settings) throw new Error("The legacy Advisor config did not load");
    const fixture = createAdvisorFixture();

    for (let i = 0; i < 15; i += 1) {
      const turnId = `turn-${i}` as RegularTurnLoopState["turnId"];
      const { state } = stepState({ turnId, modelStepCount: 0 });
      await runAdvisorStepConsult(fixture.runtime, state, "turn_input");
      fixture.entries.push(createRuntimeAssistantEntry(`new work in turn ${i}`));
      const outcome = await runAdvisorConsult(
        fixture.runtime,
        settings,
        baseRequest({ tier, trigger }),
      );
      expect(outcome.state).toBe("approved");

      await runAdvisorStepConsult(fixture.runtime, state, false);
      const extra = await runAdvisorConsult(
        fixture.runtime,
        settings,
        baseRequest({ tier, trigger }),
      );
      expect(extra.skipReason).toBe("turn-budget");
    }
    expect(fixture.generateTextCalls).toBe(15);
  });

  it("commits the advice to history and the request as the same entry", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"advise","reason":"run the tests first"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const { state, turnRequestState } = stepState();

    await runAdvisorStepConsult(fixture.runtime, state, "turn_input");

    expect(turnRequestState.entries).toHaveLength(1);
    const entry = turnRequestState.entries[0] as RuntimeAttachmentEntry;
    expect(entry.kind).toBe("attachment");
    expect(entry.metadata.source).toBe("tool_hook_context");
    expect(entry.content).toContain("run the tests first");
    // 修复依据（2026-12-07）：只进请求不进历史，会让下一轮首请求从注入点起掉缓存；
    // 历史与请求必须是同一条，并先落库，冷恢复后位置不变。
    expect(vi.mocked(fixture.runtime.persistMessage)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fixture.runtime.persistPart)).toHaveBeenCalledTimes(1);
    expect(fixture.addEntries).toHaveBeenCalledTimes(1);
    expect(fixture.addEntries.mock.calls[0]?.[0]).toEqual([entry]);
  });

  it("injects nothing when the advice cannot be persisted", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture({
      generateText: async () => ({
        text: '{"verdict":"advise","reason":"run the tests first"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    vi.mocked(fixture.runtime.persistMessage).mockRejectedValueOnce(
      new Error("disk unavailable"),
    );
    const { state, turnRequestState } = stepState();

    // 落库失败不留半条：既不进请求也不进历史，live 与冷恢复不会各看到一份不同的前缀。
    await expect(
      runAdvisorStepConsult(fixture.runtime, state, "turn_input"),
    ).rejects.toThrow("disk unavailable");
    expect(turnRequestState.entries).toHaveLength(0);
    expect(fixture.addEntries).not.toHaveBeenCalled();
  });

  it("does not consult on a recovery path", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture();
    const { state, turnRequestState } = stepState();

    await runAdvisorStepConsult(fixture.runtime, state, false);

    expect(fixture.generateTextCalls).toBe(0);
    expect(fixture.events).toHaveLength(0);
    expect(turnRequestState.entries).toHaveLength(0);
  });

  it("does not consult while a stop hook continuation is running", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture();
    const { state, turnRequestState } = stepState({ stopHookContinuationCount: 1 });

    await runAdvisorStepConsult(fixture.runtime, state, "text_guide");

    expect(fixture.generateTextCalls).toBe(0);
    expect(turnRequestState.entries).toHaveLength(0);
  });

  it("does not consult outside the configured interval", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture();
    const { state, turnRequestState } = stepState({ modelStepCount: 3 });

    await runAdvisorStepConsult(fixture.runtime, state, "turn_input");

    expect(fixture.generateTextCalls).toBe(0);
    expect(turnRequestState.entries).toHaveLength(0);
  });

  it("consults on a stage conclusion outside the cadence interval", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture({
      entries: [createRuntimeAssistantEntry("结论：".repeat(100))],
      generateText: async () => ({
        text: '{"verdict":"advise","reason":"verify the migration first"}',
        finishReason: "stop",
        usage: emptyUsage(),
      }),
    });
    const { state, turnRequestState } = stepState({ modelStepCount: 3 });

    await runAdvisorStepConsult(fixture.runtime, state, "turn_input");

    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.trigger).toBe("step");
    expect(turnRequestState.entries).toHaveLength(1);
  });

  it("keeps the periodic trigger when the cadence also hits", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture({
      entries: [createRuntimeAssistantEntry("结论：".repeat(100))],
    });
    const { state } = stepState({ modelStepCount: 4 });

    await runAdvisorStepConsult(fixture.runtime, state, "turn_input");

    expect(fixture.generateTextCalls).toBe(1);
    expect(lastPayload(fixture.events)?.trigger).toBe("periodic");
  });

  it("does not consult at step 0 even when the previous turn concluded", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture({
      entries: [createRuntimeAssistantEntry("结论：".repeat(100))],
    });
    const { state, turnRequestState } = stepState({ modelStepCount: 0 });

    await runAdvisorStepConsult(fixture.runtime, state, "turn_input");

    expect(fixture.generateTextCalls).toBe(0);
    expect(fixture.events).toHaveLength(0);
    expect(turnRequestState.entries).toHaveLength(0);
  });

  it("stays silent when the advisor is disabled", async () => {
    await enableAdvisorStorage(advisorSettings({ enabled: false, intervalSteps: 4 }));
    const fixture = createAdvisorFixture();
    const { state, turnRequestState } = stepState();

    await runAdvisorStepConsult(fixture.runtime, state, "turn_input");

    expect(fixture.generateTextCalls).toBe(0);
    expect(fixture.events).toHaveLength(0);
    expect(turnRequestState.entries).toHaveLength(0);
  });

  it("does not let an advisor failure escape the step seam", async () => {
    await enableAdvisorStorage(advisorSettings({ intervalSteps: 4 }));
    const fixture = createAdvisorFixture({ appendEventFailures: 10 });
    const { state, turnRequestState } = stepState();

    await runAdvisorStepConsult(fixture.runtime, state, "turn_input");

    expect(fixture.generateTextCalls).toBe(0);
    expect(turnRequestState.entries).toHaveLength(0);
  });
});
