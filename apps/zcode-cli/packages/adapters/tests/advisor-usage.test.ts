import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createProjectId,
  createSessionId,
  createTurnId,
  type SessionId,
  type TurnId,
} from "@zcode/contracts";
import { createSqliteSessionStore } from "../src/storage/index.js";

// 顾问（advisor）用量口径：任务级排除 advisor 行，应用级计入 advisor 行，另按会话单列查询。
const NOW = 1_900_000_000_000;

type SessionStore = Awaited<ReturnType<typeof createSqliteSessionStore>>;

async function createStore(suffix: string): Promise<{
  store: SessionStore;
  sessionID: SessionId;
  tempRoot: string;
}> {
  const tempRoot = await mkdtemp(join(tmpdir(), "zcode-advisor-usage-"));
  const store = await createSqliteSessionStore({ dbPath: join(tempRoot, "session.sqlite") });
  const sessionID = createSessionId(`advisor-${suffix}`);
  await store.createSession({
    id: sessionID,
    projectID: createProjectId(`advisor-project-${suffix}`),
    slug: `advisor-${suffix}`,
    directory: tempRoot,
    title: `advisor-${suffix}`,
    version: "0.1.0",
  });
  return { store, sessionID, tempRoot };
}

async function disposeStore(store: SessionStore, tempRoot: string): Promise<void> {
  store.close();
  await rm(tempRoot, { force: true, recursive: true });
}

/** 主会话用量：main_turn 走增量基线，compact 不走基线（因此 cache 字段计入任务级）。 */
async function recordMainTurnRows(
  store: SessionStore,
  sessionID: SessionId,
  turnID: TurnId,
): Promise<void> {
  await store.recordModelUsage({
    id: "main-1",
    logicalRequestId: "main-1",
    sessionID,
    turnID,
    querySource: "main_turn",
    providerId: "p",
    modelId: "model-a",
    status: "completed",
    startedAt: NOW - 3_000,
    inputTokens: 100,
    outputTokens: 10,
    reasoningTokens: 5,
    cacheReadInputTokens: 20,
    cacheCreationInputTokens: 10,
    computedTotalTokens: 110,
  });
  await store.recordModelUsage({
    id: "compact-1",
    logicalRequestId: "compact-1",
    sessionID,
    turnID,
    querySource: "compact",
    providerId: "p",
    modelId: "model-a",
    status: "completed",
    startedAt: NOW - 2_000,
    inputTokens: 50,
    outputTokens: 5,
    cacheReadInputTokens: 6,
    cacheCreationInputTokens: 4,
    computedTotalTokens: 55,
  });
}

/** 顾问用量：input 是独立完整 prompt，不共享主会话前缀基线。 */
async function recordAdvisorRows(store: SessionStore, sessionID: SessionId): Promise<void> {
  await store.recordModelUsage({
    id: "advisor-1",
    logicalRequestId: "advisor-1",
    sessionID,
    querySource: "advisor",
    providerId: "p",
    modelId: "model-advisor",
    status: "completed",
    startedAt: NOW - 1_500,
    inputTokens: 20,
    outputTokens: 4,
    reasoningTokens: 2,
    cacheReadInputTokens: 3,
    cacheCreationInputTokens: 1,
    computedTotalTokens: 24,
  });
  await store.recordModelUsage({
    id: "advisor-2",
    logicalRequestId: "advisor-2",
    sessionID,
    querySource: "advisor",
    providerId: "p",
    modelId: "model-advisor",
    status: "error",
    startedAt: NOW - 1_000,
    inputTokens: 7,
    outputTokens: 0,
    computedTotalTokens: 7,
  });
}

