import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { decodeFrames, seamQuality } from "../pet/glm-fox/loop-window.mjs";
import { IMPLEMENTED_ACTIONS } from "../pet/glm-fox/install-glm-fox.mjs";

// 随包发布的循环类素材（待机 / 思考 / 忙碌 / 等待 / 奔跑 / 碎碎念）必须首尾闭合，否则原生 loop 或同片重播时接缝会闪。
// 回归：待机呼吸曾整片入包，尾首差是片内相邻帧的 2.7 倍、亮度整体跳 1.4 级。
const webmDir = join(import.meta.dirname, "..", "pet", "glm-fox", "webm");
const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("随包循环素材接缝达标：ratio < 2 且无亮度台阶（需 ffmpeg，缺则跳过）", (t) => {
  if (!hasFfmpeg) return t.skip("PATH 上没有 ffmpeg");
  const looping = IMPLEMENTED_ACTIONS.filter((action) => action.loop);
  assert.deepEqual(
    looping.map((action) => action.name),
    ["待机呼吸", "思考", "忙碌", "等待", "奔跑", "碎碎念"],
  );
  for (const { name, loop } of looping) {
    const frames = decodeFrames(join(webmDir, `${name}.webm`));
    assert.equal(frames.count, loop[1], `「${name}」帧数应为闭环窗口长度`);
    const q = seamQuality(frames);
    assert.ok(q.ratio < 2 && Math.abs(q.signed) < 0.5, `「${name}」接缝不达标 ratio=${q.ratio.toFixed(2)} signed=${q.signed.toFixed(2)}`);
  }
});
