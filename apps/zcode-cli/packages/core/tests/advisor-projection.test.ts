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

  it("truncates each entry by role and marks what was dropped", () => {
    const long = (length: number) => "x".repeat(length);
    const projection = buildAdvisorProjection([
      { message: { role: "user", content: long(7000) } },
      assistantEntry([{ type: "text", text: long(5000) }]),
      {
        message: { role: "tool", toolCallId: "call-1", toolName: "Bash", content: long(3000) },
      },
    ] as unknown as RuntimeMessageEntry[]);

    const [user, assistant, tool] = projection.entries.map((entry) =>
      "message" in entry ? entry.message.content : "",
    );
    // 上限含首尾：保留开头 limit-200、结尾 200 字符，中间标出丢弃量。
    expect(user).toMatch(/^x{5800}\n…\[1000 chars truncated\]…\nx{200}$/);
    expect(assistant).toEqual([
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("1000 chars truncated"),
      }),
    ]);
    const assistantText = (assistant as Array<{ text: string }>)[0]!.text;
    expect(assistantText).toMatch(/^x{3800}\n…\[1000 chars truncated\]…\nx{200}$/);
    expect(tool).toMatch(/^x{600}\n…\[2200 chars truncated\]…\nx{200}$/);
  });

  it("keeps short entries by reference so the prefix bytes stay identical", () => {
    const entry = assistantEntry([{ type: "text", text: "short" }]);

    expect(buildAdvisorProjection([entry]).entries[0]).toBe(entry);
  });

  it("replaces an oversized tool input with a preview object and keeps the call id", () => {
    const entry = {
      message: {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "call-1", name: "Write", input: { content: "y".repeat(5000) } }],
      },
    } as unknown as RuntimeMessageEntry;
    const result = {
      message: { role: "tool", toolCallId: "call-1", toolName: "Write", content: "ok" },
    } as unknown as RuntimeMessageEntry;

    const call = (
      buildAdvisorProjection([entry, result]).entries[0] as {
        message: { toolCalls: Array<Record<string, unknown>> };
      }
    ).message.toolCalls[0]!;

    expect(call).toMatchObject({ id: "call-1", name: "Write" });
    expect(call.input).toMatchObject({
      truncatedInput: expect.stringContaining("chars truncated"),
    });
  });

  it("keeps only the first of repeated reminders", () => {
    const reminder = (content: string) =>
      ({
        kind: "attachment",
        metadata: { source: "todo_reminder" },
        content,
      }) as unknown as RuntimeMessageEntry;

    const projection = buildAdvisorProjection([
      reminder("same"),
      reminder("same"),
      reminder("other"),
    ]);

    expect(projection.entries.map((entry) => ("content" in entry ? entry.content : ""))).toEqual([
      "same",
      "other",
    ]);
  });

  it("keeps the sent prefix append-only across consults so later consults reuse the cache", () => {
    const first = buildAdvisorProjection([
      { message: { role: "user", content: "task" } },
      assistantEntry([{ type: "text", text: "step one" }]),
      {
        message: {
          role: "tool",
          toolCallId: "call-1",
          toolName: "Bash",
          content: "z".repeat(3000),
        },
      },
    ] as unknown as RuntimeMessageEntry[]);

    const second = buildAdvisorProjection([
      { message: { role: "user", content: "task" } },
      assistantEntry([{ type: "text", text: "step one" }]),
      {
        message: {
          role: "tool",
          toolCallId: "call-1",
          toolName: "Bash",
          content: "z".repeat(3000),
        },
      },
      assistantEntry([{ type: "text", text: "step two" }]),
      {
        message: { role: "tool", toolCallId: "call-2", toolName: "Bash", content: "ok" },
      },
    ] as unknown as RuntimeMessageEntry[]);

    expect(second.entries.slice(0, first.entries.length)).toEqual(first.entries);
    expect(first.cacheAnchorEntry).toBeDefined();
    expect(second.entries).toContainEqual(first.cacheAnchorEntry);
    expect(second.entries).toHaveLength(first.entries.length + 2);
  });

  it("gates on the untruncated projection so compression never weakens the triggers", () => {
    // 差异放在被截掉的中段：压缩后两条发送内容相同。
    const history = (middle: string) =>
      buildAdvisorProjection([
        { message: { role: "user", content: "task" } },
        {
          message: {
            role: "tool",
            toolCallId: "call-1",
            toolName: "Bash",
            content: `${"z".repeat(1000)}${middle}${"z".repeat(2000)}`,
          },
        },
      ] as unknown as RuntimeMessageEntry[]);

    const a = history("a");
    const b = history("b");

    // 发送内容在截断后相同，但闸门必须看得出历史变了。
    expect(a.entries).toEqual(b.entries);
    expect(a.hash).not.toBe(b.hash);
    expect(a.tokens).toBe(b.tokens);
    expect(a.sentTokens).toBe(b.sentTokens);
  });

  it("anchors the cache breakpoint on an entry of the sent projection", () => {
    const projection = buildAdvisorProjection([
      { message: { role: "user", content: "q".repeat(9000) } },
    ] as unknown as RuntimeMessageEntry[]);

    expect(projection.entries).toContain(projection.cacheAnchorEntry);
  });
});
