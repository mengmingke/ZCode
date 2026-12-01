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

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = join(__dirname, "config.template.json");

export const IMPLEMENTED_ACTIONS = [
  { id: "idle", name: "待机呼吸" },
  { id: "a0", name: "取出笔记本" },
  { id: "a1", name: "收起笔记本" },
  { id: "a2", name: "思考" },
  { id: "a3", name: "忙碌" },
  { id: "a4", name: "等待" },
  { id: "a5", name: "完成" },
  { id: "a6", name: "出错" },
  { id: "b1", name: "行走", hflip: true },
  { id: "c1", name: "元气挥手" },
  { id: "c6", name: "拖拽悬空" },
  { id: "d11", name: "翻书看书循环" },
  { id: "d11s", name: "翻书看书" },
];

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

  const plan = IMPLEMENTED_ACTIONS.map(({ id, name, hflip = false }) => ({
    id,
    name,
    hflip,
    input: join(source, id, "keyed-alpha.webm"),
    output: join(animDir, `${name}.webm`),
  }));

  if (dryRun) {
    return { animDir, configOutPath, mainConfigPath, count: plan.length, plan };
  }

  mkdirSync(animDir, { recursive: true });
  for (const item of plan) {
    if (!existsSync(item.input)) throw new Error(`Missing source webm: ${item.input}`);
    console.log(`[glm-fox] converting ${item.id} -> ${item.name}.webm${item.hflip ? " (hflip)" : ""}`);
    const vf = [
      ...(item.hflip ? ["hflip"] : []),
      "scale=640:300:force_original_aspect_ratio=decrease",
      "pad=640:360:(ow-iw)/2:325-ih:color=black@0.0",
      "format=yuva420p",
    ].join(",");
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-c:v",
        "libvpx-vp9",
        "-i",
        item.input,
        "-vf",
        // 对齐 dsh-pet 原版 640x360 脚底基线（y2=325，底部留白 35px），移动类按原版默认朝左翻转。
        vf,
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
