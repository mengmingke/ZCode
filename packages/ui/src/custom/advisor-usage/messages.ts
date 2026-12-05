const en = {
  title: "Advisor usage",
  hint: "Only advisor consultations are counted. Official usage statistics still include advisor usage.",
  rangeTitle: "Advisor usage by range",
  loadingTitle: "Loading…",
  loadingDescription: "Reading advisor usage from the local usage database.",
  emptyTitle: "No advisor usage yet",
  emptyDescription: "Advisor consultations have not recorded any token usage in this range.",
  totalTokens: "Total tokens",
  requests: "Advisor requests",
  cacheHitRate: "Cache hit rate",
  peakDayTokens: "Peak day tokens",
  activeDays: "Active days",
  favoriteModel: "Top model",
  modelsTitle: "Usage by model",
  model: "Model",
  tokens: "Tokens",
  input: "Input",
  output: "Output",
  requestCount: "Requests",
  share: "Share",
  refresh: "Refresh",
};

const zh: typeof en = {
  title: "顾问用量",
  hint: "只统计顾问咨询的消耗；官方「用量统计」仍包含顾问用量。",
  rangeTitle: "按区间查看顾问用量",
  loadingTitle: "正在读取…",
  loadingDescription: "正在从本地用量库读取顾问用量。",
  emptyTitle: "暂无顾问用量",
  emptyDescription: "该区间内顾问咨询没有记录任何 token 消耗。",
  totalTokens: "总 token",
  requests: "顾问请求数",
  cacheHitRate: "缓存命中率",
  peakDayTokens: "峰值日 token",
  activeDays: "活跃天数",
  favoriteModel: "常用模型",
  modelsTitle: "按模型统计",
  model: "模型",
  tokens: "token",
  input: "输入",
  output: "输出",
  requestCount: "请求数",
  share: "占比",
  refresh: "刷新",
};

export function advisorUsageMessages(locale: string) {
  return locale === "zh-CN" ? zh : en;
}

export type AdvisorUsageMessages = ReturnType<typeof advisorUsageMessages>;
