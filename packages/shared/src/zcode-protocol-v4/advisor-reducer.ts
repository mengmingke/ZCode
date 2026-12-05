// 顾问（advisor）状态键的**纯归约**：一条顾问事件 → 新的 advisor 状态。
//
// 与 advisor-state.ts（状态 schema）同居，因为它们是同一份词汇表的两半：schema 说
// 「状态长什么样」，这里说「事件怎么把它推进一格」。归约必须单一实现：投影、UI 预览与
// 未来的 TUI 镜像都读这一份，否则就是两个时钟。
//
// 本模块是纯函数：无 Date.now、无随机、无 I/O、绝不抛错。投影的**非纯部分**
// （事件接线、冷恢复归类、state.updated 发射）留在 bootstrap。
//
// 依赖方向：contracts → shared。所以输入事件类型在这里**结构化定义**，不 import contracts 的
// AdvisorConsultPayload；bootstrap 侧把有界 payload 赋给 AdvisorConsultEnvelope，
// 赋值本身就是两边形状不漂移的编译期闸。
import {
  ADVISOR_CONSULT_LIMIT,
  type AdvisorConsultEntry,
  type AdvisorConsultEnvelope,
  type AdvisorState,
} from "./advisor-state.js";

const TRIGGERS = ["step", "periodic", "tool", "stop", "failure", "active"] as const;
const TIERS = ["fast", "deep"] as const;
const STATES = ["consulting", "approved", "rejected", "advised", "skipped", "unavailable"] as const;
const VERDICTS = ["approve", "reject", "advise"] as const;

/** 终态：consulting 之后的五个态。终态不被迟到的 consulting 覆盖。 */
const TERMINAL_STATES = new Set<string>([
  "approved",
  "rejected",
  "advised",
  "skipped",
  "unavailable",
]);

/**
 * 一条顾问事件 → 新的 advisor 状态；**null** 表示「不产 delta」。
 *
 * null 的三种含义（投影侧据此不产 delta、revision 不抬）：
 * 1. 事件不可用：sequence 不是有限数字，或必填字段缺失/类型不对。
 * 2. 重放或迟到：事件日志序号 <= 已应用的最大序号（会话级单调，跨 runtime 稳定）。
 * 3. 语义无变化：同一 consultId 的内容与已有条目相同，或终态已定而迟到的 consulting 想覆盖它。
 */
export function reduceAdvisorState(
  previous: AdvisorState | undefined,
  envelope: AdvisorConsultEnvelope,
  limit: number = ADVISOR_CONSULT_LIMIT,
): AdvisorState | null {
  try {
    return reduceAdvisorConsult(previous, envelope as AdvisorConsultEnvelope | undefined, limit);
  } catch {
    // 归约绝不抛错：畸形事件一律当作「不产 delta」。
    return null;
  }
}

function reduceAdvisorConsult(
  previous: AdvisorState | undefined,
  envelope: AdvisorConsultEnvelope | undefined,
  limit: number,
): AdvisorState | null {
  const sequence = envelope?.sequence;
  // 水位闸：序号是事件日志序号（会话级单调、跨 runtime 稳定），必须是有限数字；
  // 重放与迟到事件一律不产 delta。顾问不自造序号——per-runtime 序号会在 runtime 重启后
  // 从 1 重来，被这道闸误判成重放，状态行就此冻结（审查缺陷 2）。
  if (typeof sequence !== "number" || !Number.isFinite(sequence)) return null;
  if (sequence <= (previous?.lastSequence ?? 0)) return null;

  const entry = readEntry(envelope, sequence);
  if (entry === null) return null;

  const consults = previous === undefined ? [] : [...previous.consults];
  const index = consults.findIndex((candidate) => candidate.consultId === entry.consultId);
  const existing = index >= 0 ? consults[index] : undefined;

  // 终态不被迟到的 consulting 覆盖：终态已定就保持终态。
  if (
    existing !== undefined &&
    TERMINAL_STATES.has(existing.state) &&
    entry.state === "consulting"
  ) {
    return null;
  }
  // 内容无变化：不产 delta、revision 不抬（重复的终态事件不该把状态键刷一遍）。
  if (existing !== undefined && sameEntryContent(existing, entry)) return null;

  if (index >= 0) consults[index] = entry;
  else consults.push(entry);

  // 只保留最近 N 条（最新在末尾）；丢弃时置 truncated，且一旦丢过就保持标记。
  const bounded = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : ADVISOR_CONSULT_LIMIT;
  let truncated = previous?.truncated === true;
  if (consults.length > bounded) {
    consults.splice(0, consults.length - bounded);
    truncated = true;
  }

  const next: AdvisorState = {
    lastSequence: sequence,
    ...(truncated ? { truncated: true } : {}),
    consults,
  };
  // 兜底：结果与 previous 结构完全相同时不产 delta。
  if (previous !== undefined && sameState(previous, next)) return null;
  return next;
}

