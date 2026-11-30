/**
 * 模型状态栏的纯逻辑：估算、格式化、跟踪器、派生模型。不依赖 React 与 DOM，
 * 可被 custom/tests 直接导入。规格：docs/custom/model-status-bar.md。
 */
import { calculateOutputTps } from "@zcode/shared";
import type { ModelRequestMetricsFact } from "@zcode/shared/zcode-protocol-v4";

/** 实时速率的滑动窗口（毫秒）。 */
export const RATE_WINDOW_MS = 2000;
/** 窗口内首尾样本至少间隔这么久才出速率，避免相邻样本相除放大抖动。 */
const MIN_RATE_SPAN_MS = 200;
const MIN_FINAL_RATE_SPAN_MS = 40;
/**
 * 一次投影通知里到达的估算 token 超过这个数，视为断线重连后的回放：不计入速率窗口，并重置窗口基线。
 * shortcut: 按量判断回放，阈值以下的回放仍会被当成实时流量；请求完成后会被精确值覆盖。
 */
const REPLAY_TOKEN_THRESHOLD = 800;

export interface StreamTextRow {
  rowId: number;
  text: string;
  responseId?: string;
}

export interface TurnFacts {
  /** 轮的标识：turnId 加开始时间，编辑重发复用 turnId 时也能区分。 */
  key: string;
  turnId?: string;
  state: string;
  outputTokens?: number;
}

export interface StatusFacts {
  /** 最近一轮的轮头；会话没有轮次时为 null。 */
  turn: TurnFacts | null;
  /** 当前行窗口里流式文本行（助手正文、推理）的当前全文。 */
  streamRows: readonly StreamTextRow[];
  /** 行窗口里的轮头数量。 */
  rounds: number;
  cumulative: { inputTokens: number; cacheReadTokens: number; outputTokens: number };
  /** 累计平均缓存命中率，0 到 1；未知为 null。 */
  cacheHitRate: number | null;
}

export interface StatusBarModel {
  running: boolean;
  /** 首 token 延迟（毫秒）。 */
  ttftMs: number | null;
  tokensPerSecond: number | null;
  rateEstimated?: boolean;
  /** 最近一轮的输出 token。 */
  turnOutputTokens: number | null;
  outputEstimated?: boolean;
  rounds: number;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheHitRate: number | null;
  outputTokens: number | null;
  /** 会话没有轮次，状态栏不显示。 */
  empty: boolean;
}

/** 流式文本的 token 粗估：CJK 每字约 1 token，其余约每 4 字符 1 token。结果可为小数，累加后再取整。 */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (let i = 0; i < text.length; i++) {
    tokens += text.charCodeAt(i) > 0x2e7f ? 1 : 0.25;
  }
  return tokens;
}

/** 10 以内保留一位小数，以上取整。先乘 10 再取整，规避 toFixed 的二进制表示误差（如 0.15）。 */
const roundSignificant = (value: number): string =>
  value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value));

/** 999 以内原样；以上缩写为 k / m / b，10 以内保留一位小数。 */
export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return "0";
  if (tokens < 1000) return String(Math.round(tokens));
  const units = ["k", "m", "b"] as const;
  let value = tokens / 1000;
  let index = 0;
  // 四舍五入会进位到 1000 时提前换上一级单位，避免出现 "1000k"。
  while (value >= 999.5 && index < units.length - 1) {
    value /= 1000;
    index += 1;
  }
  return roundSignificant(value) + units[index]!;
}

/** 延迟：10 秒以内保留一位小数，以上取整。 */
export function formatLatency(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  return roundSignificant(seconds) + "s";
}

export function formatRate(tokensPerSecond: number): string {
  return roundSignificant(Math.max(0, tokensPerSecond));
}

/** 命中率：0 到 1 的比值，固定两位小数。先放大再取整，规避 toFixed 的二进制表示误差。 */
export function formatHitRate(ratio: number): string {
  if (!Number.isFinite(ratio)) return "0.00%";
  const percent = Math.max(0, Math.min(1, ratio)) * 100;
  return (Math.round(percent * 100 + 1e-9) / 100).toFixed(2) + "%";
}

interface Sample {
  at: number;
  tokens: number;
}

