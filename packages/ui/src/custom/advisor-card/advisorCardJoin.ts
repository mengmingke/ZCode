import type { AdvisorConsultEntry, AdvisorState } from "@zcode/shared/zcode-protocol-v4";

/** 展开区里展示的历史条数上限（更早的咨询不再列出）。 */
export const ADVISOR_CARD_HISTORY_LIMIT = 5;

/** 展示用的一条咨询：协议条目原样搬运，不在这里推导任何状态。 */
export interface AdvisorConsultCardRow {
  consultId: string;
  trigger: AdvisorConsultEntry["trigger"];
  tier: AdvisorConsultEntry["tier"];
  state: AdvisorConsultEntry["state"];
  verdict: AdvisorConsultEntry["verdict"];
  adviceText: string | undefined;
  reasoningText: string | undefined;
  model: AdvisorConsultEntry["model"];
  durationMs: number | undefined;
  usage: AdvisorConsultEntry["usage"];
  skipReason: string | undefined;
  sequence: number;
}

/** 状态行要展示的全部内容：最近一条 + 更早的历史。 */
export interface AdvisorCardModel {
  /** 最近一次有更新的咨询（sequence 最大的那一条）。 */
  latest: AdvisorConsultCardRow;
  /** 更早的咨询，时间正序（最新在末尾）。 */
  history: AdvisorConsultCardRow[];
  /** 状态键被截断过：更早的咨询已被丢弃。 */
  truncated: boolean;
}

/**
 * 状态键 → 展示模型。**纯函数**：不引入 React，不读时钟，不猜状态。
 *
 * 缺席或空表时返回 null：顾问默认关闭时主会话界面不留任何痕迹。
 * 「最新」取 sequence 最大的那一条——条目里的 sequence 是该条目内容最后一次更新对应的
 * 事件序号，所以迟到的终态也能正确地成为最新。
 */
export function buildAdvisorCardModel(state: AdvisorState | undefined): AdvisorCardModel | null {
  if (state === undefined) return null;
  const consults = state.consults ?? [];
  const first = consults[0];
  if (first === undefined) return null;
  let latest = first;
  for (const entry of consults) {
    if (entry.sequence > latest.sequence) latest = entry;
  }
  const history = consults
    .filter((entry) => entry.consultId !== latest.consultId)
    .slice(-ADVISOR_CARD_HISTORY_LIMIT)
    .map(toCardRow);
  return { latest: toCardRow(latest), history, truncated: state.truncated === true };
}

function toCardRow(entry: AdvisorConsultEntry): AdvisorConsultCardRow {
  return {
    consultId: entry.consultId,
    trigger: entry.trigger,
    tier: entry.tier,
    state: entry.state,
    verdict: entry.verdict,
    adviceText: entry.adviceText,
    reasoningText: entry.reasoningText,
    model: entry.model,
    durationMs: entry.durationMs,
    usage: entry.usage,
    skipReason: entry.skipReason,
    sequence: entry.sequence,
  };
}

/** 耗时文案；毫秒以下按毫秒说，之上按秒说（一位小数）。 */
export function formatAdvisorDurationMs(durationMs: number | undefined): string | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return undefined;
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`;
  return `${(durationMs / 1000).toFixed(1)} s`;
}