/**
 * 事件 → 条目。必填字段（consultId/trigger/tier/state）缺失或类型不对 → null（整条事件不可用）；
 * 可选字段类型不对 → 忽略该字段，不让一条脏事件毁掉整条咨询。
 */
function readEntry(
  envelope: AdvisorConsultEnvelope | undefined,
  sequence: number,
): AdvisorConsultEntry | null {
  if (envelope === undefined) return null;
  const consultId = typeof envelope.consultId === "string" ? envelope.consultId.trim() : "";
  if (consultId.length === 0) return null;
  const trigger = readEnum(envelope.trigger, TRIGGERS);
  if (trigger === undefined) return null;
  const tier = readEnum(envelope.tier, TIERS);
  if (tier === undefined) return null;
  const state = readEnum(envelope.state, STATES);
  if (state === undefined) return null;

  const verdict = readEnum(envelope.verdict, VERDICTS);
  const adviceText = readString(envelope.adviceText);
  const reasoningText = readString(envelope.reasoningText);
  const skipReason = readString(envelope.skipReason);
  const model = readModel(envelope.model);
  const durationMs = readNumber(envelope.durationMs);
  const usage = readUsage(envelope.usage);

  return {
    consultId,
    trigger,
    tier,
    state,
    ...(verdict === undefined ? {} : { verdict }),
    ...(adviceText === undefined ? {} : { adviceText }),
    ...(reasoningText === undefined ? {} : { reasoningText }),
    ...(model === undefined ? {} : { model }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(usage === undefined ? {} : { usage }),
    ...(skipReason === undefined ? {} : { skipReason }),
    sequence,
  };
}

function readEnum<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  if (typeof value !== "string") return undefined;
  return options.find((option) => option === value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readModel(
  value: unknown,
): { providerId: string; modelId: string; reasoningLevel?: string } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const providerId = readString(record.providerId);
  const modelId = readString(record.modelId);
  if (providerId === undefined || modelId === undefined) return undefined;
  const reasoningLevel = readString(record.reasoningLevel);
  return {
    providerId,
    modelId,
    ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
  };
}

function readUsage(value: unknown):
  | {
      input: number;
      cacheRead: number;
      cacheWrite: number;
      output: number;
      reasoning: number;
    }
  | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const input = readNumber(record.input);
  const cacheRead = readNumber(record.cacheRead);
  const cacheWrite = readNumber(record.cacheWrite);
  const output = readNumber(record.output);
  const reasoning = readNumber(record.reasoning);
  if (
    input === undefined ||
    cacheRead === undefined ||
    cacheWrite === undefined ||
    output === undefined ||
    reasoning === undefined
  ) {
    return undefined;
  }
  return { input, cacheRead, cacheWrite, output, reasoning };
}

/** 条目内容比较：**忽略 sequence 簿记**，其余字段逐项比。 */
function sameEntryContent(left: AdvisorConsultEntry, right: AdvisorConsultEntry): boolean {
  return (
    left.consultId === right.consultId &&
    left.trigger === right.trigger &&
    left.tier === right.tier &&
    left.state === right.state &&
    left.verdict === right.verdict &&
    left.adviceText === right.adviceText &&
    left.reasoningText === right.reasoningText &&
    left.durationMs === right.durationMs &&
    left.skipReason === right.skipReason &&
    sameModel(left.model, right.model) &&
    sameUsage(left.usage, right.usage)
  );
}

function sameModel(
  left: AdvisorConsultEntry["model"],
  right: AdvisorConsultEntry["model"],
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.providerId === right.providerId &&
    left.modelId === right.modelId &&
    left.reasoningLevel === right.reasoningLevel
  );
}

function sameUsage(
  left: AdvisorConsultEntry["usage"],
  right: AdvisorConsultEntry["usage"],
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.input === right.input &&
    left.cacheRead === right.cacheRead &&
    left.cacheWrite === right.cacheWrite &&
    left.output === right.output &&
    left.reasoning === right.reasoning
  );
}

function sameState(left: AdvisorState, right: AdvisorState): boolean {
  if (left.lastSequence !== right.lastSequence) return false;
  if ((left.truncated ?? false) !== (right.truncated ?? false)) return false;
  if (left.consults.length !== right.consults.length) return false;
  return left.consults.every((entry, index) => {
    const other = right.consults[index];
    if (other === undefined) return false;
    return entry.sequence === other.sequence && sameEntryContent(entry, other);
  });
}