describe("advisor usage", () => {
  it("queryTaskUsage 排除 advisor 行，任务级口径与咨询前逐字段一致", async () => {
    const { store, sessionID, tempRoot } = await createStore("task");
    const turnID = createTurnId("advisor-task-turn");
    try {
      await recordMainTurnRows(store, sessionID, turnID);
      const before = await store.queryTaskUsage({ sessionID });
      expect(before).toEqual({
        sessionID,
        totalTokens: 165,
        inputTokens: 150,
        outputTokens: 15,
        reasoningTokens: 5,
        cacheCreationTokens: 4,
        cacheReadTokens: 6,
        modelRequestCount: 2,
        modelErrorCount: 0,
        inputBaselineBySource: { main_turn: 100 },
      });

      await recordAdvisorRows(store, sessionID);
      const after = await store.queryTaskUsage({ sessionID });

      expect(after.totalTokens).toBe(before.totalTokens);
      expect(after.inputTokens).toBe(before.inputTokens);
      expect(after.outputTokens).toBe(before.outputTokens);
      expect(after.reasoningTokens).toBe(before.reasoningTokens);
      expect(after.cacheCreationTokens).toBe(before.cacheCreationTokens);
      expect(after.cacheReadTokens).toBe(before.cacheReadTokens);
      expect(after.modelRequestCount).toBe(before.modelRequestCount);
      expect(after.modelErrorCount).toBe(before.modelErrorCount);
      expect(after.inputBaselineBySource).toEqual(before.inputBaselineBySource);
      expect(Object.keys(after.inputBaselineBySource)).not.toContain("advisor");
      expect(after).toEqual(before);
    } finally {
      await disposeStore(store, tempRoot);
    }
  });

  it("queryAdvisorUsage 只统计 advisor 行并按会话隔离", async () => {
    const { store, sessionID, tempRoot } = await createStore("advisor");
    const turnID = createTurnId("advisor-only-turn");
    try {
      await recordMainTurnRows(store, sessionID, turnID);
      await recordAdvisorRows(store, sessionID);

      const otherSessionID = createSessionId("advisor-other");
      await store.createSession({
        id: otherSessionID,
        projectID: createProjectId("advisor-project-other"),
        slug: "advisor-other",
        directory: tempRoot,
        title: "advisor-other",
        version: "0.1.0",
      });
      await store.recordModelUsage({
        id: "advisor-other-1",
        logicalRequestId: "advisor-other-1",
        sessionID: otherSessionID,
        querySource: "advisor",
        providerId: "p",
        modelId: "model-advisor",
        status: "completed",
        startedAt: NOW - 500,
        inputTokens: 9,
        outputTokens: 1,
        computedTotalTokens: 10,
      });

      const advisor = await store.queryAdvisorUsage({ sessionID });
      expect(advisor).toEqual({
        sessionID,
        totalTokens: 31,
        inputTokens: 27,
        outputTokens: 4,
        reasoningTokens: 2,
        cacheCreationTokens: 1,
        cacheReadTokens: 3,
        modelRequestCount: 2,
        modelErrorCount: 1,
      });

      const otherAdvisor = await store.queryAdvisorUsage({ sessionID: otherSessionID });
      expect(otherAdvisor).toEqual({
        sessionID: otherSessionID,
        totalTokens: 10,
        inputTokens: 9,
        outputTokens: 1,
        reasoningTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        modelRequestCount: 1,
        modelErrorCount: 0,
      });
    } finally {
      await disposeStore(store, tempRoot);
    }
  });

  it("queryAppUsage 计入 advisor 行（真实花费）", async () => {
    const { store, sessionID, tempRoot } = await createStore("app");
    const turnID = createTurnId("advisor-app-turn");
    try {
      await recordMainTurnRows(store, sessionID, turnID);
      const before = await store.queryAppUsage({ since: 0, until: NOW, tzOffsetMs: 0 });
      expect(before.totals).toMatchObject({
        totalTokens: 165,
        inputTokens: 150,
        outputTokens: 15,
        reasoningTokens: 5,
        cacheCreationTokens: 14,
        cacheReadTokens: 26,
        modelRequestCount: 2,
        modelErrorCount: 0,
      });

      await recordAdvisorRows(store, sessionID);
      const after = await store.queryAppUsage({ since: 0, until: NOW, tzOffsetMs: 0 });
      expect(after.totals).toMatchObject({
        totalTokens: 196,
        inputTokens: 177,
        outputTokens: 19,
        reasoningTokens: 7,
        cacheCreationTokens: 15,
        cacheReadTokens: 29,
        modelRequestCount: 4,
        modelErrorCount: 1,
      });
    } finally {
      await disposeStore(store, tempRoot);
    }
  });

  it("advisor 行 status=error 时两个查询的错误计数各自正确", async () => {
    const { store, sessionID, tempRoot } = await createStore("error");
    const turnID = createTurnId("advisor-error-turn");
    try {
      await recordMainTurnRows(store, sessionID, turnID);
      await recordAdvisorRows(store, sessionID);

      const task = await store.queryTaskUsage({ sessionID });
      expect(task.modelErrorCount).toBe(0);
      expect(task.modelRequestCount).toBe(2);

      const advisor = await store.queryAdvisorUsage({ sessionID });
      expect(advisor.modelErrorCount).toBe(1);
      expect(advisor.modelRequestCount).toBe(2);
    } finally {
      await disposeStore(store, tempRoot);
    }
  });
});
