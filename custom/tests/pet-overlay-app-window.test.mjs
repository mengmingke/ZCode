// 运行：node --import tsx --test custom/tests/pet-overlay-app-window.test.mjs
// 回归背景：「显示位置 = 应用内」开启后桌宠完全不可见。根因是候选窗口直接取第一个，
// 而 `BrowserWindow.getAllWindows()` 实测最新创建的窗口在前（建窗后再解析会拿到 overlay 自己）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { pickAppWindow } from "../../packages/desktop/src/custom/pet-overlay/app-window.ts";

const candidate = (id, overrides = {}) => ({
  id,
  destroyed: false,
  visible: true,
  minimized: false,
  modal: false,
  ...overrides,
});
const state = (window) => ({
  id: window.id,
  destroyed: window.destroyed,
  visible: window.visible,
  minimized: window.minimized,
  modal: window.modal,
});

test("排除 overlay 自己的窗口：候选最新创建的在前也能拿到应用窗口", () => {
  const app = candidate(1);
  const overlay = candidate(2);
  // getAllWindows() 的实际顺序：最新创建的 overlay 在前。
  assert.equal(pickAppWindow([overlay, app], state, overlay.id), app);
  // 不排除自身就会选到 overlay 自己——这正是修复前的行为（父窗口正确但窗口永不 show）。
  assert.equal(pickAppWindow([overlay, app], state), overlay);
});

test("优先可见、未最小化、非模态的窗口", () => {
  const modal = candidate(1, { modal: true });
  const minimized = candidate(2, { minimized: true });
  const hidden = candidate(3, { visible: false });
  const usable = candidate(4);
  assert.equal(pickAppWindow([modal, minimized, hidden, usable], state, 99), usable);
  // 模态对话框不该成为桌宠的活动范围：只有它可见时也退到第一个存活候选。
  assert.equal(pickAppWindow([modal], state, 99), modal);
});

test("没有可用窗口时退到第一个存活候选；销毁窗口与自身窗口被跳过", () => {
  const destroyed = candidate(1, { destroyed: true });
  const minimized = candidate(2, { minimized: true });
  assert.equal(pickAppWindow([destroyed, minimized], state, 3), minimized);
  assert.equal(pickAppWindow([destroyed], state, 1), undefined);
  assert.equal(pickAppWindow([], state), undefined);
});