/**
 * 跟踪"投影不保存"的观测事实：渲染层看到本轮开始、首个增量到达的时刻，以及流式文本的估算 token。
 * 精确事实（请求指标）到达后覆盖估算。时间一律取渲染层的单调时钟，不与协议时间戳相减。
 */
export class StatusBarTracker {
  private turnKey: string | null = null;
  private turnId: string | undefined;
  private turnRunning = false;
  /** 本轮是从空行开始被观测到的；只有这时首 token 的估算才可信。 */
  private fresh = false;
  private turnStartedAt: number | null = null;
  private rowLengths = new Map<number, number>();
  private responseId: string | undefined;
  /** 当前请求内的估算输出；请求完成并拿到精确值后清零。 */
  private estimatedTokens = 0;
  private confirmedTokens = 0;
  private approximateCompletedTokens = 0;
  private requestIds = new Set<string>();
  private hasIncompleteRate = false;
  private confirmedDecodeMs = 0;
  private samples: Sample[] = [];
  private firstDeltaAt: number | null = null;
  private firstContentMs: number | null = null;
  private lastRate: number | null = null;
  private lastRateEstimated = false;

  /** 官方请求指标到达。只接受当前轮的请求；首个请求的首内容时间作为本轮的首 token。 */
  recordRequest(fact: ModelRequestMetricsFact): void {
    if (!this.turnKey || fact.turnId !== this.turnId || this.requestIds.has(fact.requestId)) return;
    this.requestIds.add(fact.requestId);
    if (this.requestIds.size === 1 && fact.timeToFirstContentMs !== undefined) {
      this.firstContentMs = fact.timeToFirstContentMs;
    }
    const decodeMs =
      fact.timeToFirstContentMs === undefined ? null : fact.durationMs - fact.timeToFirstContentMs;
    // 有可见文本却返回零用量时，按缺少用量处理，避免兼容 API 清掉已有估算。
    const outputTokens =
      fact.outputTokens === 0 && this.estimatedTokens > 0 ? undefined : fact.outputTokens;
    const rate = calculateOutputTps(outputTokens, decodeMs);
    if (outputTokens === undefined) this.approximateCompletedTokens += this.estimatedTokens;
    else this.confirmedTokens += outputTokens;
    if (rate !== null && rate > 0 && decodeMs !== null) {
      this.confirmedDecodeMs += decodeMs;
      this.lastRate = rate;
      this.lastRateEstimated = false;
    } else {
      this.hasIncompleteRate = true;
      this.updateLiveRate(MIN_FINAL_RATE_SPAN_MS);
    }
    this.estimatedTokens = 0;
    this.samples = [];
  }

  /** 每次投影通知调用；返回当前应显示的模型。重复调用同一份事实结果不变。 */
  update(facts: StatusFacts, now: number): StatusBarModel {
    const turn = facts.turn;
    if (!turn) {
      this.reset();
    } else {
      const restarted = turn.key === this.turnKey && !this.turnRunning && turn.state === "running";
      if (turn.key !== this.turnKey || restarted) this.begin(turn, facts.streamRows, now);
      this.turnRunning = turn.state === "running";
      this.ingest(facts.streamRows, now);
      if (!this.turnRunning) this.updateLiveRate(MIN_FINAL_RATE_SPAN_MS);
    }
    return this.derive(facts);
  }

  private reset(): void {
    this.turnKey = null;
    this.turnId = undefined;
    this.turnRunning = false;
    this.rowLengths = new Map();
    this.responseId = undefined;
    this.estimatedTokens = 0;
    this.confirmedTokens = 0;
    this.approximateCompletedTokens = 0;
    this.requestIds.clear();
    this.hasIncompleteRate = false;
    this.confirmedDecodeMs = 0;
    this.samples = [];
    this.firstDeltaAt = null;
    this.firstContentMs = null;
    this.lastRate = null;
    this.lastRateEstimated = false;
  }

  private begin(turn: TurnFacts, rows: readonly StreamTextRow[], now: number): void {
    this.turnKey = turn.key;
    this.turnId = turn.turnId;
    // 行里已有文本说明是中途接手（切换到正在生成的会话、首帧迟到），此时测到的首 token 不可信。
    this.fresh = turn.state === "running" && !rows.some((row) => row.text.length > 0);
    this.turnStartedAt = this.fresh ? now : null;
    this.rowLengths = new Map(rows.map((row) => [row.rowId, row.text.length]));
    this.responseId = rows.at(-1)?.responseId;
    this.estimatedTokens = 0;
    this.confirmedTokens = 0;
    this.approximateCompletedTokens = 0;
    this.requestIds.clear();
    this.hasIncompleteRate = false;
    this.confirmedDecodeMs = 0;
    this.samples = [];
    this.firstDeltaAt = null;
    this.firstContentMs = null;
    this.lastRate = null;
    this.lastRateEstimated = false;
  }

