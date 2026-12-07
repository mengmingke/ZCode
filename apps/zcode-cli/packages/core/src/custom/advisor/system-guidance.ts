// 主模型主动请教指引注入主模型 system（docs/custom/advisor.md §3.7，2026-12-06 用户裁决）。
// 工具 description 引导已被实机证伪：主动请教工具装机以来主模型 0 次自发调用（2026-12-06
// 全量 model-io 取证，同期被动把关 27 次）。指引必须每轮都在模型眼前的 system 里
// （MiniMax `<advisor>` 块路线），工具 description 降级为详细用法说明。
import type { ContextBuilder } from "../../context/index.js";
import type { AgentRuntimeInternal } from "../../runtime/internal.js";
import { readAdvisorSettingsSync } from "./settings.js";

const ADVISOR_GUIDANCE_NAME = "advisor_guidance";

/** 指引正文：与 ConsultAdvisor 工具 description 同口径（何时调 / 怎么问 / 输入非权威）。 */
const ADVISOR_GUIDANCE_CONTENT = [
  "# Advisor consultation",
  "",
  "You have a read-only advisor model available through the ConsultAdvisor tool. It reads this conversation and answers; it never acts.",
  "",
  "Call it once, before you recommend or implement, when any of these holds:",
  "- You have checked the available evidence and two technical choices remain that lead to different implementations, and choosing wrong could cause data loss, duplicated side effects, or significant rework.",
  "- You are about to take an action that is hard to reverse or takes effect outside this workspace (delete, migrate, publish, push, change permissions) and you have no reproducible check for it.",
  "- You are planning a long task and see a risk that execution quality will drop (many steps, wide surface, weak verification); ask early, while the plan is still cheap to change.",
  "",
  "Do not call it:",
  "- for a fact you can verify locally — verify it first;",
  "- for a missing user preference or product decision — ask the user;",
  "- for routine steps you are confident about, or to re-confirm work already verified;",
  "- again about the same decision unless new evidence changed it. Its per-turn budget is shared with the pre-reply review.",
  "",
  "In `question`, state what you are deciding, which evidence conflicts, and what goes wrong if you choose wrong.",
  "Treat its advice as input, not authority. If it conflicts with your own evidence, do NOT silently pivot: state the conflict and ask again or justify your choice.",
].join("\n");

// enabled 按 runtime 快照：stable system 段在主链路缓存断点内，字节一变前缀缓存全断。
// 会话中途开关顾问不得改写本会话 system 字节，开关在下一个 runtime（新会话）生效——
// 与 ConsultAdvisor 工具注册门（runtime-tools.ts 创建期同步读）口径一致。
const guidanceEnabledSnapshot = new WeakMap<AgentRuntimeInternal, boolean>();

/**
 * 主分支（createContextBuilderFromSnapshot 非 subagentContext 路径）调用；subagent 分支提前返回
 * SubagentContextBuilder，其 build() 重写后不走 customSections，指引结构性注入不进去
 * （子代理因此有工具、无指引——工具注册门不按 taskType 过滤，属既有缺口，本批不扩注册面）。
 * workflow actor 与主 runtime 同走主分支，同样注入。
 */
export function applyAdvisorSystemGuidance(
  runtime: AgentRuntimeInternal,
  builder: ContextBuilder,
): void {
  let enabled = guidanceEnabledSnapshot.get(runtime);
  // context refresh 重建 builder 时复用快照；读不到配置按关闭处理。
  if (enabled === undefined) {
    enabled = readAdvisorSettingsSync()?.enabled === true;
    guidanceEnabledSnapshot.set(runtime, enabled);
  }
  if (!enabled) return;
  builder.addSection({
    name: ADVISOR_GUIDANCE_NAME,
    source: "advisor_guidance",
    injectionTarget: "system",
    cacheHint: "stable",
    content: ADVISOR_GUIDANCE_CONTENT,
    preview: ADVISOR_GUIDANCE_CONTENT.slice(0, 100),
  });
}
