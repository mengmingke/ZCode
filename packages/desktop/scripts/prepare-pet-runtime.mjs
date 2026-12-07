#!/usr/bin/env node
/**
 * 组装内置桌宠运行时 bundled-tools/<key>/pet-runtime/（照 cua-helper vendoring 先例）。
 *
 * 产物布局（host 经 createRequire 从 lib/ 向上解析 node_modules）：
 *   pet-runtime/
 *     lib/standalone.js, lib/index.js   （dsh-pet host，打 DSH_PET_NO_DESKTOP 守卫补丁）
 *     runtime/electron-helper/*         （renderer 五件套 + preload，原样复用；sprite.js 打同片重播补丁与
 *                                         内置菜单裁剪补丁（打开网站 / 查看余额 / 碎碎念 / 对话 / 显示位置），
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

/**
 * 内置形态裁掉用不了的菜单入口（sprite.js）：「打开网站 / 查看余额 / 碎碎念 / 对话」与「显示位置」子菜单。
 *
 * 内置 runtime 的 AI SDK 是 stub（见 writeAiStub），既没有模型也没有 DSH 账号：
 * 对话与碎碎念必然返回 `provider-missing`（「当前对话未配置模型」），余额无可查，
 * 「打开网站」与贼Code 无关——留在右键菜单里只会让用户点到用不了的功能。
 * 「显示位置」子菜单改的是 host 的 `display`（仅网页 / 仅桌面 / 两者 / 都不）：内置形态没有网页端，
 * 「仅网页 / 两者」无意义，「都不」会让桌宠直接消失，而设置页的「显示位置」已经是应用内 / 桌面两种模式。
 * 「打开网站」还有 Ctrl/Cmd+左键快捷键，菜单项裁掉后一并停用。
 * 独立插件形态受零侵入约束不打此补丁（插件 SPEC §1.2 / §5.3），上游菜单保持原样。
 */
export function patchTrimBuiltinMenu(raw) {
  const trimmed = replaceOnce(
    raw,
    "const tree = tools.concat(S.buildMenuTree(this.animations), more ? [more] : []);",
    lines(raw, [
      "// [ZCode 内置补丁] 内置形态没有模型 / 没有 DSH 账号 / 没有网页端：隐藏「打开网站 / 查看余额 / 碎碎念 / 对话」",
      "// 与「显示位置」子菜单（其子项 action 为 set-display；动作树与「更多」的子项分别是 anim / third-party，不受影响）。",
      "    const tree = tools.concat(S.buildMenuTree(this.animations), more ? [more] : []).filter((node) => !['open-site', 'show-balance', 'whisper', 'chat'].includes(node.action) && !(node.children || []).some((child) => child.action === 'set-display'));",
    ]),
    "sprite.js 菜单树裁剪",
  );
  return replaceOnce(
    trimmed,
    "if (isOpenShortcut(e)) {",
    "if (false && isOpenShortcut(e)) {",
    "sprite.js 打开网站快捷键",
  );
}

/**
 * 拖拽循环（sprite.js）：拖拽动画 once 单次播放，播完 handleEnded 的 drag 分支直接回 idle——挂在
 * 半空播「待机呼吸」，继续拖着也定格（2026-12-06 用户实机反馈）。改为仍在拖拽中（dragState.dragging）
 * 时原地重播同一拖拽片形成循环，配合 c6 循环窗口素材（[44..132] ratio 0.53）接缝无台阶；松手后播完
 * 走原逻辑回 idle。patchSeamlessReplay 已把同片重播优化为原地 seek(0)+play，无换缓冲闪烁。
 */
export function patchDragLoop(raw) {
  const out = replaceOnce(
    raw,
    lines(raw, [
      "    if (animations.drag.includes(this.anim) || animations.clicks.includes(this.anim)) {",
      "      // 互动动画播完：workStatus 非终态时恢复状态循环，否则回 idle（与浏览器同一语义）",
      "      if (this.resumeWorkStatusAnim()) return;",
      "      if (animations.idle.length) this.playOnce(S.pick(animations.idle, this.anim));",
      "      return;",
      "    }",
    ]),
    lines(raw, [
      "    if (animations.drag.includes(this.anim) || animations.clicks.includes(this.anim)) {",
      "      // [ZCode 内置补丁] 拖拽动画播完且仍在拖拽中：原地重播同一拖拽片形成循环，松手后播完回 idle。",
      "      if (animations.drag.includes(this.anim) && this.dragState.dragging) {",
      "        this.playOnce(this.anim);",
      "        return;",
      "      }",
      "      // 互动动画播完：workStatus 非终态时恢复状态循环，否则回 idle（与浏览器同一语义）",
      "      if (this.resumeWorkStatusAnim()) return;",
      "      if (animations.idle.length) this.playOnce(S.pick(animations.idle, this.anim));",
      "      return;",
      "    }",
    ]),
    "sprite.js 拖拽循环重播",
  );
  // 上游 handleEnded 入口守卫「按着指针就 return」会让拖拽片播完定格末帧（2026-12-06 用户反馈的
  // 定格根因）——拖拽片播完时放行，落到上面 drag/clicks 分支的原地重播；其余情形照旧冻结动画链。
  return replaceOnce(
    out,
    lines(out, [
      "      this.reportPlayback(done, 'ended');",
      "    }",
      "    if (this.dragState.active) return;",
    ]),
    lines(out, [
      "      this.reportPlayback(done, 'ended');",
      "    }",
      "    // [ZCode 内置补丁] 拖拽片播完且指针仍按着时放行（否则定格末帧）；非拖拽片照旧冻结。",
      "    if (this.dragState.active && !this.animations.drag.includes(this.anim)) return;",
    ]),
    "sprite.js 拖拽循环守卫放行",
  );
}

