// 液态玻璃主题的回归检查。规则见 docs/custom/liquid-glass-theme.md。
// 运行：node --import tsx --test custom/tests/liquid-glass-theme.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  LIQUID_GLASS_CLASS,
  LIQUID_GLASS_STORAGE_KEY,
  isLiquidGlassActive,
  readLiquidGlassPreference,
  writeLiquidGlassPreference,
} from "../../packages/ui/src/custom/liquid-glass-theme/liquidGlassTheme.ts";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const css = read("packages/ui/src/custom/liquid-glass-theme/liquidGlassTheme.css");
const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");

const memoryStorage = (initial) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    dump: () => Object.fromEntries(map),
  };
};
const fakeRoot = () => {
  const classes = new Set();
  return {
    classList: { toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)) },
    has: (name) => classes.has(name),
  };
};

test('偏好：只有存储值恰为 "1" 才算打开，读不到存储时为关闭', () => {
  assert.equal(readLiquidGlassPreference(memoryStorage({ [LIQUID_GLASS_STORAGE_KEY]: "1" })), true);
  assert.equal(
    readLiquidGlassPreference(memoryStorage({ [LIQUID_GLASS_STORAGE_KEY]: "0" })),
    false,
  );
  assert.equal(readLiquidGlassPreference(memoryStorage({})), false);
  assert.equal(readLiquidGlassPreference(undefined), false);
  assert.equal(
    readLiquidGlassPreference({
      getItem: () => {
        throw new Error("blocked");
      },
    }),
    false,
  );
});

test("开关显示状态：偏好打开且主题解析为深色才为开", () => {
  assert.equal(isLiquidGlassActive(true, "dark"), true);
  assert.equal(isLiquidGlassActive(true, "light"), false);
  assert.equal(isLiquidGlassActive(false, "dark"), false);
});

test("写偏好：存储与 <html> 的 class 同步；存储不可用时只改当前窗口且不抛出", () => {
  const storage = memoryStorage({});
  const root = fakeRoot();
  writeLiquidGlassPreference(true, storage, root);
  assert.equal(storage.dump()[LIQUID_GLASS_STORAGE_KEY], "1");
  assert.equal(root.has(LIQUID_GLASS_CLASS), true);
  writeLiquidGlassPreference(false, storage, root);
  assert.equal(storage.dump()[LIQUID_GLASS_STORAGE_KEY], "0");
  assert.equal(root.has(LIQUID_GLASS_CLASS), false);

  const blockedRoot = fakeRoot();
  assert.doesNotThrow(() =>
    writeLiquidGlassPreference(
      true,
      {
        setItem: () => {
          throw new Error("blocked");
        },
      },
      blockedRoot,
    ),
  );
  assert.equal(blockedRoot.has(LIQUID_GLASS_CLASS), true);
});

test("首帧内联脚本里的存储键与 class 名和模块常量一致", () => {
  const main = read("packages/desktop/src/renderer/src/main.tsx");
  assert.ok(main.includes(`"${LIQUID_GLASS_STORAGE_KEY}"`), "main.tsx 的存储键与模块不一致");
  assert.ok(main.includes(`"${LIQUID_GLASS_CLASS}"`), "main.tsx 的 class 名与模块不一致");
});

test("样式只在 <html> 同时带 theme-liquid-glass 与 dark 时生效，并尊重减少透明度", () => {
  assert.match(cssWithoutComments, /@media \(prefers-reduced-transparency: no-preference\)/);
  const selectors = [...cssWithoutComments.matchAll(/([^{}]+)\{/g)]
    .map((match) => match[1].trim())
    .filter((selector) => !selector.startsWith("@media"));
  assert.ok(selectors.length >= 4);
  for (const selector of selectors) {
    assert.ok(selector.startsWith(`html.${LIQUID_GLASS_CLASS}.dark`), `越界的选择器：${selector}`);
  }
});

test("极光最亮处、卡片之上，次要文字对比度不低于 4.5:1", () => {
  const background = cssWithoutComments.match(/background:([\s\S]*?)!important;/)[1];
  const glows = [...background.matchAll(/rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)/g)].map((match) => [
    [Number(match[1]), Number(match[2]), Number(match[3])],
    Number(match[4]) / 100,
  ]);
  const bases = [...background.matchAll(/#([0-9a-f]{6})/gi)].map((match) => [
    parseInt(match[1].slice(0, 2), 16),
    parseInt(match[1].slice(2, 4), 16),
    parseInt(match[1].slice(4, 6), 16),
  ]);
  const cardAlpha =
    Number(cssWithoutComments.match(/--color-card: rgb\(255 255 255 \/ (\d+)%\)/)[1]) / 100;
  assert.equal(glows.length, 3);
  assert.equal(bases.length, 2);

  // Zai Dark 的前景（packages/ui/src/styles.css 的 .theme-zai-dark）：
  // --color-foreground 是 neutral-200（约 #e5e5e5），--color-foreground-subtle 是它的 60%。
  const foreground = [229, 229, 229];
  const subtleAlpha = 0.6;
  const linear = (channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  const over = (top, alpha, base) =>
    top.map((channel, index) => channel * alpha + base[index] * (1 - alpha));
  const contrast = (a, b) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };

  let worst = Infinity;
  for (const [glow, glowAlpha] of glows) {
    for (const base of bases) {
      const aurora = over(glow, glowAlpha, base);
      for (const surface of [aurora, over([255, 255, 255], cardAlpha, aurora)]) {
        worst = Math.min(worst, contrast(over(foreground, subtleAlpha, surface), surface));
      }
    }
  }
  assert.ok(worst >= 4.5, `次要文字最低对比度 ${worst.toFixed(2)} 低于 4.5，请调低极光强度`);
});

test("接缝在位：styles.css 引入样式，设置页在外观的主题行下方挂上开关", () => {
  assert.match(
    read("packages/ui/src/styles.css"),
    /@import "\.\/custom\/liquid-glass-theme\/liquidGlassTheme\.css";/,
  );
  const settings = read("packages/ui/src/settingsCodePreview.tsx");
  assert.match(
    settings,
    /ZCODE_CUSTOM_BUILD && <LiquidGlassThemeRow theme=\{theme\} setTheme=\{setTheme\} \/>/,
  );
});
