#!/usr/bin/env node
/**
 * 组装内置桌宠运行时 bundled-tools/<key>/pet-runtime/（照 cua-helper vendoring 先例）。
 *
 * 产物布局（host 经 createRequire 从 lib/ 向上解析 node_modules）：
 *   pet-runtime/
 *     lib/standalone.js, lib/index.js   （dsh-pet host，打 DSH_PET_NO_DESKTOP 守卫补丁）
 *     runtime/electron-helper/*         （renderer 五件套 + preload，原样复用；sprite.js 打同片重播补丁，
 *                                         index.html 打 plus-lighter 交叉淡化补丁）
 *     assets/{config.jsonc,fonts,pic,memes,logo.png}（剔除蓝毛 assets/webm 53MB）
 *     fox/{webm/*.webm, config.template.json}（内置 GLM 小狐娘素材）
 *     hook-plugin/（工作状态 hook 内联插件，与独立插件 builtin-hook 同源）
 *     node_modules/{zod,@electron/get,…}（真实依赖）+ openai/@anthropic-ai/sdk 轻量 stub
 *     package.json, manifest.json
 *
 * 不新增 package.json 依赖；dsh-pet 源经 npm 安装到构建缓存（可复现），AI SDK 用 stub 替代。
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getTargetPlatform } from "./target-platform.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");
const workspaceRoot = resolve(desktopRoot, "..", "..");
const DSH_PET_VERSION = "0.3.8";
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

const target = getTargetPlatform();
const outDir = resolve(desktopRoot, "bundled-tools", target.key, "pet-runtime");
const cacheRoot = resolve(desktopRoot, "bundled-tools", ".cache");

function runNpm(args, cwd) {
  execFileSync(npmCommand, args, {
    cwd,
    stdio: "inherit",
    // Node 20.12+ 在 Windows 上 spawn .cmd 必须经 shell，否则 EINVAL。
    shell: process.platform === "win32",
    env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
  });
}

/** 解析 dsh-pet 源目录：显式 env 优先，否则 npm 安装到构建缓存。 */
function resolveDshPetSource() {
  const override = process.env.ZCODE_PET_DSH_SOURCE;
  if (override) {
    if (!existsSync(join(override, "lib", "standalone.js"))) {
      throw new Error(`ZCODE_PET_DSH_SOURCE 无效（缺 lib/standalone.js）：${override}`);
    }
    return override;
  }
  const srcRoot = resolve(cacheRoot, "pet-src");
  const src = join(srcRoot, "node_modules", "dsh-pet");
  if (!existsSync(join(src, "lib", "standalone.js"))) {
    mkdirSync(srcRoot, { recursive: true });
    writeFileSync(
      join(srcRoot, "package.json"),
      JSON.stringify({ name: "pet-src", private: true }, null, 2),
    );
    console.log(`[pet-runtime] installing dsh-pet@${DSH_PET_VERSION} into build cache ...`);
    runNpm(
      ["install", `dsh-pet@${DSH_PET_VERSION}`, "--no-save", "--ignore-scripts", "--no-audit", "--no-fund"],
      srcRoot,
    );
  }
  return src;
}

/** host 永不拉自带桌面 helper / 下载 Electron：在 launchHelper/startHelper 守卫前插入环境开关。 */
function patchNoDesktopGuard(file) {
  const raw = readFileSync(file, "utf8");
  const needle = "if (!hasDesktopPet && !desktopModeEverActive) return;";
  if (!raw.includes(needle)) {
    throw new Error(`[pet-runtime] 未在 ${file} 找到 no-helper 守卫定位字符串，需改用代理层改写方案`);
  }
  const guarded = `if (process.env.DSH_PET_NO_DESKTOP === "1") return;\n\t\t${needle}`;
  const patched = raw.split(needle).join(guarded);
  writeFileSync(file, patched, "utf8");
}