/**
 * 入睡链（sprite.js）：d7 入睡 → d8 沉睡循环 → 交互唤醒 d9 惊醒 → 回随机链（2026-12-06 用户开工）。
 * 上游没有链式/状态机概念，随机池要求每个动作闭环回站姿，d7 结尾睡姿 / d9 开头睡姿都进不了池——
 * 改为渲染端补丁：配置 `animations.sleep`（after 秒闲置 / enter / loop / wake）驱动，
 * 未配置时整套不启用（独立插件形态零侵入，不配置即无此行为）。
 * 状态机：awake --闲置≥after--> armed --idle播完--> falling(d7 once) --ended--> asleep(d8 原生 loop)；
 * 睡着/入睡中任意左键按下先唤醒（播 wake once 后落回随机链，本次拖拽/点击/长按语义让位）。
 */
export function patchSleepChain(raw) {
  const withState = replaceOnce(
    raw,
    lines(raw, [
      "    this.dragState = { active: false, dragging: false, sx: 0, sy: 0, petX: 0, petY: 0 };",
      "    this.justDragged = false;",
    ]),
    lines(raw, [
      "    this.dragState = { active: false, dragging: false, sx: 0, sy: 0, petX: 0, petY: 0 };",
      "    this.justDragged = false;",
      "    // [ZCode 内置补丁] 入睡链状态与闲置计时（配置 animations.sleep 驱动；未配置不启用）。",
      "    this.sleep = (pet.animations || cfg.animations || {}).sleep || null;",
      "    this.sleepState = 'awake';",
      "    this.sleepArmed = false;",
      "    this.crossfadeSeam = false; // 沉睡接缝淡化：置位时同片重播绕过原地分支，走双层缓冲交叉淡化",
      "    this.lastInteractAt = Date.now();",
      "    this.sleepTimer = this.sleep",
      "      ? setInterval(() => {",
      "          if (!this.hit?.isConnected) { clearInterval(this.sleepTimer); return; } // 实例已销毁：自清",
      "          if (this.sleepState === 'awake' && !this.sleepArmed && !this.dragState.active && !this.frozen &&",
      "              !this.menuOpen && !this.workState &&",
      "              Date.now() - this.lastInteractAt >= this.sleep.after * 1000) this.sleepArmed = true;",
      "        }, 3000)",
      "      : null;",
    ]),
    "sprite.js 入睡链状态",
  );
  const withDispose = replaceOnce(
    withState,
    lines(raw, ["  dispose() {", "    this.ac.abort();"]),
    lines(raw, [
      "  dispose() {",
      "    if (this.sleepTimer) clearInterval(this.sleepTimer); // [ZCode 内置补丁] 入睡链计时器随实例回收",
      "    this.ac.abort();",
    ]),
    "sprite.js 入睡链 dispose",
  );
  const withWake = replaceOnce(
    withDispose,
    lines(raw, [
      "  onPointerDown(e) {",
      "    // 只认左键：右键进入拖拽判定会与右键菜单打架（右键不拖拽，两端一致）",
      "    if (e.button !== 0) return;",
    ]),
    lines(raw, [
      "  onPointerDown(e) {",
      "    // 只认左键：右键进入拖拽判定会与右键菜单打架（右键不拖拽，两端一致）",
      "    if (e.button !== 0) return;",
      "    // [ZCode 内置补丁] 入睡链：睡着/入睡中任意左键按下先唤醒——播惊醒（once）后落回随机链，",
      "    // 本次按下的拖拽/点击/长按语义让位给惊醒（下次交互照常）；右键（菜单）不打断睡眠。",
      "    this.lastInteractAt = Date.now();",
      "    this.sleepArmed = false;",
      "    if (this.sleep && this.sleepState !== 'awake') {",
      "      this.sleepState = 'awake';",
      "      // 睡姿还在台上（当前动画是 enter/loop）才播惊醒；动画已被 workStatus 等顶替时只复位",
      "      // 状态，否则会从站姿硬跳睡姿起手（2026-12-06 补测发现的陈旧态缺陷）。",
      "      if (this.anim === this.sleep.enter || this.anim === this.sleep.loop) {",
      "        this.stopMove();",
      "        this.playOnce(this.sleep.wake);",
      "        return;",
      "      }",
      "    }",
    ]),
    "sprite.js 入睡链唤醒",
  );
  const withSeam = replaceOnce(
    withWake,
    lines(raw, [
      "    if (frontEl && frontEl.getAttribute('src') === sameSrc) {",
    ]),
    lines(raw, [
      "    if (frontEl && !this.crossfadeSeam && frontEl.getAttribute('src') === sameSrc) {",
    ]),
    "sprite.js 入睡链接缝淡化绕行",
  );
  const withChain = replaceOnce(
    withSeam,
    lines(raw, [
      "      if (animations.idle.length) this.playOnce(S.pick(animations.idle, this.anim));",
      "      return;",
      "    }",
      "    this.playIdle();",
      "  }",
    ]),
    lines(raw, [
      "      if (animations.idle.length) this.playOnce(S.pick(animations.idle, this.anim));",
      "      return;",
      "    }",
      "    // [ZCode 内置补丁] 入睡链：闲置已到且 idle 播完 → 不掷骰，直接入睡（enter once → ended 接 loop）。",
      "    // menuOpen 再拦一道：arm 之后才打开的菜单里不让宠物睡着（计时器守卫只挡 arm，不挡 entry）。",
      "    if (this.sleep && this.sleepArmed && this.sleepState === 'awake' && !this.menuOpen && animations.idle.includes(this.anim)) {",
      "      this.sleepArmed = false;",
      "      this.sleepState = 'falling';",
      "      this.playOnce(this.sleep.enter);",
      "      return;",
      "    }",
      "    // [ZCode 内置补丁] 入睡链：入睡片播完 → 沉睡（once 播完走接缝淡化重播，不用原生 loop 硬切）。",
      "    if (this.sleep && this.sleepState === 'falling' && this.anim === this.sleep.enter) {",
      "      this.sleepState = 'asleep';",
      "      this.playOnce(this.sleep.loop);",
      "      return;",
      "    }",
      "    // [ZCode 内置补丁] 沉睡循环接缝：绕过原地重播走双层缓冲交叉淡化（260ms plus-lighter，两层不同画面",
      "    // =加权平均、不透明像素不下陷），消掉原生 loop 首尾硬切的轻微抖动（2026-12-06 用户反馈）。",
      "    if (this.sleep && this.sleepState === 'asleep' && this.anim === this.sleep.loop) {",
      "      this.crossfadeSeam = true;",
      "      try {",
      "        this.playOnce(this.sleep.loop);",
      "      } finally {",
      "        this.crossfadeSeam = false;",
      "      }",
      "      return;",
      "    }",
      "    this.playIdle();",
      "  }",
    ]),
    "sprite.js 入睡链链式推进",
  );
  return withChain;
}

