import type { AdvisorState } from "@zcode/shared/zcode-protocol-v4";

/**
 * 顾问胶囊：常驻输入框上方胶囊行（官方 ComposerStatusRow / StatusCapsule），点击弹层看详情。
 *
 * 顾问事件是**出回合追加**的（无 turnId），所以它不属于任何一轮：胶囊是会话级的。
 * 规格见 docs/custom/advisor.md（§4 状态所有者、§5.3 顾问事件与状态行）。
 */
export interface AdvisorStatusCapsuleProps {
  /** v4 快照里的顾问状态键；缺席（顾问默认关闭）或没有咨询记录时组件不渲染。 */
  advisor?: AdvisorState | undefined;
  /** 当前界面语言；缺省回退英文（自定义文案放模块内，不写官方语言文件）。 */
  locale?: string | undefined;
}
