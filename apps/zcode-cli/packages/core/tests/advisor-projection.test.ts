import { describe, expect, it } from "vitest";
import type { RuntimeMessageEntry } from "../src/agent/message-history.js";
import { buildAdvisorProjection } from "../src/custom/advisor/index.js";

function assistantEntry(content: RuntimeMessageEntry["message"]["content"]): RuntimeMessageEntry {
  return {
    message: { role: "assistant", content },
    metadata: { source: "shared_context" },
  } as unknown as RuntimeMessageEntry;
}

describe("advisor projection", () => {
  it("is deterministic for unchanged history", () => {
    const entries = [assistantEntry([{ type: "text", text: "hello" }])];
    const first = buildAdvisorProjection(entries);
    const second = buildAdvisorProjection(entries);

    expect(second.hash).toBe(first.hash);
    expect(second.tokens).toBe(first.tokens);
    expect(second.entries).toHaveLength(1);
  });

  it("drops assistants that become empty after stripping reasoning", () => {
    const entries = [
      assistantEntry([{ type: "reasoning", text: "thinking" }]),
      assistantEntry([{ type: "text", text: "visible" }]),
    ];

    const projection = buildAdvisorProjection(entries);

    expect(projection.entries).toHaveLength(1);
    expect(projection.entries[0]?.message.content).toEqual([{ type: "text", text: "visible" }]);
  });

  it("keeps assistants that still carry paired tool calls", () => {
    const entry = {
      message: {
        role: "assistant",
        content: [{ type: "reasoning", text: "thinking" }],
        toolCalls: [{ id: "call-1", name: "Bash", input: {} }],
      },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;
    const result = {
      message: { role: "tool", toolCallId: "call-1", toolName: "Bash", content: "ok" },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([entry, result]);

    expect(projection.entries).toHaveLength(2);
    expect(projection.entries[0]?.message.content).toEqual([]);
    expect(projection.entries[0]?.message.toolCalls).toHaveLength(1);
  });

  it("keeps attachment entries untouched", () => {
    const attachment = {
      kind: "attachment",
      content: "advisor advice",
      metadata: { source: "tool_hook_context" },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([attachment]);

    expect(projection.entries).toHaveLength(1);
    expect(projection.entries[0]).toBe(attachment);
  });

  it("filters tool-search announcement entries", () => {
    const announcement = {
      kind: "attachment",
      content: "tool search announcement",
      metadata: {
        source: "tool_search_announcement",
        toolSearchAnnouncement: { addedNames: [], removedNames: [], readdedNames: [] },
      },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([
      announcement,
      assistantEntry([{ type: "text", text: "hello" }]),
    ]);

    expect(projection.entries).toHaveLength(1);
    expect(projection.entries[0]?.message.role).toBe("assistant");
  });

  it("drops tool calls that have no tool result yet (PreToolUse projection)", () => {
    const entry = {
      message: {
        role: "assistant",
        content: [],
        toolCalls: [
          { id: "call-1", name: "Bash", input: {} },
          { id: "call-2", name: "Read", input: {} },
        ],
      },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;
    const result = {
      message: { role: "tool", toolCallId: "call-1", toolName: "Bash", content: "ok" },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([entry, result]);

    expect(projection.entries).toHaveLength(2);
    expect(projection.entries[0]?.message.toolCalls).toEqual([
      { id: "call-1", name: "Bash", input: {} },
    ]);
  });

  it("drops the trailing assistant whose calls are all unresolved and has no visible text", () => {
    const entry = {
      message: {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call-1", name: "Bash", input: {} }],
      },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([entry]);

    expect(projection.entries).toHaveLength(0);
  });

  it("keeps visible text when dropping unresolved tool calls", () => {
    const entry = {
      message: {
        role: "assistant",
        content: [{ type: "text", text: "running the check" }],
        toolCalls: [{ id: "call-1", name: "Bash", input: {} }],
      },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([entry]);

    expect(projection.entries).toHaveLength(1);
    expect(projection.entries[0]?.message.toolCalls).toBeUndefined();
    expect(projection.entries[0]?.message.content).toEqual([
      { type: "text", text: "running the check" },
    ]);
  });

  it("counts tokens on the stripped projection", () => {
    const withReasoning = buildAdvisorProjection([
      assistantEntry([
        { type: "reasoning", text: "a".repeat(400) },
        { type: "text", text: "hello" },
      ]),
    ]);
    const withoutReasoning = buildAdvisorProjection([
      assistantEntry([{ type: "text", text: "hello" }]),
    ]);

    expect(withReasoning.tokens).toBe(withoutReasoning.tokens);
    expect(withReasoning.hash).toBe(withoutReasoning.hash);
  });

  it("anchors cache at the last stable entry before unresolved tool calls (fast)", () => {
    const stableAssistant = assistantEntry([{ type: "text", text: "hi" }]);
    const stableUser = {
      message: { role: "user", content: "do it" },
      metadata: { source: "real_user" },
    } as unknown as RuntimeMessageEntry;
    const pending = {
      message: {
        role: "assistant",
        content: [{ type: "text", text: "running" }],
        toolCalls: [{ id: "call-1", name: "Bash", input: {} }],
      },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([stableAssistant, stableUser, pending]);

    // 待结果条目易变，断点锚到它之前的最后一条稳定条目（user），而非最后投影条目。
    expect(projection.cacheAnchorEntry).toBe(stableUser);
  });

  it("anchors cache at the last entry when all tool calls are resolved (deep)", () => {
    const entry = {
      message: {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        toolCalls: [{ id: "call-1", name: "Bash", input: {} }],
      },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;
    const result = {
      message: { role: "tool", toolCallId: "call-1", toolName: "Bash", content: "ok" },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([entry, result]);

    expect(projection.cacheAnchorEntry).toBe(projection.entries.at(-1));
  });

  it("has no cache anchor when the first entry is already volatile", () => {
    const pending = {
      message: {
        role: "assistant",
        content: [{ type: "text", text: "running" }],
        toolCalls: [{ id: "call-1", name: "Bash", input: {} }],
      },
      metadata: { source: "shared_context" },
    } as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([pending]);

    expect(projection.cacheAnchorEntry).toBeUndefined();
  });
});
