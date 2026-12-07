import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  patchCrossfadeBlend,
  patchSeamlessReplay,
  patchTrimBuiltinMenu,
} from "../../packages/desktop/scripts/prepare-pet-runtime.mjs";

// 上游 dsh-pet 原始文件的构建缓存（prepare-pet-runtime.mjs 首次运行时 npm 安装）；没有就跳过。
const helperDir = join(
  import.meta.dirname,
  "..",
  "..",
  "packages",
  "desktop",
  "bundled-tools",
  ".cache",
  "pet-src",
  "node_modules",
  "dsh-pet",
  "runtime",
  "electron-helper",
);
const pristine = (file) => (existsSync(join(helperDir, file)) ? readFileSync(join(helperDir, file), "utf8") : null);
const skip = (t) => t.skip("缺少 dsh-pet 构建缓存（先跑 pnpm prepare:pet-runtime）");

/** 从补丁后的 sprite.js 里抠出 switchTo 方法，配假视频元素跑真实逻辑。 */
function makeSwitchTo(patched) {
  const start = patched.indexOf("  switchTo(next, nextOnce, playbackId, url) {");
  const end = patched.indexOf("\n  playOnce(name, playbackId, url) {", start);
  assert.ok(start > 0 && end > start, "找不到 switchTo 方法边界");
  const S = { ANIMATION_EXT: ".webm" };
  const window = { setTimeout: () => 1, clearTimeout() {} };
  const Holder = new Function("S", "window", `return class {\n${patched.slice(start, end)}\n}`)(S, window);
  const mkEl = () => {
    const classes = new Set();
    const listeners = {};
    const el = {
      attrs: {},
      calls: [],
      style: {},
      listeners,
      loop: false,
      onended: null,
      readyState: 0,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      getAttribute: (n) => (n in el.attrs ? el.attrs[n] : null),
      addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
      removeEventListener() {},
      load: () => el.calls.push("load"),
      pause: () => el.calls.push("pause"),
      play: () => {
        el.calls.push("play");
        return Promise.resolve();
      },
    };
    Object.defineProperty(el, "src", { set: (v) => (el.attrs.src = String(v)), get: () => el.attrs.src ?? "" });
    return el;
  };
  const mkSprite = () =>
    Object.assign(new Holder(), {
      front: 0,
      videoA: mkEl(),
      videoB: mkEl(),
      gen: 0,
      pending: null,
      playback: null,
      assetBase: "bridge://x/",
      facing: "left",
      pendingSquash: false,
      pendingMove: null,
      reported: [],
      reportPlayback(...args) {
        this.reported.push(args);
      },
      startSquash() {},
      startMoveDrive() {},
      handleEnded() {},
    });
  return { mkSprite, S };
}