/** 定位替换：锚点必须恰好出现一次，否则抛错（上游升级后结构变了就打包失败，不静默失效）。 */
function replaceOnce(text, from, to, label) {
  if (text.split(from).length !== 2) {
    throw new Error(`[pet-runtime] ${label} 补丁定位字符串应恰好出现一次：${from.slice(0, 60)}`);
  }
  // 用函数替换：补丁正文里的 `$` 不被当成替换模式。
  return text.replace(from, () => to);
}
/** 多行锚点按文件自身的换行符拼接（LF / CRLF 都能定位）。 */
function lines(raw, list) {
  return list.join(raw.includes("\r\n") ? "\r\n" : "\n");
}

/**
 * 同片重播免换缓冲（sprite.js）：dsh-pet 每段待机都是「播一遍 → ended → 双缓冲换源重播」，换源走
 * index.html 的 `transition: opacity 0.18s`。两层同画面做透明度交叉淡化，合成后的不透明度最低掉到 75%
 * （透明窗 CDP 截图实测 0.70），每次循环接缝都闪一下半透明。目标与前台视频同源时改为前台原地 seek(0)+play。
 * 同时把 onReady 的过期判定从比对 pending.gen 改为比对 this.gen：原地重播递增 gen 后 pending 已清空，
 * 被顶掉的后台加载晚到时不会再抢前台（加载超时后的晚到恢复仍走 gen 相等的分支，行为不变）。
 * 独立插件形态受零侵入约束不打此补丁（插件 SPEC §2.2-7 / §5.3）。
 */
export function patchSeamlessReplay(raw) {
  const out = replaceOnce(
    raw,
    "if (this.pending && this.pending.gen !== gen) return;",
    "if (this.gen !== gen) return;",
    "sprite.js onReady 过期判定",
  );
  return replaceOnce(
    out,
    lines(out, ["    const gen = ++this.gen;", "    this.pending = { anim: next, once: nextOnce, gen };"]),
    lines(out, [
      "    // [ZCode 内置补丁] 同一段素材重播（待机循环 / 行走中重播 / 点播正在播的片段）：前台视频原地 seek 回 0 续播，",
      "    // 不换缓冲——换缓冲要吃 180ms opacity 交叉淡化，两层同画面叠加后合成不透明度最低掉到 75%，接缝处闪半透明。",
      "    const sameSrc = url || this.assetBase + encodeURIComponent(next) + (S.ANIMATION_EXT || '.webm');",
      "    const frontEl = this.front === 0 ? this.videoA : this.videoB;",
      "    if (frontEl && frontEl.getAttribute('src') === sameSrc) {",
      "      ++this.gen; // 作废仍在后台加载的旧目标（其 onReady 比对 gen 后丢弃）",
      "      this.pending = null;",
      "      if (this.playback && this.playback !== playbackId) this.reportPlayback(this.playback, 'cancelled', 'superseded');",
      "      this.playback = playbackId || null;",
      "      frontEl.loop = !nextOnce;",
      "      frontEl.onended = nextOnce ? () => this.handleEnded() : null;",
      "      frontEl.style.transform = this.facing === 'right' ? 'scaleX(-1)' : '';",
      "      frontEl.currentTime = 0;",
      "      frontEl.play()",
      "        .then(() => {",
      "          if (playbackId) this.reportPlayback(playbackId, 'playing');",
      "        })",
      "        .catch(() => {",
      "          if (!playbackId) return;",
      "          if (this.playback === playbackId) this.playback = null;",
      "          this.reportPlayback(playbackId, 'failed', 'play-rejected');",
      "        });",
      "      if (this.pendingSquash) {",
      "        this.pendingSquash = false;",
      "        this.startSquash(frontEl);",
      "      }",
      "      if (this.pendingMove) this.startMoveDrive(frontEl);",
      "      return;",
      "    }",
      "    const gen = ++this.gen;",
      "    this.pending = { anim: next, once: nextOnce, gen };",
    ]),
    "sprite.js switchTo 同片重播",
  );
}

/**
 * 换片交叉淡化无下陷（index.html）：`video.pet-video` 换源走 opacity 交叉淡化，两层同画面做
 * source-over 叠加时合成不透明度最低 0.5 + 0.5² = 0.75（透明窗 CDP 截图实测中位 0.752、最低 0.625），
 * 每次换片都闪一下半透明。plus-lighter 是预乘 alpha 的加法混合：两层不透明度互补时结果恰为加权平均，
 * 不透明像素不再下陷（实测中位 0.995）。`.pet-stage` 加 isolation 把混合限制在舞台内——气泡、提示是
 * 舞台的兄弟节点、画在舞台下方，不加隔离会被视频「加亮」。
 * 2026-12-04 淡化时长 180ms → 260ms：素材侧「首帧归一化」让各动作进入时同位同大小后，溶解窗口稍长
 * 读感更柔（动作间仍有姿势差异，180ms 偏急促）；实测与 plus-lighter 组合无额外下陷。
 */
