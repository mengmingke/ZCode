#!/usr/bin/env node
/**
 * 将 GLM 小狐娘动作素材（keyed-alpha.webm）转码为 dsh-pet 兼容的 640x360 VP9-alpha，
 * 并部署到 ~/.dsh/dsh-pet/pet/glm-fox-animation/ 与 glm-fox-config.json。
 *
 * 用法：
 *   node scripts/install-glm-fox.mjs [--source <actionsDir>] [--dry-run]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url)); // [custom] glm-fox：模板与脚本同目录
const TEMPLATE_PATH = join(__dirname, "config.template.json");

/**
 * 循环类动作的闭环窗口 [起始帧, 帧数]。AI 生成的片源首帧偏暗、尾首不闭合（待机呼吸整片循环时
 * 尾首差是片内相邻帧的 2.6 倍、亮度跳 4.9 级），整段循环接缝会闪一下。窗口按「接缝差 / 边界步进差」
 * 对起点和长度二维扫描取最优（`node scripts/loop-window.mjs scan <webm>`），只保留一个完整周期。
 * 2026-12-02 实测比值：idle 0.82、a2 1.73、a4 1.59（整片 2.6 / 2.9 / 9.6）。
 * 2026-12-04 `忙碌` 换成 meggy2 重做的 V2（1080p/25fps；首帧是合着本子，之后才翻开写字）：窗口取翻开后的
 * [70..142]（73 帧 / 2.92s，源片比值 0.79）；第 69 帧之前右上角有角落杂讯闪现，不能用。窗口帧数按各自片源的帧率算。
 * 2026-12-04 `等待` 换成 sed2 V3（6s/24fps；meggy2 的 V2/V3 花屏废弃）：窗口 [42..96]（55 帧 / 2.29s，ratio 0.54 /
 * signed 0.496 压线过）；`完成`/`拖拽悬空` 同批换成 sed2 V3（单次播放不裁窗口，全片 145 帧 / 6.04s）。
 */
export const IMPLEMENTED_ACTIONS = [
  { id: "idle", name: "待机呼吸", loop: [31, 49] },
  { id: "a0", name: "取出笔记本" },
  { id: "a1", name: "收起笔记本" },
  { id: "a2", name: "思考", loop: [48, 49] },
  { id: "a3", name: "忙碌", loop: [70, 73] },
  { id: "a4", name: "等待", loop: [42, 55] },
  { id: "a5", name: "完成" },
  { id: "a6", name: "出错" },
  { id: "b1", name: "行走", hflip: true },
  { id: "c1", name: "元气挥手" },
  { id: "c6", name: "拖拽悬空" },
  { id: "d11", name: "翻书看书循环" },
  { id: "d11s", name: "翻书看书" },
  // turn 池：只播一遍，播完由渲染端翻朝向（镜像），所以必须是正面朝向、播完回自然站姿的闭环单次动作（meggy2，1080p/25fps）
  { id: "d1", name: "东张西望" },
  // 2026-12-04 批量补插槽（sed2-5-flash 720p/24fps，逐条验收；once 靠闭合提示词回初始姿势，循环类裁闭环窗口）
  { id: "b2", name: "奔跑", hflip: true, loop: [67, 52] },
  { id: "c2", name: "开心跃动" },
  { id: "c3", name: "害羞惊讶" },
  { id: "c4", name: "傲娇生气" },
  { id: "c5", name: "被摸头" },
  { id: "c8", name: "屈膝礼" },
  { id: "c10", name: "求关注" },
  { id: "d2", name: "打哈欠" },
  { id: "d3", name: "伸懒腰" },
  { id: "d4", name: "玩尾巴" },
  { id: "d5", name: "理耳朵" },
  { id: "d6", name: "哼歌摇摆" },
  { id: "c9", name: "甩飞" },
  { id: "d10", name: "碎碎念", loop: [61, 53] },
];

