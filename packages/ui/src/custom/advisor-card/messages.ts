import type { Locale } from "@zcode/shared";
import type {
  AdvisorConsultState,
  AdvisorConsultTier,
  AdvisorConsultTrigger,
  AdvisorConsultVerdict,
} from "@zcode/shared/zcode-protocol-v4";

export interface AdvisorCardMessages {
  title: string;
  stateLabels: Record<AdvisorConsultState, string>;
  triggerLabels: Record<AdvisorConsultTrigger, string>;
  tierLabels: Record<AdvisorConsultTier, string>;
  verdictLabels: Record<AdvisorConsultVerdict, string>;
  verdictLabel: string;
  adviceHeading: string;
  reasoningHeading: string;
  modelHeading: string;
  durationHeading: string;
  usageHeading: string;
  usageInput: string;
  usageCacheRead: string;
  usageCacheWrite: string;
  usageOutput: string;
  usageReasoning: string;
  skipReasonHeading: string;
  latestHeading: string;
  historyHeading: string;
  truncatedHint: string;
}

// 自定义文案放模块内，按当前语言取值，缺省回退英文（CUSTOM.md 第 5 节）。
const MESSAGES: Partial<Record<Locale, AdvisorCardMessages>> = {
  "zh-CN": {
    title: "顾问",
    stateLabels: {
      consulting: "咨询中",
      approved: "通过",
      rejected: "驳回",
      advised: "有建议",
      skipped: "已跳过",
      unavailable: "不可用",
    },
    triggerLabels: {
      step: "步级",
      periodic: "周期",
      tool: "工具级",
      stop: "回复前",
      failure: "连败",
      active: "主动请教",
      plan: "方案批准",
      subagent: "子代理",
      todo: "完成声明",
      stuck: "无进展",
    },
    tierLabels: { fast: "快判", deep: "深审" },
    verdictLabels: { approve: "通过", reject: "驳回", advise: "建议" },
    verdictLabel: "判定",
    adviceHeading: "建议",
    reasoningHeading: "顾问思考",
    modelHeading: "模型",
    durationHeading: "耗时",
    usageHeading: "用量",
    usageInput: "输入",
    usageCacheRead: "缓存读",
    usageCacheWrite: "缓存写",
    usageOutput: "输出",
    usageReasoning: "思考",
    skipReasonHeading: "原因",
    latestHeading: "最新咨询",
    historyHeading: "最近咨询",
    truncatedHint: "更早的咨询记录已丢弃",
  },
  "en-US": {
    title: "Advisor",
    stateLabels: {
      consulting: "Consulting",
      approved: "Approved",
      rejected: "Rejected",
      advised: "Advised",
      skipped: "Skipped",
      unavailable: "Unavailable",
    },
    triggerLabels: {
      step: "Step",
      periodic: "Periodic",
      tool: "Tool",
      stop: "Pre-reply",
      failure: "Failures",
      active: "On-demand",
      plan: "Plan exit",
      subagent: "Subagent",
      todo: "Completion",
      stuck: "Stuck",
    },
    tierLabels: { fast: "Fast", deep: "Deep" },
    verdictLabels: { approve: "Approve", reject: "Reject", advise: "Advise" },
    verdictLabel: "Verdict",
    adviceHeading: "Advice",
    reasoningHeading: "Advisor reasoning",
    modelHeading: "Model",
    durationHeading: "Duration",
    usageHeading: "Usage",
    usageInput: "input",
    usageCacheRead: "cache read",
    usageCacheWrite: "cache write",
    usageOutput: "output",
    usageReasoning: "reasoning",
    skipReasonHeading: "Reason",
    latestHeading: "Latest consult",
    historyHeading: "Recent consults",
    truncatedHint: "Earlier consults were dropped",
  },
};

export function getAdvisorCardMessages(locale: Locale | string | undefined): AdvisorCardMessages {
  return MESSAGES[locale as Locale] ?? MESSAGES["en-US"]!;
}
