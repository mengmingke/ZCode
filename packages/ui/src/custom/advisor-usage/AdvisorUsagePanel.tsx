import { Activity, CalendarDays, Coins, Database, Flame, RefreshCcw, Sparkles } from "lucide-react";
import { lazy, useState } from "react";
import { APP_USAGE_RANGES, type AppUsageRange, type AppUsageSnapshot } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { UsageChartLoadBoundary } from "@/settings/usage-stats/UsageChartLoadBoundary.js";
import { UsageHeatmap } from "@/settings/usage-stats/UsageHeatmap.js";
import { UsageStatsErrorNotice } from "@/settings/usage-stats/UsageStatsErrorNotice.js";
import {
  USAGE_STATS_TABS_LIST_CLASS,
  USAGE_STATS_TABS_TRIGGER_CLASS,
  UsageEmptyState,
  UsageMetricCard,
  formatCompactNumber,
  formatCompactTokenUsage,
  formatPercent,
  formatSummaryCompactTokenUsage,
  resolveModelLabel,
} from "@/settings/usage-stats/usageStatsUiParts.js";
import { advisorUsageMessages, type AdvisorUsageMessages } from "./messages.js";
import { useAdvisorUsageStats } from "./useAdvisorUsageStats.js";

// 与官方 App Usage 一致：Recharts 在模块初始化阶段会触发 decimal.js-light 的 LN10 校验，
// 按需加载并由局部边界隔离，避免影响设置页其它内容。
const AppUsageDailyModelTrendChart = lazy(() =>
  import("@/settings/usage-stats/AppUsageDailyModelTrendChart.js").then((module) => ({
    default: module.AppUsageDailyModelTrendChart,
  })),
);
const AppUsageModelUsagePieChart = lazy(() =>
  import("@/settings/usage-stats/AppUsageModelUsagePieChart.js").then((module) => ({
    default: module.AppUsageModelUsagePieChart,
  })),
);

type UsageIntl = ReturnType<typeof useZCodeIntl>["intl"];

