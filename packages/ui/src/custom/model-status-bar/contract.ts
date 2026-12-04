import type { ConversationProjectionStore } from "@/v4/conversationProjectionStore.js";

/** 模型状态栏：挂在会话输入框下方，只读订阅会话投影与模型请求指标。 */
export interface ModelStatusBarProps {
  /** 当前显示的会话；草稿或尚未提升时为空，组件不渲染。 */
  sessionId: string | null | undefined;
  /** 该会话的投影 store；租约未就绪时为空，组件不渲染。 */
  store: ConversationProjectionStore | null | undefined;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  /** 与左侧底栏组件同行嵌入时为 true：右对齐且不再额外增加外层留白。 */
  embedded?: boolean;
}
