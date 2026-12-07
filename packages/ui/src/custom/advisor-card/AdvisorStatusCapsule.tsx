import { useMemo, type ReactNode } from "react";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleSlashIcon,
  LightbulbIcon,
  LoaderCircleIcon,
  SkipForwardIcon,
  XCircleIcon,
  type LucideIcon,
} from "lucide-react";
import { StatusCapsule } from "@/v4/ConversationStatusPanel.js";
import { cn } from "@/components/lib/utils.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import type { AdvisorConsultState } from "@zcode/shared/zcode-protocol-v4";
import {
  buildAdvisorCardModel,
  formatAdvisorDurationMs,
  type AdvisorCardModel,
  type AdvisorConsultCardRow,
} from "./advisorCardJoin.js";
import { getAdvisorCardMessages, type AdvisorCardMessages } from "./messages.js";
import type { AdvisorStatusCapsuleProps } from "./contract.js";

const CONSULTING_MOTION = "animate-spin motion-reduce:animate-none";

/** 胶囊图标的语义色：六态各不同，窄屏折叠文案后仍靠图标辨态。 */
const STATE_ICON: Record<AdvisorConsultState, { className: string; Icon: LucideIcon }> = {
  consulting: { className: `text-warning ${CONSULTING_MOTION}`, Icon: LoaderCircleIcon },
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
  return (
    <div
      className="flex flex-col gap-2 text-ui-sm text-foreground-subtle"
      data-testid="advisor-card-details"
    >
      <section
        key={latest.consultId}
        className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
      >
        <h3 className="text-ui-sm font-semibold text-foreground">{messages.latestHeading}</h3>
        <p className="flex items-center gap-2" data-advisor-state={latest.state}>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-ui-xs leading-4",
              STATE_PILL[latest.state],
            )}
          >
            <span
              aria-hidden="true"
              className={latest.state === "consulting" ? CONSULTING_MOTION : undefined}
            >
              <Icon className="size-3" />
            </span>
            {messages.stateLabels[latest.state]}
          </span>
          <span className="truncate text-foreground-subtlest">
            {messages.triggerLabels[latest.trigger]} · {messages.tierLabels[latest.tier]}
          </span>
        </p>
        <ConsultDetailFields row={latest} messages={messages} scope="advisor-card" />
      </section>
      {model.history.length > 0 ? (
        <section className="flex flex-col gap-1.5 pt-1" data-testid="advisor-card-history">
          <h3 className="text-ui-sm font-semibold text-foreground">{messages.historyHeading}</h3>
          <ul className="flex flex-col gap-1.5">
            {model.history.map((entry) => (
              <li
                key={entry.consultId}
                className="rounded-lg border border-border bg-card"
                data-testid="advisor-card-history-item"
                data-advisor-state={entry.state}
              >
                {/* 历史条目可展开看完整详情（2026-12-05 用户裁决）：摘要行常驻，详情按需展开。 */}
                <Collapsible>
                  <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-ui-sm text-foreground-subtle hover:bg-surface-hover">
                    <span>{messages.triggerLabels[entry.trigger]}</span>
                    <span className="text-foreground-subtlest">
                      {messages.tierLabels[entry.tier]}
                    </span>
                    <span>{messages.stateLabels[entry.state]}</span>
                    <ChevronDownIcon
                      aria-hidden="true"
                      className="ml-auto size-3 shrink-0 text-foreground-subtlest transition-transform [[data-state=open]>&]:rotate-180"
                    />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="flex flex-col gap-2 border-t border-border px-3 py-2">
                      <ConsultDetailFields
                        row={entry}
                        messages={messages}
                        scope={`advisor-card-history-${entry.consultId}`}
                      />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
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

/**
 * 一条咨询的详情字段：判定/建议/思考/模型/耗时/用量/跳过原因。最新条目与展开的历史共用，
 * scope 作 testId 前缀避免最新与多条历史的 testId 撞车。纯展示，数据全部来自状态键条目。
 */
function ConsultDetailFields({
  row,
  messages,
  scope,
}: {
  row: AdvisorConsultCardRow;
  messages: AdvisorCardMessages;
  scope: string;
}) {
  const duration = formatAdvisorDurationMs(row.durationMs);
  const usageParts = row.usage
    ? [
        { label: messages.usageInput, value: row.usage.input },
        { label: messages.usageCacheRead, value: row.usage.cacheRead },
        { label: messages.usageCacheWrite, value: row.usage.cacheWrite },
        { label: messages.usageOutput, value: row.usage.output },
        { label: messages.usageReasoning, value: row.usage.reasoning },
      ]
    : [];
  return (
    <>
      {row.verdict ? (
        <p data-testid={`${scope}-verdict`}>
          <span className="text-foreground-subtlest">{messages.verdictLabel}</span>
          <span className="ml-1 text-foreground">{messages.verdictLabels[row.verdict]}</span>
        </p>
      ) : null}
      {row.adviceText ? (
        <AdvisorDetailBlock heading={messages.adviceHeading} testId={`${scope}-advice`}>
          {row.adviceText}
        </AdvisorDetailBlock>
      ) : null}
      {row.reasoningText ? (
        <Collapsible data-testid={`${scope}-reasoning`}>
          <CollapsibleTrigger className="flex items-center gap-1 rounded py-1 text-ui-sm text-foreground-subtle hover:text-foreground">
            <ChevronDownIcon
              aria-hidden="true"
              className="size-3 -rotate-90 [[data-state=open]>&]:rotate-0"
            />
            {messages.reasoningHeading}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="whitespace-pre-wrap break-words border-l border-border pl-2 text-foreground">
              {row.reasoningText}
            </p>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      {row.model ? (
        <AdvisorDetailBlock heading={messages.modelHeading} testId={`${scope}-model`}>
          <span className="font-mono text-ui-sm">
            {row.model.providerId}/{row.model.modelId}
          </span>
          {row.model.reasoningLevel ? (
            <span className="ml-2 text-foreground-subtlest">{row.model.reasoningLevel}</span>
          ) : null}
        </AdvisorDetailBlock>
      ) : null}
      {duration !== undefined ? (
        <AdvisorDetailBlock heading={messages.durationHeading} testId={`${scope}-duration`}>
          {duration}
        </AdvisorDetailBlock>
      ) : null}
      {usageParts.length > 0 ? (
        <AdvisorDetailBlock heading={messages.usageHeading} testId={`${scope}-usage`}>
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
      {row.skipReason ? (
        <AdvisorDetailBlock heading={messages.skipReasonHeading} testId={`${scope}-skip-reason`}>
          {row.skipReason}
        </AdvisorDetailBlock>
      ) : null}
    </>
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