function AdvisorUsageRangeTabs({
  range,
  onRangeChange,
}: {
  range: AppUsageRange;
  onRangeChange: (range: AppUsageRange) => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <Tabs
      value={range}
      onValueChange={(value) => onRangeChange(value as AppUsageRange)}
      className="shrink-0"
    >
      <TabsList className={USAGE_STATS_TABS_LIST_CLASS}>
        {APP_USAGE_RANGES.filter((option) => option !== "all").map((option) => (
          <TabsTrigger key={option} value={option} className={USAGE_STATS_TABS_TRIGGER_CLASS}>
            {intl.formatMessage({ id: `settings.usage.range.${option}` })}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

/** 终身（all）口径的顾问指标卡：只展示对顾问有意义的维度，不展示会话 / 轮次 / 工具。 */
function AdvisorUsageSummary({
  snapshot,
  intl,
  locale,
  messages,
}: {
  snapshot: AppUsageSnapshot | null;
  intl: UsageIntl;
  locale: string;
  messages: AdvisorUsageMessages;
}) {
  const requestCount = snapshot
    ? snapshot.models.reduce((total, model) => total + model.requestCount, 0)
    : 0;
  const favorite = snapshot?.summary.favoriteModel ?? null;
  const items = [
    {
      icon: Coins,
      label: messages.totalTokens,
      value: snapshot ? formatSummaryCompactTokenUsage(locale, snapshot.summary.totalTokens) : "--",
    },
    {
      icon: Activity,
      label: messages.requests,
      value: snapshot ? formatCompactNumber(locale, requestCount) : "--",
    },
    {
      icon: Database,
      label: messages.cacheHitRate,
      value: snapshot ? formatPercent(locale, snapshot.summary.cacheHitRate) : "--",
    },
    {
      icon: Flame,
      label: messages.peakDayTokens,
      value: snapshot
        ? formatSummaryCompactTokenUsage(locale, snapshot.summary.peakDayTokens)
        : "--",
    },
    {
      icon: CalendarDays,
      label: messages.activeDays,
      value: snapshot ? formatCompactNumber(locale, snapshot.summary.activeDays) : "--",
    },
    {
      icon: Sparkles,
      label: messages.favoriteModel,
      value: favorite ? resolveModelLabel(intl, favorite.modelId) : "--",
      helper: favorite ? formatPercent(locale, favorite.share) : undefined,
    },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((item) => (
        <UsageMetricCard
          key={item.label}
          icon={item.icon}
          label={item.label}
          value={item.value}
          helper={item.helper}
          valueSize="lg"
        />
      ))}
    </div>
  );
}

/** 按模型的 token 与请求明细：顾问用量面板里「模型和用量信息」的表格部分。 */
function AdvisorModelTable({
  snapshot,
  intl,
  locale,
  messages,
}: {
  snapshot: AppUsageSnapshot;
  intl: UsageIntl;
  locale: string;
  messages: AdvisorUsageMessages;
}) {
  if (snapshot.models.length === 0) return null;
  const columns = [
    { key: "model", label: messages.model, align: "text-left" },
    { key: "tokens", label: messages.tokens, align: "text-right" },
    { key: "input", label: messages.input, align: "text-right" },
    { key: "output", label: messages.output, align: "text-right" },
    { key: "requests", label: messages.requestCount, align: "text-right" },
    { key: "share", label: messages.share, align: "text-right" },
  ] as const;
  return (
    <div className="space-y-2">
      <div className="text-ui-base font-medium text-foreground">{messages.modelsTitle}</div>
      <div className="overflow-x-auto rounded-xl bg-surface">
        <div className="min-w-[420px]">
          <div className="grid grid-cols-[minmax(0,1fr)_repeat(5,auto)] gap-3 px-4 py-2 text-ui-sm text-foreground-subtle">
            {columns.map((column) => (
              <span key={column.key} className={column.align}>
                {column.label}
              </span>
            ))}
          </div>
          {snapshot.models.map((model) => (
            <div
              key={model.modelId ?? "unknown"}
              className="grid grid-cols-[minmax(0,1fr)_repeat(5,auto)] items-center gap-3 border-t border-border px-4 py-2 text-ui-base"
            >
              <span className="truncate text-foreground">
                {resolveModelLabel(intl, model.modelId)}
              </span>
              <span className="text-right font-mono tabular-nums text-foreground">
                {formatCompactTokenUsage(locale, model.totalTokens)}
              </span>
              <span className="text-right font-mono tabular-nums text-foreground-subtle">
                {formatCompactTokenUsage(locale, model.inputTokens)}
              </span>
              <span className="text-right font-mono tabular-nums text-foreground-subtle">
                {formatCompactTokenUsage(locale, model.outputTokens)}
              </span>
              <span className="text-right font-mono tabular-nums text-foreground-subtle">
                {formatCompactNumber(locale, model.requestCount)}
              </span>
              <span className="text-right font-mono tabular-nums text-foreground-subtle">
                {formatPercent(locale, model.share)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * 顾问用量面板：复用官方 App Usage 的区间切换、热力图、按日模型趋势与模型占比饼图，
 * 数据源换成顾问单列口径（`scope: "advisor"`）。规格见 docs/custom/custom-settings.md。
 */
export function AdvisorUsagePanel() {
  const { intl, locale } = useZCodeIntl();
  const messages = advisorUsageMessages(locale);
  const [range, setRange] = useState<AppUsageRange>("7d");
  const { snapshot: lifetimeSnapshot, refresh: refreshLifetime } = useAdvisorUsageStats("all");
  const { snapshot, loading, error, refresh } = useAdvisorUsageStats(range);
  const hasUsage = Boolean(snapshot && snapshot.summary.totalTokens > 0);

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h3 className="text-ui-lg font-semibold">{messages.title}</h3>
        <p className="text-ui-base text-foreground-subtle">{messages.hint}</p>
      </div>
      <AdvisorUsageSummary
        snapshot={lifetimeSnapshot}
        intl={intl}
        locale={locale}
        messages={messages}
      />
      {lifetimeSnapshot?.heatmap.weeks.length ? (
        <UsageHeatmap locale={locale} intl={intl} weeks={lifetimeSnapshot.heatmap.weeks} />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-ui-base font-medium text-foreground">{messages.rangeTitle}</div>
        <AdvisorUsageRangeTabs range={range} onRangeChange={setRange} />
      </div>
      {error ? <UsageStatsErrorNotice error={error} /> : null}
      {loading && !snapshot ? (
        <UsageEmptyState title={messages.loadingTitle} description={messages.loadingDescription} />
      ) : !snapshot || !hasUsage ? (
        <UsageEmptyState title={messages.emptyTitle} description={messages.emptyDescription} />
      ) : (
        <>
          <UsageChartLoadBoundary
            scope="settings.custom.advisor-usage.daily-model-chart"
            resetKeys={[snapshot.range, snapshot.generatedAt]}
            loadingDescription={messages.loadingDescription}
          >
            <AppUsageDailyModelTrendChart snapshot={snapshot} />
          </UsageChartLoadBoundary>
          <UsageChartLoadBoundary
            scope="settings.custom.advisor-usage.model-pie-chart"
            resetKeys={[snapshot.range, snapshot.generatedAt, "model-pie"]}
            loadingDescription={messages.loadingDescription}
          >
            <AppUsageModelUsagePieChart snapshot={snapshot} />
          </UsageChartLoadBoundary>
          <AdvisorModelTable snapshot={snapshot} intl={intl} locale={locale} messages={messages} />
        </>
      )}
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 rounded-md bg-background"
          onClick={() => {
            void Promise.all([refresh(), refreshLifetime()]);
          }}
        >
          <RefreshCcw className="size-3.5" />
          {messages.refresh}
        </Button>
      </div>
    </div>
  );
}
