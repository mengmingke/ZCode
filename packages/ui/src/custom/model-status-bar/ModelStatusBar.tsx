import { useEffect, useRef, useState } from "react";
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
const REFRESH_INTERVAL_MS = 500;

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
): StatusFacts | null {
  const snapshot = store.getState().snapshot;
  if (!snapshot || snapshot.sessionId !== sessionId) return null;
  let turn: StatusFacts["turn"] = null;
  let rounds = 0;
  const streamRows: StreamTextRow[] = [];
  for (const row of snapshot.rows.window) {
    if (row.kind === "turnHeader") {
      rounds += 1;
      turn = {
        key: `${row.turnId}:${row.startedAt}`,
        turnId: row.turnId,
        state: row.state,
        outputTokens: row.outputTokens,
      };
    } else if (row.kind === "assistantText" || row.kind === "reasoning") {
      streamRows.push({ rowId: row.rowId, text: row.text });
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
}: ModelStatusBarProps) {
  const { locale } = useZCodeIntl();
  const labels = LABELS[locale] ?? LABELS["en-US"]!;
  const zcodeAgentService = useZCodeAgentService(
    workspacePath,
    remoteSessionId ?? null,
    workspaceIdentity ?? null,
  );
  const trackerRef = useRef<StatusBarTracker | null>(null);
  const [model, setModel] = useState<StatusBarModel | null>(null);

  // 只读订阅会话投影：生成中最多每 REFRESH_INTERVAL_MS 毫秒重渲染一次，不生成时立即更新且没有定时器。
  useEffect(() => {
    if (!store || !sessionId) return;
    const tracker = new StatusBarTracker();
    trackerRef.current = tracker;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      timer = null;
      const facts = readFacts(store, sessionId);
      if (facts) setModel(tracker.update(facts, performance.now()));
    };
    const onChange = () => {
      if (timer !== null) return;
      const facts = readFacts(store, sessionId);
      if (!facts) return;
      if (facts.turn?.state === "running") {
        timer = setTimeout(tick, REFRESH_INTERVAL_MS);
        return;
      }
      setModel(tracker.update(facts, performance.now()));
    };
    onChange();
    const unsubscribe = store.subscribe(onChange);
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
      trackerRef.current = null;
    };
  }, [store, sessionId]);

  // 官方模型请求指标：请求完成后用精确的首内容时间、输出与生成时长覆盖估算。旧 CLI / Host 不发时保持估算。
  useEffect(() => {
    if (!store || !sessionId) return;
    const subscribe = zcodeAgentService.onDynamicModelRequestMetrics;
    if (!subscribe) return;
    const subscription = subscribe({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    })((fact) => {
      if (fact.sessionId !== sessionId || fact.querySource !== "main_turn") return;
      const tracker = trackerRef.current;
      if (!tracker) return;
      tracker.recordRequest(fact);
      const facts = readFacts(store, sessionId);
      if (facts) setModel(tracker.update(facts, performance.now()));
    });
    return () => subscription.dispose();
  }, [store, sessionId, workspacePath, workspaceIdentity, zcodeAgentService]);

  return model ? <StatusBarView model={model} labels={labels} /> : null;
}
