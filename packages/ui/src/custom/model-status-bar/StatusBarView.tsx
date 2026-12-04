import React, { useEffect, useRef, type ReactNode } from "react";
import { createCapsuleFxController, type CapsuleFxController } from "./capsuleFx.js";
import {
  formatHitRate,
  formatLatency,
  formatRate,
  formatTokenCount,
  type StatusBarModel,
} from "./metrics.js";

export interface StatusBarLabels {
  firstToken: string;
  output: string;
  round: (rounds: number) => string;
  input: string;
  cacheHit: string;
  averageHitRate: string;
  totalOutput: string;
}

/** 容器宽度低于该值（rem）时隐藏对应分段。必须是完整字面量，Tailwind 才会生成。 */
const OVERFLOW_CLASS_NAMES = {
  15: "@max-[15rem]:hidden",
  18: "@max-[18rem]:hidden",
  24: "@max-[24rem]:hidden",
  27: "@max-[27rem]:hidden",
  30: "@max-[30rem]:hidden",
  34: "@max-[34rem]:hidden",
} as const;

interface Segment {
  /** 容器宽度低于该值时隐藏；null 表示始终保留。 */
  hideBelow: keyof typeof OVERFLOW_CLASS_NAMES | null;
  /** 与前一段之间的分隔符。 */
  separator: string;
  /** 会话累计组的第一段：它的分隔符取决于左组是否还有可见分段，而不只是紧邻的那一段。 */
  groupStart?: boolean;
  content: ReactNode;
}

const VALUE_CLASS_NAME = "tabular-nums text-foreground";

function labeled(label: string, value: string): ReactNode {
  return (
    <>
      {label}
      <span className={VALUE_CLASS_NAME}>{value}</span>
    </>
  );
}

/** 左组是最近一轮（首 token、tok/s、out），右组是会话累计。没有事实的项不出现。 */
function toSegments(model: StatusBarModel, labels: StatusBarLabels): Segment[] {
  const segments: Segment[] = [];
  if (model.ttftMs !== null) {
    segments.push({
      hideBelow: 27,
      separator: "·",
      content: labeled(`${labels.firstToken} `, formatLatency(model.ttftMs)),
    });
  }
  if (model.tokensPerSecond !== null) {
    segments.push({
      hideBelow: null,
      separator: "·",
      content: (
        <>
          <span className={VALUE_CLASS_NAME}>
            {model.rateEstimated ? "≈" : ""}
            {formatRate(model.tokensPerSecond)}
          </span>
          {" tok/s"}
        </>
      ),
    });
  }
  if (model.turnOutputTokens !== null) {
    segments.push({
      hideBelow: 34,
      separator: "·",
      content: labeled(
        `${labels.output} `,
        `${model.outputEstimated ? "≈" : ""}${formatTokenCount(model.turnOutputTokens)}`,
      ),
    });
  }
  if (model.rounds > 0) {
    segments.push({
      hideBelow: null,
      separator: "│",
      groupStart: true,
      content: labels.round(model.rounds),
    });
  }
  if (model.inputTokens !== null) {
    segments.push({
      hideBelow: 15,
      separator: "·",
      content: labeled(`${labels.input} `, formatTokenCount(model.inputTokens)),
    });
  }
  if (model.cacheReadTokens !== null) {
    segments.push({
      hideBelow: 18,
      separator: "·",
      content: labeled(`${labels.cacheHit} `, formatTokenCount(model.cacheReadTokens)),
    });
  }
  if (model.cacheHitRate !== null) {
    segments.push({
      hideBelow: 24,
      separator: "·",
      content: labeled(`${labels.averageHitRate} `, formatHitRate(model.cacheHitRate)),
    });
  }
  if (model.outputTokens !== null) {
    segments.push({
      hideBelow: 30,
      separator: "·",
      content: labeled(`${labels.totalOutput} `, formatTokenCount(model.outputTokens)),
    });
  }
  return segments;
}

const overflowClassName = (hideBelow: number | null): string =>
  hideBelow ? OVERFLOW_CLASS_NAMES[hideBelow as keyof typeof OVERFLOW_CLASS_NAMES] : "";

