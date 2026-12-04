#!/usr/bin/env node
/**
 * 循环素材闭环窗口的扫描与校验（ffmpeg 解码为 RGBA，无其它依赖）。
 *
 *   node scripts/loop-window.mjs scan <webm> [最短帧数=24]   列出接缝最干净的循环窗口（起点 + 长度二维扫描）
 *   node scripts/loop-window.mjs check <webm>                 整片当循环时的接缝指标（部署后自检 / 回归测试用）
 *
 * 指标：seam = 尾帧→首帧的平均 RGB 差；signed = 带符号均值（整体亮度跳变，绝对值小说明没有亮度台阶）；
 * ratio = seam / 边界步进差（片内相邻帧自身的差，ratio≈1 表示接缝与普通一帧无异）。
 * 验收线：ratio < 2 且 |signed| < 0.5。
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function decodeFrames(file) {
  const info = JSON.parse(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate", "-of", "json", file],
      { encoding: "utf8" },
    ),
  );
  const { width, height, r_frame_rate } = info.streams[0];
  // 片源帧率不统一（sed2-5-flash 24fps、meggy2 25fps），秒数按真实帧率算；读不到时按 24
  const fps = r_frame_rate.split("/").reduce((num, den) => num / den) || 24;
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], {
    maxBuffer: 1 << 29,
  });
  const size = width * height * 4;
  return { width, height, fps, count: raw.length / size, get: (i) => raw.subarray(i * size, (i + 1) * size) };
}

/** 两帧差异：只统计至少一帧不透明的像素。 */
export function frameDiff(frames, a, b) {
  const fa = frames.get(a);
  const fb = frames.get(b);
  let sum = 0;
  let signed = 0;
  let count = 0;
  for (let p = 0; p < fa.length; p += 4) {
    if (Math.max(fa[p + 3], fb[p + 3]) <= 8) continue;
    const d = (fa[p] - fb[p] + fa[p + 1] - fb[p + 1] + fa[p + 2] - fb[p + 2]) / 3;
    sum += Math.abs(d);
    signed += d;
    count++;
  }
  return { d: sum / count, s: signed / count };
}

/** 把 [start, end] 当循环时的接缝质量。 */
export function seamQuality(frames, start = 0, end = frames.count - 1) {
  const seam = frameDiff(frames, end, start);
  const step = Math.max(frameDiff(frames, start, start + 1).d, frameDiff(frames, end - 1, end).d);
  return { start, end, frames: end - start + 1, seam: seam.d, signed: seam.s, step, ratio: seam.d / step };
}

// 4x4 块灰度（alpha>128 的像素均值；全透明块记 -1）：扫描 O(n²) 对帧，全分辨率太慢。
function grayBlocks(frames, block = 4) {
  const gw = Math.floor(frames.width / block);
  const gh = Math.floor(frames.height / block);
  return Array.from({ length: frames.count }, (_, i) => {
    const f = frames.get(i);
    const g = new Float32Array(gw * gh).fill(-1);
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++) {
        let s = 0;
        let c = 0;
        for (let dy = 0; dy < block; dy++)
          for (let dx = 0; dx < block; dx++) {
            const p = ((y * block + dy) * frames.width + x * block + dx) * 4;
            if (f[p + 3] > 128) {
              s += (f[p] + f[p + 1] + f[p + 2]) / 3;
              c++;
            }
          }
        if (c) g[y * gw + x] = s / c;
      }
    return g;
  });
}

/** 起点 + 长度二维扫描，返回按 ratio 升序的最优窗口（粗扫后对候选做精确复评）。 */
export function scanWindows(frames, minLen = 24) {
  const g = grayBlocks(frames);
  const n = frames.count;
  const rough = (a, b) => {
    let s = 0;
    let c = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] < 0 || b[i] < 0) continue;
      s += Math.abs(a[i] - b[i]);
      c++;
    }
    return s / c;
  };
  const steps = Array.from({ length: n - 1 }, (_, i) => rough(g[i], g[i + 1]));
  const cands = [];
  for (let start = 0; start + minLen <= n; start++)
    for (let end = start + minLen - 1; end < n; end++) {
      const seam = rough(g[end], g[start]);
      cands.push({ start, end, ratio: seam / Math.max(steps[start], steps[end - 1]) });
    }
  return cands
    .sort((a, b) => a.ratio - b.ratio)
    .slice(0, 16)
    .map((c) => seamQuality(frames, c.start, c.end))
    .sort((a, b) => a.ratio - b.ratio);
}

const fmt = (q, fps = 24) =>
  `[${q.start}..${q.end}] ${q.frames} 帧 (${(q.frames / fps).toFixed(2)}s)  seam=${q.seam.toFixed(2)} signed=${q.signed.toFixed(2)} step=${q.step.toFixed(2)} ratio=${q.ratio.toFixed(2)}`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [mode, file, minLen] = process.argv.slice(2);
  if (mode === "scan") {
    const frames = decodeFrames(file);
    for (const q of scanWindows(frames, Number(minLen || 24)).slice(0, 8)) console.log(fmt(q, frames.fps));
  } else if (mode === "check") {
    const frames = decodeFrames(file);
    const q = seamQuality(frames);
    console.log(`${file}: ${fmt(q, frames.fps)} → ${q.ratio < 2 && Math.abs(q.signed) < 0.5 ? "PASS" : "FAIL"}`);
  } else {
    console.error("用法：loop-window.mjs scan <webm> [最短帧数] | check <webm>");
    process.exit(2);
  }
}