export function patchCrossfadeBlend(raw) {
  const out = replaceOnce(
    raw,
    lines(raw, ["      video.pet-video {", "        position: absolute;"]),
    lines(raw, ["      video.pet-video {", "        mix-blend-mode: plus-lighter;", "        position: absolute;"]),
    "index.html 视频混合模式",
  );
  const withIsolation = replaceOnce(
    out,
    lines(raw, ["      .pet-stage {", "        position: relative;"]),
    lines(raw, ["      .pet-stage {", "        isolation: isolate;", "        position: relative;"]),
    "index.html 舞台隔离",
  );
  return replaceOnce(
    withIsolation,
    lines(raw, ["        transition: opacity 0.18s ease;"]),
    lines(raw, ["        transition: opacity 0.26s ease;"]),
    "index.html 淡化时长",
  );
}

/**
 * 轮廓描边（index.html）：透明窗无法「压暗背景」——描边是画在她轮廓外一圈的半透明暗色像素，
 * 经窗口合成器叠到桌面上即为暗色描边。用两层 drop-shadow 叠出「1px 紧描边 + 3px 弱扩散」，
 * 与素材侧的 alpha 羽化叠加正好是「描边 + 羽化」组合；深色壁纸上几乎隐形（无害），
 * 浅色/杂乱背景上轮廓立刻清晰。加在 `.pet-stage`（而非视频元素）上：换片溶解时两层素材的
 * 影子不会叠两次，且 stage 已 isolation: isolate，不影响内部 plus-lighter 混合。
 * 若用户觉得描边重/轻/不要，只调这一条的参数或整行移除即可，无需重部署素材。
 */
export function patchSilhouetteStroke(raw) {
  return replaceOnce(
    raw,
    lines(raw, ["      .pet-stage {", "        isolation: isolate;", "        position: relative;"]),
    lines(raw, [
      "      .pet-stage {",
      "        isolation: isolate;",
      "        position: relative;",
      "        filter: drop-shadow(0 0 1px rgba(15, 18, 28, 0.85)) drop-shadow(0 0 3px rgba(15, 18, 28, 0.4));",
    ]),
    "index.html 轮廓描边",
  );
}

/** 安装 host 加载期必需的真实依赖（zod / @electron/get）到独立 node_modules。 */
function installRuntimeDeps() {
  const depsRoot = resolve(cacheRoot, "pet-deps");
  mkdirSync(depsRoot, { recursive: true });
  writeFileSync(
    join(depsRoot, "package.json"),
    JSON.stringify({ name: "pet-deps", private: true }, null, 2),
  );
  runNpm(
    ["install", "zod@4.6.7", "@electron/get@5.1.0", "--no-save", "--ignore-scripts", "--no-audit", "--no-fund"],
    depsRoot,
  );
  cpSync(join(depsRoot, "node_modules"), join(outDir, "node_modules"), { recursive: true });
}

/** 内置 fox 禁用 AI：用轻量 stub 满足 standalone 加载期静态 import 与 instanceof（永不构造客户端）。 */
function writeAiStub(pkgDir, className) {
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify(
      { name: pkgDir.includes("anthropic") ? "@anthropic-ai/sdk" : "openai", version: "0.0.0-stub", type: "module", main: "index.js", exports: { ".": "./index.js" } },
      null,
      2,
    ),
  );
  writeFileSync(
    join(pkgDir, "index.js"),
    `// 内置桌宠禁用 AI 碎碎念/对话；本 stub 仅满足加载期 import 绑定与错误类型 instanceof。\n` +
      `class ${className} {\n` +
      `  constructor() { throw new Error("AI is disabled in the built-in desktop pet"); }\n` +
      `}\n` +
      `const errorClass = class extends Error {};\n` +
      `for (const name of ["AuthenticationError","RateLimitError","APIError","APIConnectionError","APIConnectionTimeoutError","InternalServerError","BadRequestError","NotFoundError","ConflictError","UnprocessableEntityError"]) {\n` +
      `  Object.defineProperty(${className}, name, { value: class extends errorClass {}, configurable: true });\n` +
      `}\n` +
      `export default ${className};\n`,
  );
}

