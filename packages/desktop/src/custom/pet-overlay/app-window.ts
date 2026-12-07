/**
 * 「显示位置 = 应用内」时挑 ZCode 应用窗口的纯判定。
 *
 * 单独成文件是为了能在 node 回归检查里直接加载（`index.ts` 顶层 import electron）。
 *
 * 背景（2026-12-06 实测）：`BrowserWindow.getAllWindows()` 并不是创建顺序——本机 Electron 44
 * 返回最新创建的窗口在前。应用内模式如果直接取候选列表的第一个，会把 overlay 自己刚建的窗口
 * 当成「应用窗口」：父窗口关系正确，但 `appWindow` 指向自己 → `isVisible()` 恒为 false →
 * 窗口永远不 show，宠物完全不可见；指针轮询里「解析到的窗口 id === 已挂载窗口 id」又不会触发
 * 重建，于是死锁在不可见状态。所以这里必须显式排除 overlay 自己的窗口。
 */

/** 候选窗口的最小判定面（只读快照，避免在判定里直接碰已销毁的窗口对象）。 */
export interface AppWindowState {
  id: number;
  destroyed: boolean;
  visible: boolean;
  minimized: boolean;
  modal: boolean;
}

/**
 * 从候选里挑「应用内」模式要依附的窗口。
 *
 * - 排除已销毁窗口与 overlay 自己的窗口（`ownId`）。
 * - 优先可见、未最小化、非模态的窗口（模态对话框不该成为桌宠的活动范围）。
 * - 没有满足条件的就退到第一个存活候选（主窗口最小化 / 隐藏时仍要保持挂载关系，等它恢复）。
 */
export function pickAppWindow<T>(
  candidates: readonly T[],
  state: (candidate: T) => AppWindowState,
  ownId?: number,
): T | undefined {
  let fallback: T | undefined;
  for (const candidate of candidates) {
    const snapshot = state(candidate);
    if (snapshot.destroyed || snapshot.id === ownId) continue;
    if (snapshot.visible && !snapshot.minimized && !snapshot.modal) return candidate;
    fallback ??= candidate;
  }
  return fallback;
}