/**
 * workStatus 顶替同步 this.anim（events.js）：进行中档位（thinking/working/waiting）直接
 * `switchTo(name, false)` 绕过 playOnce，而 this.anim 只有 playOnce 会更新——顶替后 this.anim
 * 停留在旧动画名，上游的「避开当前动画」比较同样失真。补一行同步，语义与 playOnce 一致
 * （2026-12-06 入睡链唤醒守卫取证发现）。
 */
export function patchWorkAnimSync(raw) {
  return replaceOnce(
    raw,
    lines(raw, ["  else this.switchTo(name, false); // 进行中循环播（单动画/单候选档位）"]),
    lines(raw, [
      "  // [ZCode 内置补丁] 直接 switchTo 不更新 this.anim（只有 playOnce 会），入睡链唤醒守卫依赖它比对当前动画。",
      "  else { this.anim = name; this.switchTo(name, false); } // 进行中循环播（单动画/单候选档位）",
    ]),
    "events.js workStatus 顶替同步 this.anim",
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
  writeFileSync(
    spriteJs,
    patchSleepChain(
      patchDragLoop(patchTrimBuiltinMenu(patchSeamlessReplay(readFileSync(spriteJs, "utf8")))),
    ),
    "utf8",
  );
  const indexHtml = join(helperDir, "index.html");
  writeFileSync(indexHtml, patchSilhouetteStroke(patchCrossfadeBlend(readFileSync(indexHtml, "utf8"))), "utf8");
  // events.js：workStatus 顶替时同步 this.anim（入睡链唤醒守卫依赖它比对当前动画，见补丁 doc）
  const eventsJs = join(helperDir, "events.js");
  writeFileSync(eventsJs, patchWorkAnimSync(readFileSync(eventsJs, "utf8")), "utf8");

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
