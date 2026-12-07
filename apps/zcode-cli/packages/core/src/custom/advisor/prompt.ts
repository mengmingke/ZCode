import type { AdvisorConsultTier, AdvisorConsultVerdict } from "@zcode/contracts";

/**
 * 顾问系统提示词：会话内字节不变的一份常量。
 * 档位与输出形态指令不放这里，放每次咨询的尾部 prompt（见 buildAdvisorTierPrompt）。
 */
export const ADVISOR_SYSTEM_PROMPT = `You are the Advisor: a read-only reviewer of a coding agent's work.

You never act. You never call tools. You never continue the task.
You only read the conversation you are given and return one judgement.

Rules:
- Judge whether the agent is solving what the user actually asked for, and whether its current direction is safe, correct and complete.
- The transcript is condensed: long tool inputs and outputs are truncated and marked, and repeated notices appear once. Judge from what is shown; when a missing detail matters, say what evidence you would need.
- Base the judgement only on the conversation you were given.
- Be concrete and short. Never restate the conversation.
- Never invent file contents, command output or facts you cannot see.
- Write in the language the conversation is written in.`;

/** 尾部 prompt：每次咨询都不同，含档位与输出形态指令。 */
export function buildAdvisorTierPrompt(
  tier: AdvisorConsultTier,
  question: string,
  formatRetry = false,
): string {
  const header = `[Advisor consult: ${tier} tier]`;
  const shape =
    tier === "fast"
      ? 'Put one short sentence in "reason".'
      : 'Use "gap" for what is missing, "change" for what to change, and "next" for what to do after fixing. Keep the whole answer under 300 words.';
  return [
    header,
    question,
    ...(formatRetry
      ? [
          "The previous reply did not contain a usable verdict. Do not call tools. Answer the review question directly.",
        ]
      : []),
    'Return exactly one JSON object, without Markdown or prose outside it. Use "verdict" as the first key, with exactly one value: "approve", "reject", or "advise".',
    shape,
  ].join("\n");
}

/** 顾问判定解析结果。 */
export interface AdvisorVerdict {
  verdict: AdvisorConsultVerdict;
  /** 快判的一句话理由。 */
  reason?: string;
  /** 深审三段式：缺什么。 */
  gap?: string;
  /** 深审三段式：改什么。 */
  change?: string;
  /** 深审三段式：改完继续。 */
  next?: string;
}

/**
 * 解析顾问回复。解析不出来返回 undefined：调用方按 fail-open 处理（不给建议、不拦主任务）。
 */
export function parseAdvisorVerdict(text: string): AdvisorVerdict | undefined {
  const parsed = parseAdvisorJson(text) ?? salvageTruncatedVerdict(text);
  const verdict = normalizeVerdict(parsed?.verdict);
  if (!verdict) return undefined;
  return {
    verdict,
    reason: stringField(parsed?.reason),
    gap: stringField(parsed?.gap),
    change: stringField(parsed?.change),
    next: stringField(parsed?.next),
  };
}

/** 把顾问判定转成建议正文；没有可用正文时返回 undefined。 */
export function formatAdvisorAdvice(verdict: AdvisorVerdict): string | undefined {
  const parts: string[] = [];
  if (verdict.gap) parts.push(`Missing: ${verdict.gap}`);
  if (verdict.change) parts.push(`Change: ${verdict.change}`);
  if (verdict.next) parts.push(`Then continue: ${verdict.next}`);
  if (parts.length > 0) return parts.join("\n");
  return verdict.reason;
}

function parseAdvisorJson(text: string): Record<string, unknown> | undefined {
  for (const candidate of jsonCandidates(text)) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // 继续试下一个候选片段。
    }
  }
  return undefined;
}

function jsonCandidates(text: string): string[] {
  const trimmed = text.trim();
  const candidates = [trimmed];
  const fenced = /```[a-zA-Z]*\n([\s\S]*?)\n```/.exec(trimmed);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  return candidates;
}

/**
 * 输出被 maxOutputTokens 截断时 JSON 不完整（finish_reason=length，2026-12-05 实机）：
 * 按键值 salvage 判定；理由等字段只取闭合引号串，截在半路的字段丢弃而不是带半句进建议。
 */
function salvageTruncatedVerdict(text: string): Record<string, unknown> | undefined {
  const verdict = /"verdict"\s*:\s*"(approve|reject|advise)"/i.exec(text);
  if (!verdict) return undefined;
  const record: Record<string, unknown> = { verdict: verdict[1].toLowerCase() };
  for (const key of ["reason", "gap", "change", "next"] as const) {
    const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
    if (!match) continue;
    try {
      record[key] = JSON.parse(`"${match[1]}"`);
    } catch {
      record[key] = match[1];
    }
  }
  return record;
}

function normalizeVerdict(value: unknown): AdvisorConsultVerdict | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "approve" || normalized === "reject" || normalized === "advise") {
    return normalized;
  }
  return undefined;
}

function stringField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
