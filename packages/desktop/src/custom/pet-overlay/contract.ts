import type { BrowserWindow } from "electron";
import type { DesktopPetScope } from "@zcode/shared";

/** 内置桌宠 overlay 的公开契约：主进程唯一所有者，封装 host 子进程与透明窗口。 */

export interface PetOverlayLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface PetOverlayOptions {
  /**
   * 给出 ZCode 应用窗口候选（「显示位置 = 应用内」用）。本模块自己排除 overlay 窗后再挑一个：
   * 候选列表的顺序不保证（`getAllWindows()` 实测最新创建的在前），直接取第一个会把 overlay
   * 自己当成应用窗口。缺省 = 没有可用应用窗口，该模式下不建窗，等窗口出现后由轮询重建。
   */
  resolveAppWindows?: () => BrowserWindow[];
}

export interface PetOverlayController {
  /** 部署内置 fox 素材（幂等）→ 拉起 host 子进程 → 建透明 overlay 窗。app ready 后调用。 */
  start(): Promise<void>;
  /** 关停 host 子进程并销毁窗口（app 退出时调用）。 */
  stop(): Promise<void>;
  /** 当前是否已就绪（host 可达且窗口已建）。 */
  isRunning(): boolean;
  /** 当前显示范围：`appOnly` = true 时桌宠只在 ZCode 窗口内显示（设置页「显示位置 = 应用内」）。 */
  readScope(): DesktopPetScope;
  /** 切换显示范围：持久化到 pet-home 并立即重建 overlay 窗。 */
  updateScope(input: DesktopPetScope): DesktopPetScope;
}

export const PetOverlayChannels = {
  /** 渲染层查询 overlay 运行状态（设置页用）。 */
  Status: "zcode:custom:pet-overlay:status",
} as const;
