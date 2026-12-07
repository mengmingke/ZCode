import { estimateRuntimeEntryTokens } from "../../runtime/helpers/compact-selection.js";
import {
  isRuntimeAttachmentEntry,
  type ModelInputMessage,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { isToolSearchAnnouncementMetadata } from "../../tool/search/history.js";

/**
 * 顾问上下文的逐条字符上限。压缩必须是逐条纯函数：同一条历史永远得到同一结果，前缀才能只追加、
 * 跨咨询复用缓存。全局窗口或滚动摘要会随咨询次数改写前缀，不采用（docs/custom/advisor.md §5.1）。
 */
const ADVISOR_CHAR_LIMIT = {
  user: 6000,
  assistant: 4000,
  tool: 800,
  toolInput: 400,
  attachment: 600,
} as const;

/** 顾问请求的确定性投影：过滤 tool-search 公告、剥思维链、显式删掉被剥空的 assistant，再按条压缩。 */
export interface AdvisorProjection {
  /** 发送用的压缩投影。 */
  entries: RuntimeMessageEntry[];
  /** 闸门用：未压缩投影的内容哈希；与上次相同即跳过（第七道闸）。 */
  hash: string;
  /** 闸门用：未压缩投影的 token 估算；增量阈值按它算，触发频率不随压缩变化。 */
  tokens: number;
  /** 发送内容的 token 估算；只用于按剩余窗口封顶顾问输出。 */
  sentTokens: number;
  /**
   * 缓存断点锚：首条含未配对工具调用之前的最后一条压缩条目（无未配对时＝最后条目）。
   * 快判在 PreToolUse 剥待结果工具调用，最后投影条目易变；断点锚到稳定条目前缀才能跨咨询复用
   * （docs/custom/advisor.md §7）。请求侧据此放 cache_control，待结果尾部不进缓存。
   */
  cacheAnchorEntry?: RuntimeMessageEntry;
}

/**
 * 构造顾问请求的确定性投影。纯函数：同输入同输出字节。
 *
 * 顺序固定：先过滤 tool-search 公告条（顾问请求恒不发工具）与主模型 system 条目，再剥思维链，
 * 再剥掉没有结果配对的工具调用，最后删掉被剥空的 assistant（官方投影对空数组豁免，不会自动删）。
 * 压缩在最后逐条进行；闸门用的 hash/tokens 取未压缩结果。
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
  const full: RuntimeMessageEntry[] = [];
  const sent: RuntimeMessageEntry[] = [];
  const seenReminders = new Set<string>();
  let cacheAnchorEntry: RuntimeMessageEntry | undefined;
  let volatileSeen = false;
  for (const entry of entries) {
    // 主模型身份和请教指引曾让顾问反过来执行主任务；顾问只用自己的 system。
    if (!isRuntimeAttachmentEntry(entry) && entry.message.role === "system") continue;
    // tool-search 公告只在主会话有意义；顾问请求 tools 恒为空，公告对它只是噪声。
    if (isToolSearchAnnouncementMetadata(entry.metadata)) continue;
    if (isRuntimeAttachmentEntry(entry)) {
      // 同来源同内容的提醒只留第一次：重复提醒不占顾问上下文，也不改写前缀。
      const key = `${entry.metadata.source}\n${entry.content}`;
      if (seenReminders.has(key)) continue;
      seenReminders.add(key);
    }
    // 含未配对工具调用的条目随结果到达而变（快判被剥、深审保留）；它及之后都不进缓存前缀。
    if (hasUnresolvedToolCall(entry, resolvedToolCallIds)) volatileSeen = true;
    const stripped = stripReasoningFromEntry(entry);
    if (stripped === undefined) continue;
    const paired = dropUnresolvedToolCalls(stripped, resolvedToolCallIds);
    if (paired === undefined) continue;
    full.push(paired);
    const condensed = condenseEntry(paired);
    sent.push(condensed);
    if (!volatileSeen) cacheAnchorEntry = condensed;
  }
  return {
    entries: sent,
    hash: hashProjection(full),
    tokens: estimateRuntimeEntryTokens(full),
    sentTokens: estimateRuntimeEntryTokens(sent),
    cacheAnchorEntry,
  };
}

/** 逐条压缩：超限才新建对象，未超限原样返回（保持引用，前缀字节不变）。 */
function condenseEntry(entry: RuntimeMessageEntry): RuntimeMessageEntry {
  if (isRuntimeAttachmentEntry(entry)) {
    const content = truncateText(entry.content, ADVISOR_CHAR_LIMIT.attachment);
    return content === entry.content ? entry : { ...entry, content };
  }
  const { message } = entry;
  const limit =
    message.role === "user"
      ? ADVISOR_CHAR_LIMIT.user
      : message.role === "assistant"
        ? ADVISOR_CHAR_LIMIT.assistant
        : ADVISOR_CHAR_LIMIT.tool;
  const content = truncateContent(message.content, limit);
  const toolCalls = message.toolCalls?.map(condenseToolCall);
  const callsUnchanged =
    toolCalls === undefined || toolCalls.every((call, index) => call === message.toolCalls![index]);
  if (content === message.content && callsUnchanged) return entry;
  return {
    ...entry,
    message: { ...message, content, ...(toolCalls === undefined ? {} : { toolCalls }) },
  };
}

/** 保留开头与结尾并标出丢弃量：命令输出的开头是意图、结尾常是报错。 */
function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const tail = Math.min(200, Math.floor(limit / 4));
  const head = limit - tail;
  const dropped = text.length - head - tail;
  const tailText = tail > 0 ? text.slice(-tail) : "";
  return `${text.slice(0, head)}\n…[${dropped} chars truncated]…\n${tailText}`;
}

function truncateContent(
  content: ModelInputMessage["content"],
  limit: number,
): ModelInputMessage["content"] {
  if (typeof content === "string") return truncateText(content, limit);
  let remaining = limit;
  let changed = false;
  const blocks = content.map((block) => {
    if (block.type !== "text") return block;
    const text = truncateText(block.text, remaining);
    remaining -= Math.min(block.text.length, remaining);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? blocks : content;
}

/** 超长入参换成预览对象：provider 要求 tool call 的 input 仍是对象，不能塞字符串。 */
function condenseToolCall<T extends { input: unknown }>(call: T): T {
  let json: string | undefined;
  try {
    json = JSON.stringify(call.input);
  } catch {
    return call;
  }
  if (json === undefined || json.length <= ADVISOR_CHAR_LIMIT.toolInput) return call;
  return { ...call, input: { truncatedInput: truncateText(json, ADVISOR_CHAR_LIMIT.toolInput) } };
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
