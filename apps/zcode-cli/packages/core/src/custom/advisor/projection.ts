import { estimateRuntimeEntryTokens } from "../../runtime/helpers/compact-selection.js";
import { isRuntimeAttachmentEntry, type RuntimeMessageEntry } from "../../agent/message-history.js";
import { isToolSearchAnnouncementMetadata } from "../../tool/search/history.js";

/** 顾问请求的确定性投影：过滤 tool-search 公告、剥思维链、显式删掉被剥空的 assistant。 */
export interface AdvisorProjection {
  entries: RuntimeMessageEntry[];
  /** 投影内容哈希；与上次相同即跳过（第七道闸）。 */
  hash: string;
  /** 剥后投影的 token 估算；增量阈值按它算，与实际发送内容一致。 */
  tokens: number;
  /**
   * 缓存断点锚：首条含未配对工具调用之前的最后一条投影条目（无未配对时＝最后条目）。
   * 快判在 PreToolUse 剥待结果工具调用，最后投影条目易变；断点锚到稳定条目前缀才能跨咨询复用
   * （docs/custom/advisor.md §7）。请求侧据此放 cache_control，待结果尾部不进缓存。
   */
  cacheAnchorEntry?: RuntimeMessageEntry;
}

/**
 * 构造顾问请求的确定性投影。纯函数：同输入同输出字节。
 *
 * 顺序固定：先过滤 tool-search 公告条（顾问请求恒不发工具），再剥思维链，
 * 再剥掉没有结果配对的工具调用，最后删掉被剥空的 assistant（官方投影对空数组豁免，不会自动删）。
 */
export function buildAdvisorProjection(entries: readonly RuntimeMessageEntry[]): AdvisorProjection {
  // PreToolUse 时刻当前批的工具调用已入历史、结果还没入：带着无结果的工具调用发请求会被
  // AI SDK 的 convertToLanguageModelPrompt 校验拒掉（AI_MissingToolResultsError，2026-12-05 实机）。
  // 先收集已有结果的调用 id，投影时只保留配对的调用。
  const resolvedToolCallIds = new Set<string>();
  for (const entry of entries) {
    if (isRuntimeAttachmentEntry(entry)) continue;
    if (entry.message.role === "tool" && entry.message.toolCallId) {
      resolvedToolCallIds.add(entry.message.toolCallId);
    }
  }
  const projected: RuntimeMessageEntry[] = [];
  let cacheAnchorEntry: RuntimeMessageEntry | undefined;
  let volatileSeen = false;
  for (const entry of entries) {
    // tool-search 公告只在主会话有意义；顾问请求 tools 恒为空，公告对它只是噪声。
    if (isToolSearchAnnouncementMetadata(entry.metadata)) continue;
    // 含未配对工具调用的条目随结果到达而变（快判被剥、深审保留）；它及之后都不进缓存前缀。
    if (hasUnresolvedToolCall(entry, resolvedToolCallIds)) volatileSeen = true;
    const stripped = stripReasoningFromEntry(entry);
    if (stripped === undefined) continue;
    const paired = dropUnresolvedToolCalls(stripped, resolvedToolCallIds);
    if (paired === undefined) continue;
    projected.push(paired);
    if (!volatileSeen) cacheAnchorEntry = paired;
  }
  return {
    entries: projected,
    hash: hashProjection(projected),
    tokens: estimateRuntimeEntryTokens(projected),
    cacheAnchorEntry,
  };
}

/** assistant 条目是否含尚未配对结果的工具调用（附件条与非 assistant 恒否）。 */
function hasUnresolvedToolCall(
  entry: RuntimeMessageEntry,
  resolvedToolCallIds: ReadonlySet<string>,
): boolean {
  if (isRuntimeAttachmentEntry(entry)) return false;
  const { message } = entry;
  if (message.role !== "assistant" || !message.toolCalls?.length) return false;
  return message.toolCalls.some((call) => !resolvedToolCallIds.has(call.id));
}

/**
 * 剥掉没有结果配对的工具调用；调用全被剥掉且无可见正文时整条删除（否则留下空 assistant）。
 * 附件条与非 assistant 原样返回。
 */
function dropUnresolvedToolCalls(
  entry: RuntimeMessageEntry,
  resolvedToolCallIds: ReadonlySet<string>,
): RuntimeMessageEntry | undefined {
  if (isRuntimeAttachmentEntry(entry)) return entry;
  const { message } = entry;
  if (message.role !== "assistant" || !message.toolCalls?.length) return entry;
  const toolCalls = message.toolCalls.filter((call) => resolvedToolCallIds.has(call.id));
  if (toolCalls.length === message.toolCalls.length) return entry;
  const hasVisibleContent =
    typeof message.content === "string"
      ? message.content.trim().length > 0
      : message.content.length > 0;
  if (toolCalls.length === 0 && !hasVisibleContent) return undefined;
  return {
    ...entry,
    message: { ...message, toolCalls: toolCalls.length > 0 ? toolCalls : undefined },
  };
}

/**
 * 剥掉 assistant 的思维链块。返回 undefined 表示这条要被显式删掉。
 * 附件条原样保留；带工具调用的 assistant 即使剥空也保留（否则工具结果失去归属）。
 */
function stripReasoningFromEntry(entry: RuntimeMessageEntry): RuntimeMessageEntry | undefined {
  if (isRuntimeAttachmentEntry(entry)) return entry;
  const { message } = entry;
  if (message.role !== "assistant") return entry;
  if (!Array.isArray(message.content)) return entry;
  const content = message.content.filter((block) => block.type !== "reasoning");
  if (content.length === message.content.length) return entry;
  if (content.length === 0 && (message.toolCalls?.length ?? 0) === 0) return undefined;
  return { ...entry, message: { ...message, content } };
}

/** 投影内容哈希：稳定 JSON 之上取 FNV-1a，跨进程稳定。 */
function hashProjection(entries: readonly RuntimeMessageEntry[]): string {
  return `fnv1a:${fnv1a(stableJson(entries))}`;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}