/**
 * 分隔符放在它所引导的分段里面，所以本段隐藏时它一定隐藏；这里只需再补上"左边那段已隐藏"的条件。
 * 跨组的分隔符看左组里最容易显示的那一段——它可见就等于左组还有内容。
 */
function leftEdgeHideBelow(segments: Segment[], index: number): number {
  const ease = (item: Segment) => item.hideBelow ?? 0;
  const segment = segments[index]!;
  if (segment.groupStart) return Math.min(...segments.slice(0, index).map(ease));
  return ease(segments[index - 1]!);
}

/**
 * 纯展示组件，只依赖 react 与 metrics（custom/tests 用 SSR 直接渲染）。只用语义 token，
 * 随浅色、深色、Zai 变体和液态玻璃一起变化。外层是容器查询的容器，必须有确定宽度；
 * 分段在窄宽度下按优先级依次隐藏。
 */
export function StatusBarView({
  model,
  labels,
  embedded = false,
}: {
  model: StatusBarModel;
  labels: StatusBarLabels;
  embedded?: boolean;
}) {
  const shellRef = useRef<HTMLSpanElement | null>(null);
  const borderLayerRef = useRef<HTMLSpanElement | null>(null);
  const contentRef = useRef<HTMLSpanElement | null>(null);
  const innerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const outerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<CapsuleFxController | null>(null);

  const fxSpeed =
    !model.empty && model.running && model.tokensPerSecond !== null
      ? Math.max(0, model.tokensPerSecond)
      : 0;

  useEffect(() => {
    if (model.empty) return;
    const shell = shellRef.current;
    const borderLayer = borderLayerRef.current;
    const content = contentRef.current;
    const innerCanvas = innerCanvasRef.current;
    const outerCanvas = outerCanvasRef.current;
    if (!shell || !borderLayer || !content || !innerCanvas || !outerCanvas) return;

    const controller = createCapsuleFxController({
      shell,
      borderLayer,
      content,
      innerCanvas,
      outerCanvas,
    });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, [model.empty]);

  useEffect(() => {
    controllerRef.current?.setSpeed(fxSpeed);
  }, [fxSpeed]);

  if (model.empty) return null;
  const segments = toSegments(model, labels);
  return (
    <div
      className={
        embedded
          ? "@container flex w-full justify-end"
          : "@container flex w-full justify-center px-2 pb-2 pt-1"
      }
      data-testid="model-status-bar"
    >
      <span ref={shellRef} className="relative inline-flex max-w-full rounded-full p-[1px]">
        <canvas
          ref={outerCanvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute -inset-4 z-0 h-[calc(100%+2rem)] w-[calc(100%+2rem)]"
        />
        <span
          ref={borderLayerRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit] opacity-0"
        />
        <span className="relative z-[2] inline-flex h-7 max-w-full items-center gap-1.5 overflow-hidden rounded-[inherit] border-[0.5px] border-border bg-card px-3 text-ui-caption text-foreground-subtle backdrop-blur-md">
          <canvas
            ref={innerCanvasRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-0 h-full w-full rounded-[inherit]"
          />
          <span
            aria-hidden="true"
            className={`relative z-[2] size-1.5 shrink-0 rounded-full ${
              model.running ? "bg-success motion-safe:animate-pulse" : "bg-foreground-subtlest"
            }`}
          />
          <span
            ref={contentRef}
            className="relative z-[2] inline-flex min-w-0 items-center gap-1.5"
          >
            {segments.map((segment, index) => {
              const separatorHideBelow = index > 0 ? leftEdgeHideBelow(segments, index) : null;
              return (
                <span
                  key={index}
                  className={[
                    "inline-flex items-center gap-1 whitespace-nowrap",
                    overflowClassName(segment.hideBelow),
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {index > 0 ? (
                    <span
                      aria-hidden="true"
                      className={["text-foreground-subtlest", overflowClassName(separatorHideBelow)]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      {segment.separator}
                    </span>
                  ) : null}
                  {segment.content}
                </span>
              );
            })}
          </span>
        </span>
      </span>
    </div>
  );
}
