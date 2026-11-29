import type { ModelStatusBarProps } from "./contract.js";

/**
 * 调用方必须提供的一组属性。在 SessionPane 的 `{composerNode}` 之后：
 * `<ModelStatusBar sessionId={effectiveSessionId} store={lease?.store} workspacePath={workspacePath} />`。
 * `sessionId` 或 `store` 为空时组件不渲染。
 */
export const exampleModelStatusBarProps: ModelStatusBarProps = {
  sessionId: "session-id",
  store: null,
  workspacePath: "/path/to/workspace",
};
