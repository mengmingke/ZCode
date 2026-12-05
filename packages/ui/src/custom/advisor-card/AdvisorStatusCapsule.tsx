import { useMemo, type ReactNode } from "react";
import {
  CheckCircleIcon,
  CircleSlashIcon,
  LightbulbIcon,
  LoaderCircleIcon,
  SkipForwardIcon,
  XCircleIcon,
  type LucideIcon,
} from "lucide-react";
import { StatusCapsule } from "@/v4/ConversationStatusPanel.js";
import { cn } from "@/components/lib/utils.js";
import type { AdvisorConsultState } from "@zcode/shared/zcode-protocol-v4";
import {
  buildAdvisorCardModel,
  formatAdvisorDurationMs,
  type AdvisorCardModel,
} from "./advisorCardJoin.js";
import { getAdvisorCardMessages, type AdvisorCardMessages } from "./messages.js";
import type { AdvisorStatusCapsuleProps } from "./contract.js";

/** 胶囊图标的语义色：六态各不同，窄屏折叠文案后仍靠图标辨态。 */
const STATE_ICON: Record<AdvisorConsultState, { className: string; Icon: LucideIcon }> = {
  consulting: { className: "text-warning", Icon: LoaderCircleIcon },
  approved: { className: "text-success", Icon: CheckCircleIcon },
  rejected: { className: "text-destructive", Icon: XCircleIcon },
  advised: { className: "text-foreground", Icon: LightbulbIcon },
  skipped: { className: "text-foreground-subtle", Icon: SkipForwardIcon },
  unavailable: { className: "text-foreground-subtlest", Icon: CircleSlashIcon },
};

/** 弹层里最新态的药丸标签色：与胶囊图标同一套语义。 */
const STATE_PILL: Record<AdvisorConsultState, string> = {
  consulting: "bg-warning-surface text-warning-surface-foreground",
  approved: "bg-success-surface text-success-surface-foreground",
  rejected: "bg-destructive-surface text-destructive-surface-foreground",
  advised: "bg-accent text-foreground",
  skipped: "bg-tag text-foreground-subtle",
  unavailable: "bg-surface-hover text-foreground-subtlest",
};

/**
 * 顾问胶囊：常驻输入框上方胶囊行（与待办/文件变更/活动胶囊同一行），点击弹层看详情。
 * 会话级（顾问事件无 turnId，不归任何一轮）；状态全部来自 `advisor` 状态键，
 * 缺席时渲染 null（顾问默认关闭 → 界面无痕）。
 *
 * 不用内联可展开行：旧形态展开后占据会话内容区上半边，遮挡主会话（2026-12-05 用户实机反馈）。
 */
export function AdvisorStatusCapsule({ advisor, locale }: AdvisorStatusCapsuleProps) {
  const messages = useMemo(() => getAdvisorCardMessages(locale), [locale]);
  const model = useMemo(() => buildAdvisorCardModel(advisor), [advisor]);
  if (model === null) return null;
  const { latest } = model;
  const { Icon, className } = STATE_ICON[latest.state];
  const count = model.history.length + 1;
  return (
    <StatusCapsule
      id="advisor"
      icon={<Icon aria-hidden="true" className={cn("size-4", className)} />}
      label={messages.title}
      secondary={`${messages.stateLabels[latest.state]}${count > 1 ? ` · ${count}` : ""}`}
      tone={
        latest.state === "rejected"
          ? "destructive"
          : latest.state === "consulting"
            ? "warning"
            : undefined
      }
      dataAttributes={{
        "data-testid": "advisor-card",
        "data-advisor-state": latest.state,
      }}
    >
      <AdvisorConsultDetails model={model} messages={messages} />
    </StatusCapsule>
  );
}

