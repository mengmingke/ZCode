import type { ModelMessageContent } from "@zcode/contracts";
import {
  isRuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";

/**
 * 判定「上一步有实质文本结论」的最小可见文本量（去空白后的字符数）。
 *
 * 只用来排除「好的」「已完成」这类一句话回复；真正的节流交给七道闸里的增量阈值、冷却与预算
 * （docs/custom/advisor.md §3.2），所以这里不做 token 估算，也不看工具调用。
 */
export const ADVISOR_CONCLUSION_MIN_CHARS = 200;

/**
 * 上一模型步是否给出了实质文本结论。纯函数、确定性：只看权威历史里最后一条 assistant 消息的可见文本。
 *
 * 思维链不算结论（顾问请求本来就剥掉它）；工具调用不影响判定——模型边下结论边继续动手，
 * 正是值得在下一步请求之前审一次的时点。附件条不是消息，直接跳过。
 */
export function hasSubstantiveConclusion(entries: readonly RuntimeMessageEntry[]): boolean {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry || isRuntimeAttachmentEntry(entry)) continue;
    if (entry.message.role !== "assistant") continue;
    return visibleTextLength(entry.message.content) >= ADVISOR_CONCLUSION_MIN_CHARS;
  }
  return false;
}

function visibleTextLength(content: ModelMessageContent): number {
  if (typeof content === "string") return content.trim().length;
  let length = 0;
  for (const block of content) {
    if (block.type === "text") length += block.text.trim().length;
  }
  return length;
}
