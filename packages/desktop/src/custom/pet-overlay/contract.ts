/** 内置桌宠 overlay 的公开契约：主进程唯一所有者，封装 host 子进程与透明窗口。 */

export interface PetOverlayLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface PetOverlayController {
  /** 部署内置 fox 素材（幂等）→ 拉起 host 子进程 → 建透明 overlay 窗。app ready 后调用。 */
  start(): Promise<void>;
  /** 关停 host 子进程并销毁窗口（app 退出时调用）。 */
  stop(): Promise<void>;
  /** 当前是否已就绪（host 可达且窗口已建）。 */
  isRunning(): boolean;
}

export const PetOverlayChannels = {
  /** 渲染层查询 overlay 运行状态（设置页用）。 */
  Status: "zcode:custom:pet-overlay:status",
} as const;