test("pet-runtime 补丁能定位到 dsh-pet 0.3.8 原始文件，且重复打补丁会报错而不是静默失效", (t) => {
  const sprite = pristine("sprite.js");
  const html = pristine("index.html");
  if (!sprite || !html) return skip(t);

  const patchedSprite = patchSeamlessReplay(sprite);
  assert.ok(!patchedSprite.includes("this.pending && this.pending.gen !== gen"), "onReady 过期判定应改为比对 this.gen");
  assert.ok(patchedSprite.includes("frontEl.currentTime = 0;"));
  // 整个文件仍可解析（只做语法检查，不执行）
  new Function(patchedSprite);

  const patchedHtml = patchCrossfadeBlend(html);
  assert.match(patchedHtml, /video\.pet-video \{\s*mix-blend-mode: plus-lighter;/);
  assert.match(patchedHtml, /\.pet-stage \{\s*isolation: isolate;/);

  // CRLF 检出同样能定位
  patchSeamlessReplay(sprite.replace(/\n/g, "\r\n"));
  patchCrossfadeBlend(html.replace(/\n/g, "\r\n"));

  assert.throws(() => patchSeamlessReplay(patchedSprite), /恰好出现一次/);
  assert.throws(() => patchCrossfadeBlend(patchedHtml), /恰好出现一次/);
});

test("内置菜单裁剪：隐藏「打开网站 / 查看余额 / 碎碎念 / 对话」与「显示位置」，并停用 Ctrl+点击快捷键", (t) => {
  const sprite = pristine("sprite.js");
  if (!sprite) return skip(t);

  const patched = patchTrimBuiltinMenu(sprite);
  // 菜单树按 action 过滤：四个入口不再进入右键菜单，「显示位置」子菜单（子项 set-display）一并去掉。
  assert.ok(
    patched.includes(
      "!['open-site', 'show-balance', 'whisper', 'chat'].includes(node.action)",
    ),
    "菜单树应按 action 过滤四个入口",
  );
  assert.ok(patched.includes("child.action === 'set-display'"), "显示位置子菜单应被过滤");
  assert.ok(patched.includes("{ label: '回到初始位置', action: 'home' }"), "其余工具项保留");
  assert.ok(patched.includes("if (false && isOpenShortcut(e)) {"), "打开网站快捷键应停用");
  // 整个文件仍可解析（只做语法检查，不执行）
  new Function(patched);

  // 按补丁里的过滤表达式实跑一遍：四个入口与显示位置被丢掉，动作树 / 更多 / 回到初始位置 / 重载配置保留。
  const line = patched.split("\n").find((l) => l.includes(".filter((node) =>"));
  const predicate = new Function(
    `return ${line.slice(line.indexOf(".filter(") + ".filter(".length, line.lastIndexOf(");"))}`,
  )();
  const tools = [
    { label: "打开网站", action: "open-site" },
    { label: "查看余额", action: "show-balance" },
    { label: "碎碎念", action: "whisper" },
    { label: "对话", action: "chat" },
    { label: "回到初始位置", action: "home" },
    { label: "显示位置", children: [{ label: "仅桌面", action: "set-display", display: "desktop" }] },
    { label: "重载配置", action: "reload" },
    { label: "动作", children: [{ label: "待机呼吸", anim: "待机呼吸" }] },
    { label: "更多", children: [{ label: "第三方", action: "third-party", owner: "o" }] },
  ];
  assert.deepEqual(
    tools.filter(predicate).map((node) => node.label),
    ["回到初始位置", "重载配置", "动作", "更多"],
  );

  // CRLF 检出同样能定位；重复打补丁报错而不是静默失效。
  patchTrimBuiltinMenu(sprite.replace(/\n/g, "\r\n"));
  assert.throws(() => patchTrimBuiltinMenu(patched), /恰好出现一次/);
});

test("switchTo：目标与前台视频同源时原地 seek 重播，不换缓冲、不走交叉淡化", (t) => {
  const sprite = pristine("sprite.js");
  if (!sprite) return skip(t);
  const { mkSprite, S } = makeSwitchTo(patchSeamlessReplay(sprite));
  const idleSrc = "bridge://x/" + encodeURIComponent("待机呼吸") + S.ANIMATION_EXT;

  const pet = mkSprite();
  pet.videoA.attrs.src = idleSrc;
  pet.switchTo("待机呼吸", true);

  assert.equal(pet.videoA.currentTime, 0, "前台视频应 seek 回 0");
  assert.ok(pet.videoA.calls.includes("play"), "前台视频应继续播放");
  assert.equal(pet.videoB.attrs.src, undefined, "后台视频不应被重载");
  assert.equal(pet.videoA.listeners.loadeddata, undefined, "不应再挂换缓冲的 loadeddata 回调");
  assert.equal(pet.videoA.classList.contains("is-front"), false, "不应触碰 is-front（交叉淡化的开关）");
  assert.equal(pet.pending, null);
  assert.equal(pet.gen, 1, "作废仍在后台加载的旧目标");
  assert.equal(typeof pet.videoA.onended, "function", "once 语义保留：播完仍接回 handleEnded");

  pet.facing = "right";
  pet.switchTo("待机呼吸", true);
  assert.equal(pet.videoA.style.transform, "scaleX(-1)", "朝向要重新套到前台视频上");
});

test("switchTo：目标不同仍走原换缓冲流程；被顶掉的后台加载晚到后不再抢前台", (t) => {
  const sprite = pristine("sprite.js");
  if (!sprite) return skip(t);
  const { mkSprite, S } = makeSwitchTo(patchSeamlessReplay(sprite));
  const idleSrc = "bridge://x/" + encodeURIComponent("待机呼吸") + S.ANIMATION_EXT;
  const actionSrc = "bridge://x/" + encodeURIComponent("取出笔记本") + S.ANIMATION_EXT;

  // 前台在播待机，后台开始加载小动作（尚未 loadeddata）
  const pet = mkSprite();
  pet.videoA.attrs.src = idleSrc;
  pet.switchTo("取出笔记本", true);
  assert.equal(pet.videoB.attrs.src, actionSrc);
  assert.ok(pet.videoB.calls.includes("load"));
  assert.deepEqual(pet.pending, { anim: "取出笔记本", once: true, gen: 1 });

  // 加载完成前用户点了同一段待机 → 原地重播；随后小动作的 loadeddata 才晚到：必须被丢弃
  pet.switchTo("待机呼吸", true);
  assert.equal(pet.gen, 2);
  for (const fn of pet.videoB.listeners.loadeddata) fn();
  assert.equal(pet.front, 0, "晚到的加载不应换到前台");
  assert.equal(pet.videoB.classList.contains("is-front"), false);

  // 正常时序：加载完成即换缓冲（原行为不变）
  pet.switchTo("取出笔记本", true);
  for (const fn of pet.videoB.listeners.loadeddata.slice(1)) fn();
  assert.equal(pet.front, 1);
  assert.equal(pet.videoB.classList.contains("is-front"), true);
  assert.ok(pet.videoA.calls.includes("pause"), "换下去的那段应停播");
  assert.equal(pet.pending, null);
});
