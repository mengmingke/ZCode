import { useEffect, useState } from "react";
import type { Locale } from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useZCodeAgentService } from "@/hooks/useZCodeAgentService.js";
import type { ModelStatusBarProps } from "./contract.js";
import {
  StatusBarTracker,
  type StatusFacts,
  type StatusBarModel,
  type StreamTextRow,
} from "./metrics.js";
import { StatusBarView, type StatusBarLabels } from "./StatusBarView.js";

/** 生成中的重渲染间隔。 */
const REFRESH_INTERVAL_MS = 200;

// 自定义文案放模块内，按当前语言取值，不合并进官方语言文件（CUSTOM.md 第 5 节）。
const LABELS: Partial<Record<Locale, StatusBarLabels>> = {
  "zh-CN": {
    firstToken: "首 token",
    output: "out",
    round: (rounds) => `第 ${rounds} 轮`,
    input: "输入",
    cacheHit: "命中",
    averageHitRate: "平均命中",
    totalOutput: "累出",
  },
  "en-US": {
    firstToken: "first token",
    output: "out",
    round: (rounds) => `round ${rounds}`,
    input: "in",
    cacheHit: "cache",
    averageHitRate: "avg hit",
    totalOutput: "total out",
  },
};

/** 从投影快照取状态栏要的事实。会话不匹配或快照未到时返回 null。 */
function readFacts(
  store: NonNullable<ModelStatusBarProps["store"]>,
  sessionId: string,
  snapshot = store.getState().snapshot,
): StatusFacts | null {
  if (!snapshot || snapshot.sessionId !== sessionId) return null;
  let turn: StatusFacts["turn"] = null;
  let rounds = 0;
  const streamRows: StreamTextRow[] = [];
  for (const row of snapshot.rows.window) {
    if (row.kind === "turnHeader") {
      rounds += 1;
      streamRows.length = 0;
      turn = {
        key: `${snapshot.logEpoch}:${row.turnId}:${row.startedAt}`,
        turnId: row.turnId,
        state: row.state,
        outputTokens: row.outputTokens,
      };
    } else if (
      row.turnId === turn?.turnId &&
      (row.kind === "assistantText" || row.kind === "reasoning")
    ) {
      streamRows.push({ rowId: row.rowId, text: row.text, responseId: row.assistantResponseId });
    }
  }
  const usage = snapshot.usage;
  return {
    turn,
    streamRows,
    rounds,
    cumulative: usage.cumulative,
    cacheHitRate: usage.contextWindow?.cache?.hitRate ?? null,
  };
}

export function ModelStatusBar({
  sessionId,
  store,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  embedded = false,
}: ModelStatusBarProps) {
  const { locale } = useZCodeIntl();
  const labels = LABELS[locale] ?? LABELS["en-US"]!;
  const zcodeAgentService = useZCodeAgentService(
    workspacePath,
    remoteSessionId ?? null,
    workspaceIdentity ?? null,
  );
  const [observed, setObserved] = useState<{
    store: ModelStatusBarProps["store"];
    sessionId: string;
    model: StatusBarModel;
  } | null>(null);

  useEffect(() => {
    if (!store || !sessionId) return;
    let tracker = new StatusBarTracker();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previousSnapshot: ReturnType<typeof store.getState>["snapshot"] = null;
    let previousTurn: string | undefined;
    let latest: StatusBarModel | undefined;
    let published: StatusBarModel | undefined;
    let publishedAt = -Infinity;
    const publish = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (!latest) return;
      if (
        published &&
        Object.keys(latest).every(
          (key) => latest![key as keyof StatusBarModel] === published![key as keyof StatusBarModel],
        )
      )
        return;
      published = latest;
      publishedAt = performance.now();
      setObserved({ store, sessionId, model: latest });
    };
    const onChange = () => {
      const snapshot = store.getState().snapshot;
      if (snapshot === previousSnapshot) return;
      previousSnapshot = snapshot;
      const facts = readFacts(store, sessionId, snapshot);
      if (!facts) {
        // 投影失效后，旧定时器和样本都不能覆盖随后恢复的状态。
        clearTimeout(timer);
        timer = undefined;
        tracker = new StatusBarTracker();
        latest = published = undefined;
        previousTurn = undefined;
        setObserved(null);
        return;
      }
      const now = performance.now();
      const turn = facts.turn?.key;
      latest = tracker.update(facts, now);
      // 旧实现等到定时器才读快照，快轮可能错过全部中间帧。这里每帧采样，只合并 React 更新。
      const immediate =
        turn !== previousTurn ||
        latest.running !== published?.running ||
        (latest.ttftMs !== null && published?.ttftMs == null) ||
        (latest.tokensPerSecond !== null && published?.tokensPerSecond == null) ||
        !latest.running;
      previousTurn = turn;
      const remaining = REFRESH_INTERVAL_MS - (now - publishedAt);
      if (immediate || remaining <= 0) publish();
      else timer ??= setTimeout(publish, remaining);
    };
    onChange();
    const unsubscribe = store.subscribe(onChange);
    const subscription = zcodeAgentService.onDynamicModelRequestMetrics?.({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    })((fact) => {
      if (fact.sessionId !== sessionId || fact.querySource !== "main_turn") return;
      const facts = readFacts(store, sessionId);
      if (!facts) return;
      tracker.recordRequest(fact);
      latest = tracker.update(facts, performance.now());
      publish();
    });
    return () => {
      unsubscribe();
      subscription?.dispose();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [store, sessionId, workspacePath, workspaceIdentity, zcodeAgentService]);
  const model =
    observed && observed.store === store && observed.sessionId === sessionId
      ? observed.model
      : null;

  return model ? <StatusBarView model={model} labels={labels} embedded={embedded} /> : null;
}