/** 画布与基线：与 dsh-pet 原版一致（640x360，脚底 y=325，底部留白 35px）。 */
export const CANVAS = { w: 640, h: 360, baseline: 325 };
/** 首帧归一化目标身高：r7 主流动作实测 294±5，保持整体观感不变，只拉齐离群片。 */
export const TARGET_CHAR_H = 294;

/**
 * 测 keyed webm 某帧的角色框（alpha>8 的外接矩形）。必须用 libvpx-vp9 解码，自带 vp9 解码器不输出 alpha。
 * 返回 { x0,y0,x1,y1,W,H }（keyed 坐标系，y1 为最低有效像素行=脚底）；全透明帧返回 null。
 */
export function firstFrameBox(file, startFrame = 0) {
  const { width, height } = JSON.parse(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", file],
      { encoding: "utf8", maxBuffer: 1 << 20 },
    ),
  ).streams[0];
  const raw = execFileSync(
    "ffmpeg",
    [
      "-v", "error",
      "-c:v", "libvpx-vp9",
      "-i", file,
      "-vf", `trim=start_frame=${startFrame}:end_frame=${startFrame + 1},setpts=PTS-STARTPTS`,
      "-frames:v", "1",
      "-f", "rawvideo",
      "-pix_fmt", "rgba",
      "-",
    ],
    { maxBuffer: 1 << 26 },
  );
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (raw[(y * width + x) * 4 + 3] <= 8) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, x1, y1, W: width, H: height };
}

/**
 * 转码滤镜图：先裁闭环窗口，再做「首帧归一化」——按本条素材首个部署帧的角色框计算缩放与贴位
 * （once 第 0 帧 / 循环片窗口首帧），让所有动作进入时角色同位同大小。整片 bbox 裁切会让大动作片
 * （跳跃/前凑）里的站立帧偏小偏移，切换时肉眼可见跳变（r7 实测：玩尾巴中心X 偏 +28px、
 * 完成/开心跃动首帧身高矮 15%）。最后做边缘羽化（alpha 高斯模糊 σ=0.9），消掉硬抠图的贴纸感。
 * box 测不到（全透明帧等）时退回旧的等比缩放链。
 */
export function foxVideoFilter({ hflip = false, loop, box, targetCharH = TARGET_CHAR_H } = {}) {
  const steps = [
    ...(hflip ? ["hflip"] : []),
    ...(loop ? [`trim=start_frame=${loop[0]}:end_frame=${loop[0] + loop[1]}`, "setpts=PTS-STARTPTS"] : []),
  ];
  if (!box || !(box.y1 > box.y0)) {
    steps.push("scale=640:300:force_original_aspect_ratio=decrease");
    steps.push("pad=640:360:(ow-iw)/2:325-ih:color=black@0.0");
    steps.push("format=yuva420p");
    return `[0:v]${steps.join(",")}[out]`;
  }
  const charH = box.y1 - box.y0 + 1;
  // 第二个上限：缩放后整帧（含跳跃腾空余量）贴着基线装进画布。否则跳跃类动作（完成/开心跃动）按首帧
  // 身高放大后框比画布高，oy 被钳到 0，脚底会落到基线以下 30px（r7.1 实测 356）。
  const s = Math.min(targetCharH / charH, CANVAS.baseline / (box.y1 + 1));
  const sw = Math.max(2, Math.round(box.W * s));
  const sh = Math.max(2, Math.round(box.H * s));
  // hflip 在缩放前执行，角色中心 X 按镜像坐标系算
  const cx = (hflip ? box.W - (box.x0 + box.x1 + 1) / 2 : (box.x0 + box.x1 + 1) / 2) * s;
  const footY = (box.y1 + 1) * s;
  const ox = Math.max(0, Math.min(CANVAS.w - sw, Math.round(320 - cx)));
  const oy = Math.max(0, Math.min(CANVAS.h - sh, Math.round(CANVAS.baseline - footY)));
  steps.push(`scale=${sw}:${sh}`);
  steps.push(`pad=${CANVAS.w}:${CANVAS.h}:${ox}:${oy}:color=black@0.0`);
  // 边缘羽化：alpha 单独高斯模糊后合回，轮廓出现 1-2px 柔和过渡带（plus-lighter 混合下无亮度台阶）
  return `[0:v]${steps.join(",")},format=rgba,split[m][a];[a]alphaextract,format=gray,gblur=sigma=0.9[ga];[m][ga]alphamerge,format=yuva420p[out]`;
}