/** 弹层内容：最新一次咨询的详情 + 更早的历史。纯展示，供胶囊与 SSR 检查共用。 */
export function AdvisorConsultDetails({
  model,
  messages,
}: {
  model: AdvisorCardModel;
  messages: AdvisorCardMessages;
}) {
  const latest = model.latest;
  const { Icon } = STATE_ICON[latest.state];
  const duration = formatAdvisorDurationMs(latest.durationMs);
  const usageParts = latest.usage
    ? [
        { label: messages.usageInput, value: latest.usage.input },
        { label: messages.usageCacheRead, value: latest.usage.cacheRead },
        { label: messages.usageCacheWrite, value: latest.usage.cacheWrite },
        { label: messages.usageOutput, value: latest.usage.output },
        { label: messages.usageReasoning, value: latest.usage.reasoning },
      ]
    : [];
  return (
    <div
      className="flex flex-col gap-2 text-ui-sm text-foreground-subtle"
      data-testid="advisor-card-details"
    >
      <p className="flex items-center gap-2" data-advisor-state={latest.state}>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-ui-xs leading-4",
            STATE_PILL[latest.state],
          )}
        >
          <Icon aria-hidden="true" className="size-3" />
          {messages.stateLabels[latest.state]}
        </span>
        <span className="truncate text-foreground-subtlest">
          {messages.triggerLabels[latest.trigger]} · {messages.tierLabels[latest.tier]}
        </span>
      </p>
      {latest.verdict ? (
        <p data-testid="advisor-card-verdict">
          <span className="text-foreground-subtlest">{messages.verdictLabel}</span>
          <span className="ml-1 text-foreground">{messages.verdictLabels[latest.verdict]}</span>
        </p>
      ) : null}
      {latest.adviceText ? (
        <AdvisorDetailBlock heading={messages.adviceHeading} testId="advisor-card-advice">
          {latest.adviceText}
        </AdvisorDetailBlock>
      ) : null}
      {latest.reasoningText ? (
        <AdvisorDetailBlock heading={messages.reasoningHeading} testId="advisor-card-reasoning">
          {latest.reasoningText}
        </AdvisorDetailBlock>
      ) : null}
      {latest.model ? (
        <AdvisorDetailBlock heading={messages.modelHeading} testId="advisor-card-model">
          <span className="font-mono text-ui-sm">
            {latest.model.providerId}/{latest.model.modelId}
          </span>
          {latest.model.reasoningLevel ? (
            <span className="ml-2 text-foreground-subtlest">{latest.model.reasoningLevel}</span>
          ) : null}
        </AdvisorDetailBlock>
      ) : null}
      {duration !== undefined ? (
        <AdvisorDetailBlock heading={messages.durationHeading} testId="advisor-card-duration">
          {duration}
        </AdvisorDetailBlock>
      ) : null}
      {usageParts.length > 0 ? (
        <AdvisorDetailBlock heading={messages.usageHeading} testId="advisor-card-usage">
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {usageParts.map((part) => (
              <span key={part.label} className="inline-flex items-baseline gap-1">
                <span className="text-foreground-subtlest">{part.label}</span>
                <span className="tabular-nums text-foreground">{part.value}</span>
              </span>
            ))}
          </span>
        </AdvisorDetailBlock>
      ) : null}
      {latest.skipReason ? (
        <AdvisorDetailBlock heading={messages.skipReasonHeading} testId="advisor-card-skip-reason">
          {latest.skipReason}
        </AdvisorDetailBlock>
      ) : null}
      {model.history.length > 0 ? (
        <section className="flex flex-col gap-1" data-testid="advisor-card-history">
          <h4 className="text-ui-xs text-foreground-subtlest">{messages.historyHeading}</h4>
          <ul className="flex flex-col gap-0.5">
            {model.history.map((entry) => (
              <li
                key={entry.consultId}
                className="flex items-center gap-2 text-ui-sm text-foreground-subtle"
                data-testid="advisor-card-history-item"
                data-advisor-state={entry.state}
              >
                <span>{messages.triggerLabels[entry.trigger]}</span>
                <span className="text-foreground-subtlest">{messages.tierLabels[entry.tier]}</span>
                <span>{messages.stateLabels[entry.state]}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {model.truncated ? (
        <p className="text-ui-xs text-foreground-subtlest" data-testid="advisor-card-truncated">
          {messages.truncatedHint}
        </p>
      ) : null}
    </div>
  );
}

function AdvisorDetailBlock({
  heading,
  testId,
  children,
}: {
  heading: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1" data-testid={testId}>
      <h4 className="text-ui-xs text-foreground-subtlest">{heading}</h4>
      <div className="whitespace-pre-wrap break-words text-ui-sm text-foreground">{children}</div>
    </section>
  );
}