  private ingest(rows: readonly StreamTextRow[], now: number): void {
    let added = 0;
    for (const row of rows) {
      const previousLength = this.rowLengths.get(row.rowId) ?? 0;
      if (row.text.length <= previousLength) continue;
      if (row.responseId && row.responseId !== this.responseId) {
        // 请求换代时以新响应为采样起点，避免将中间的工具等待混入生成时间。
        this.responseId = row.responseId;
        this.samples = [];
        added = 0;
      }
      const tokens = estimateTokens(row.text.slice(previousLength));
      added += tokens;
      this.estimatedTokens += tokens;
      this.rowLengths.set(row.rowId, row.text.length);
    }
    if (added <= 0) return;
    // 回放的量不进速率窗口，并以它为新的基线，否则窗口首尾相减时会把这一跳算成实时速度。
    if (added > REPLAY_TOKEN_THRESHOLD) {
      this.samples = [];
      return;
    }
    this.firstDeltaAt ??= now;
    // 采样按投影到达时刻，渲染节流不能把多帧折成一个样本。
    this.samples = this.samples.filter((sample) => sample.at >= now - RATE_WINDOW_MS);
    this.samples.push({ at: now, tokens: this.estimatedTokens });
    this.updateLiveRate(MIN_RATE_SPAN_MS);
  }

  private updateLiveRate(minSpanMs: number): void {
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!first || !last) return;
    const spanMs = last.at - first.at;
    const tokens = last.tokens - first.tokens;
    if (spanMs < minSpanMs || tokens <= 0) return;
    this.lastRate = (tokens * 1000) / spanMs;
    this.lastRateEstimated = true;
  }

  private derive(facts: StatusFacts): StatusBarModel {
    const turn = facts.turn;
    if (!turn) {
      return {
        running: false,
        ttftMs: null,
        tokensPerSecond: null,
        turnOutputTokens: null,
        rounds: 0,
        inputTokens: null,
        cacheReadTokens: null,
        cacheHitRate: null,
        outputTokens: null,
        empty: true,
      };
    }
    let ttftMs = this.firstContentMs;
    if (
      ttftMs === null &&
      this.fresh &&
      this.firstDeltaAt !== null &&
      this.turnStartedAt !== null
    ) {
      ttftMs = Math.max(0, this.firstDeltaAt - this.turnStartedAt);
    }
    const confirmedRate =
      !this.turnRunning && !this.hasIncompleteRate
        ? calculateOutputTps(this.confirmedTokens, this.confirmedDecodeMs)
        : null;
    const authoritativeOutput = Math.max(turn.outputTokens ?? 0, this.confirmedTokens);
    // 已结束的轮优先使用投影用量，同时保留明确缺少用量的请求估算。
    const pendingOutput = this.turnRunning || authoritativeOutput === 0 ? this.estimatedTokens : 0;
    const displayOutput = Math.max(
      authoritativeOutput,
      this.confirmedTokens + this.approximateCompletedTokens + pendingOutput,
    );
    const { cumulative } = facts;
    return {
      running: this.turnRunning,
      ttftMs,
      tokensPerSecond: confirmedRate ?? this.lastRate,
      rateEstimated: confirmedRate === null && this.lastRateEstimated,
      turnOutputTokens: displayOutput > 0 ? Math.round(displayOutput) : (turn.outputTokens ?? null),
      outputEstimated: displayOutput > authoritativeOutput,
      rounds: facts.rounds,
      inputTokens: cumulative.inputTokens > 0 ? cumulative.inputTokens : null,
      cacheReadTokens: cumulative.cacheReadTokens > 0 ? cumulative.cacheReadTokens : null,
      cacheHitRate: facts.cacheHitRate,
      outputTokens: cumulative.outputTokens > 0 ? cumulative.outputTokens : null,
      empty: false,
    };
  }
}