function parseArgs(argv) {
  let source = process.env.GLM_FOX_ACTIONS_DIR || "G:\\QoderWork\\VibeVideo\\glm-pet\\actions";
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--source" && argv[i + 1]) source = argv[++i];
    else if (argv[i] === "--dry-run") dryRun = true;
  }
  return { source, dryRun };
}

export function installGlmFox({ source, dryRun = false, env = process.env }) {
  const dshHome = env.DSH_HOME || join(env.USERPROFILE || env.HOME || homedir(), ".dsh");
  const petDir = join(dshHome, "dsh-pet", "pet");
  const animDir = join(petDir, "glm-fox-animation");
  const configOutPath = join(petDir, "glm-fox-config.json");
  const mainConfigPath = join(dshHome, "dsh-pet", "main-config.jsonc");

  const plan = IMPLEMENTED_ACTIONS.map(({ id, name, hflip = false, loop }) => ({
    id,
    name,
    hflip,
    loop,
    input: join(source, id, "keyed-alpha.webm"),
    output: join(animDir, `${name}.webm`),
  }));

  if (dryRun) {
    return { animDir, configOutPath, mainConfigPath, count: plan.length, plan };
  }

  mkdirSync(animDir, { recursive: true });
  for (const item of plan) {
    if (!existsSync(item.input)) throw new Error(`Missing source webm: ${item.input}`);
    console.log(`[glm-fox] converting ${item.id} -> ${item.name}.webm${item.hflip ? " (hflip)" : ""}${item.loop ? ` (loop ${item.loop[0]}+${item.loop[1]})` : ""}`);
    // 首帧归一化 + 边缘羽化：所有动作进入时角色同位同大小，轮廓带柔和过渡（见 foxVideoFilter 注释）
    const box = firstFrameBox(item.input, item.loop ? item.loop[0] : 0);
    const vf = foxVideoFilter({ hflip: item.hflip, loop: item.loop, box });
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-c:v",
        "libvpx-vp9",
        "-i",
        item.input,
        "-filter_complex",
        vf,
        "-map",
        "[out]",
        "-c:v",
        "libvpx-vp9",
        "-pix_fmt",
        "yuva420p",
        "-auto-alt-ref",
        "0",
        "-crf",
        "30",
        "-b:v",
        "0",
        "-an",
        "-metadata:s:v:0",
        "alpha_mode=1",
        item.output,
      ],
      { stdio: "inherit" },
    );
  }

  const template = readFileSync(TEMPLATE_PATH, "utf8");
  writeFileSync(configOutPath, template, "utf8");
  console.log(`[glm-fox] wrote ${configOutPath}`);

  if (existsSync(mainConfigPath)) {
    const raw = readFileSync(mainConfigPath, "utf8");
    const updated = raw.replace(/"balanceEnabled"\s*:\s*true/g, '"balanceEnabled": false');
    if (updated !== raw) {
      writeFileSync(mainConfigPath, updated, "utf8");
      console.log(`[glm-fox] disabled balanceEnabled in ${mainConfigPath}`);
    }
  }
  return { animDir, configOutPath, mainConfigPath, count: plan.length, plan };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseArgs(process.argv.slice(2));
  const result = installGlmFox(args);
  if (args.dryRun) {
    console.log(JSON.stringify({ dryRun: true, count: result.count, animDir: result.animDir }, null, 2));
  }
}