function main() {
  const source = resolveDshPetSource();
  console.log(`[pet-runtime] source: ${source}`);
  rmSync(outDir, { force: true, recursive: true });
  mkdirSync(outDir, { recursive: true });

  // host 入口与 renderer（原样复用）
  mkdirSync(join(outDir, "lib"), { recursive: true });
  cpSync(join(source, "lib", "standalone.js"), join(outDir, "lib", "standalone.js"));
  cpSync(join(source, "lib", "index.js"), join(outDir, "lib", "index.js"));
  cpSync(join(source, "runtime", "electron-helper"), join(outDir, "runtime", "electron-helper"), {
    recursive: true,
  });
  cpSync(join(source, "package.json"), join(outDir, "package.json"));

  // assets：剔除蓝毛 webm（53MB），保留 config/fonts/pic/memes/logo
  mkdirSync(join(outDir, "assets"), { recursive: true });
  for (const entry of readdirSync(join(source, "assets"), { withFileTypes: true })) {
    if (entry.name === "webm" || entry.name === "preview") continue;
    cpSync(join(source, "assets", entry.name), join(outDir, "assets", entry.name), {
      recursive: entry.isDirectory(),
    });
  }

  // no-helper 守卫补丁（两个 bundle 同段代码）
  patchNoDesktopGuard(join(outDir, "lib", "standalone.js"));
  patchNoDesktopGuard(join(outDir, "lib", "index.js"));
  // 同片重播免换缓冲 + 换片淡化无下陷两处补丁（循环接缝 / 每次换片不再闪半透明）
  const helperDir = join(outDir, "runtime", "electron-helper");
  const spriteJs = join(helperDir, "sprite.js");
  writeFileSync(spriteJs, patchSeamlessReplay(readFileSync(spriteJs, "utf8")), "utf8");
  const indexHtml = join(helperDir, "index.html");
  writeFileSync(indexHtml, patchSilhouetteStroke(patchCrossfadeBlend(readFileSync(indexHtml, "utf8"))), "utf8");

  // 内置 fox 素材与配置模板（仓库内可复现源）
  const foxSrc = resolve(workspaceRoot, "custom", "pet", "glm-fox");
  mkdirSync(join(outDir, "fox"), { recursive: true });
  cpSync(join(foxSrc, "webm"), join(outDir, "fox", "webm"), { recursive: true });
  cpSync(join(foxSrc, "config.template.json"), join(outDir, "fox", "config.template.json"));
  // 工作状态 hook 迷你插件（与独立插件 builtin-hook 同源）：主进程幂等注册进 CLI plugins.dirs。
  cpSync(join(foxSrc, "hook-plugin"), join(outDir, "hook-plugin"), { recursive: true });
  // 蓝毛小女仆备选安装指引随包发布，供设置页「打开指引」调用。
  const maidGuide = resolve(workspaceRoot, "docs", "custom", "pet-maid-install.md");
  if (existsSync(maidGuide)) cpSync(maidGuide, join(outDir, "maid-guide.md"));

  // 依赖：真实 zod/@electron/get + AI stub
  installRuntimeDeps();
  writeAiStub(join(outDir, "node_modules", "openai"), "OpenAI");
  writeAiStub(join(outDir, "node_modules", "@anthropic-ai", "sdk"), "Anthropic");

  writeFileSync(
    join(outDir, "manifest.json"),
    JSON.stringify(
      { dshPetVersion: DSH_PET_VERSION, character: "glm-fox", target: target.key, aiDisabled: true, noDesktopHelper: true },
      null,
      2,
    ),
  );
  console.log(`[pet-runtime] assembled ${outDir}`);
}

// 入口判定：custom/tests 需要导入上面的补丁函数做回归，不能一导入就重新组装运行时。
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
