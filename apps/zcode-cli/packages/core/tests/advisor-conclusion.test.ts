import { describe, expect, it } from "vitest";
import type { ModelMessageContent } from "@zcode/contracts";
import type { RuntimeMessageEntry } from "../src/agent/message-history.js";
import {
  ADVISOR_CONCLUSION_MIN_CHARS,
  hasSubstantiveConclusion,
} from "../src/custom/advisor/index.js";

function message(
  role: "assistant" | "user",
  content: ModelMessageContent,
): RuntimeMessageEntry {
  return {
    message: { role, content },
    metadata: { source: "shared_context" },
  } as unknown as RuntimeMessageEntry;
}

function attachment(content: string): RuntimeMessageEntry {
  return {
    kind: "attachment",
    content,
    metadata: { source: "tool_hook_context" },
  } as unknown as RuntimeMessageEntry;
}

describe("advisor stage conclusion", () => {
  it("treats a long visible text as a conclusion", () => {
    const entry = message("assistant", "x".repeat(ADVISOR_CONCLUSION_MIN_CHARS));

    expect(hasSubstantiveConclusion([entry])).toBe(true);
  });

  it("ignores a one-line reply", () => {
    expect(hasSubstantiveConclusion([message("assistant", "ok")])).toBe(false);
  });

  it("counts trimmed text only", () => {
    const padded = message(
      "assistant",
      `   ${"x".repeat(ADVISOR_CONCLUSION_MIN_CHARS - 1)}   `,
    );

    expect(hasSubstantiveConclusion([padded])).toBe(false);
  });

  it("sums text blocks and ignores reasoning", () => {
    const half = "x".repeat(ADVISOR_CONCLUSION_MIN_CHARS / 2 + 1);
    const entry = message("assistant", [
      { type: "reasoning", text: "y".repeat(ADVISOR_CONCLUSION_MIN_CHARS) },
      { type: "text", text: half },
      { type: "text", text: half },
    ]);

    expect(hasSubstantiveConclusion([entry])).toBe(true);
  });

  it("ignores an assistant that only carries reasoning", () => {
    const entry = message("assistant", [
      { type: "reasoning", text: "y".repeat(ADVISOR_CONCLUSION_MIN_CHARS * 2) },
    ]);

    expect(hasSubstantiveConclusion([entry])).toBe(false);
  });

  it("reads the last assistant message when later entries follow", () => {
    const long = message("assistant", "x".repeat(ADVISOR_CONCLUSION_MIN_CHARS));
    const short = message("assistant", "ok");

    expect(hasSubstantiveConclusion([long, message("user", "继续")])).toBe(true);
    expect(hasSubstantiveConclusion([long, short])).toBe(false);
  });

  it("skips attachment entries", () => {
    const short = message("assistant", "ok");
    const long = attachment("x".repeat(ADVISOR_CONCLUSION_MIN_CHARS));

    expect(hasSubstantiveConclusion([short, long])).toBe(false);
  });

  it("returns false without any assistant message", () => {
    expect(hasSubstantiveConclusion([])).toBe(false);
    expect(hasSubstantiveConclusion([message("user", "x".repeat(400))])).toBe(false);
  });
});
