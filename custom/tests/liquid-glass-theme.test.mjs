// 液态玻璃主题的回归检查。规则见 docs/custom/liquid-glass-theme.md。
// 运行：node --import tsx --test custom/tests/liquid-glass-theme.test.mjs
import assert from "node:assert/strict";
import { initializeLiquidGlassTheme } from "../../packages/ui/src/custom/liquid-glass-theme/initializeLiquidGlassTheme.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  AURORA_LAYERS,
  auroraBaseline,
  auroraNoise,
  auroraRay,
  auroraVisible,
} from "../../packages/ui/src/custom/liquid-glass-theme/aurora.ts";
import {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_BRIGHTNESS_MIN,
  CUSTOM_BACKGROUND_BLUR_KEY,
  CUSTOM_BACKGROUND_BLUR_PROPERTY,
  CUSTOM_BACKGROUND_BRIGHTNESS_KEY,
  CUSTOM_BACKGROUND_CLASS,
  CUSTOM_BACKGROUND_DIM_PROPERTY,
  CUSTOM_BACKGROUND_PROPERTY,
  CUSTOM_BACKGROUND_STORAGE_KEY,
  DEFAULT_BACKGROUND_BLUR,
  DEFAULT_BACKGROUND_BRIGHTNESS,
  backgroundCanvasSize,
  isCustomBackgroundDataUrl,
  readBackgroundEffect,
  readCustomBackground,
  writeBackgroundEffect,
  writeCustomBackground,
} from "../../packages/ui/src/custom/liquid-glass-theme/customBackground.ts";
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
const rulesOf = (source) =>
  [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [
    selector.trim().replace(/\s+/g, " "),
    body,
  ]);

const memoryStorage = (initial) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
    dump: () => Object.fromEntries(map),
  };
};
const fakeRoot = () => {
  const classes = new Set();
  const properties = {};
  return {
    classList: {
      toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    has: (name) => classes.has(name),
    style: { setProperty: (name, value) => (properties[name] = value) },
    properties,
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

const WEBP_DATA_URL =
  "data:image/webp;base64,UklGRgAAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAQAcJaQAA3AA/v89WAAAAA==";

test("自定义背景：只接受字符集固定的图片 data URL", () => {
  assert.equal(isCustomBackgroundDataUrl(WEBP_DATA_URL), true);
  assert.equal(isCustomBackgroundDataUrl("data:image/png;base64,iVBORw0KGgo="), true);
  // 值会被原样拼进 url("…")，带引号、括号或不是图片的都不能放进去。
  for (const bad of [
    "",
    "https://example.com/a.png",
    "data:text/html;base64,PGI+",
    'data:image/png;base64,ab"cd',
    "data:image/png;base64,a)b",
    "data:image/svg+xml,<svg onload=alert(1)>",
    null,
    42,
  ]) {
    assert.equal(isCustomBackgroundDataUrl(bad), false, String(bad));
  }
});

test("自定义背景：写入时存储、<html> 的 class 与属性一起变，恢复默认一起清", () => {
  const storage = memoryStorage({});
  const root = fakeRoot();
  writeCustomBackground(WEBP_DATA_URL, storage, root);
  assert.equal(storage.dump()[CUSTOM_BACKGROUND_STORAGE_KEY], WEBP_DATA_URL);
  assert.equal(root.has(CUSTOM_BACKGROUND_CLASS), true);
  assert.equal(root.properties[CUSTOM_BACKGROUND_PROPERTY], `url("${WEBP_DATA_URL}")`);

  writeCustomBackground(undefined, storage, root);
  assert.equal(CUSTOM_BACKGROUND_STORAGE_KEY in storage.dump(), false);
  assert.equal(root.has(CUSTOM_BACKGROUND_CLASS), false);
  assert.equal(root.properties[CUSTOM_BACKGROUND_PROPERTY], "");

  // 格式不对的值不写，免得把别的东西拼进样式。
  writeCustomBackground('data:image/png;base64,abc")', storage, root);
  assert.equal(CUSTOM_BACKGROUND_STORAGE_KEY in storage.dump(), false);
  assert.equal(root.has(CUSTOM_BACKGROUND_CLASS), false);

  // 写存储失败时只对本窗口生效，不抛出。
  const blockedRoot = fakeRoot();
  assert.doesNotThrow(() =>
    writeCustomBackground(
      WEBP_DATA_URL,
      {
        setItem: () => {
          throw new Error("blocked");
        },
      },
      blockedRoot,
    ),
  );
  assert.equal(blockedRoot.has(CUSTOM_BACKGROUND_CLASS), true);
});

test("自定义背景：读出存储里合法的壁纸，没有、格式不对或存储不可用时为空", () => {
  assert.equal(
    readCustomBackground(memoryStorage({ [CUSTOM_BACKGROUND_STORAGE_KEY]: WEBP_DATA_URL })),
    WEBP_DATA_URL,
  );
  assert.equal(readCustomBackground(memoryStorage({})), undefined);
  assert.equal(
    readCustomBackground(memoryStorage({ [CUSTOM_BACKGROUND_STORAGE_KEY]: "1" })),
    undefined,
  );
  assert.equal(
    readCustomBackground({
      getItem: () => {
        throw new Error("blocked");
      },
    }),
    undefined,
  );
});

test("缩放：长边不超过上限，小图不放大", () => {
  assert.deepEqual(backgroundCanvasSize(4000, 3000, 2560), { width: 2560, height: 1920 });
  assert.deepEqual(backgroundCanvasSize(1200, 900, 2560), { width: 1200, height: 900 });
  assert.deepEqual(backgroundCanvasSize(100, 5000, 2560), { width: 51, height: 2560 });
});

test("极光帘幕配置：多层、下缘/高度/幅度在合理范围、峰值不透明度适中", () => {
  assert.ok(AURORA_LAYERS.length >= 3);
  for (const layer of AURORA_LAYERS) {
    assert.ok(layer.base > 0 && layer.base < 1);
    assert.ok(layer.height > 0 && layer.height < 1);
    assert.ok(layer.amp > 0 && layer.amp < 0.2);
    assert.ok(layer.alpha > 0 && layer.alpha <= 0.6);
    assert.ok(layer.rayFreq > 10, "光 ray 波数太低就没有竖直光束感");
  }
});

test("极光噪声：有界、随输入连续变化（平滑不抽搐）", () => {
  let previous = auroraNoise(0, 1);
  // 正弦叠加的最大斜率约 0.5·1 + 0.3·2.3 + 0.2·4.7 ≈ 2.13，步长 0.1 时增量上界约 0.213。
  for (let x = 0; x <= 60; x += 0.1) {
    const value = auroraNoise(x, 1);
    assert.ok(Math.abs(value) <= 1 + 1e-9, "噪声超出 [-1,1]");
    assert.ok(Math.abs(value - previous) < 0.25, "相邻输入突变，不够平滑");
    previous = value;
  }
});

test("极光下缘：在基准附近波动、随时间连续漂移、横向不同位置不同", () => {
  for (const layer of AURORA_LAYERS) {
    const bound = layer.base + layer.amp * 1.5 + 1e-9;
    let previous = auroraBaseline(0.5, 0, layer);
    for (let t = 0; t <= 60; t += 1) {
      const value = auroraBaseline(0.5, t, layer);
      assert.ok(value > layer.base - layer.amp * 1.5 - 1e-9 && value < bound);
      assert.ok(Math.abs(value - previous) < 0.05, "下缘突变");
      previous = value;
    }
    assert.notEqual(
      auroraBaseline(0.1, 3, layer).toFixed(4),
      auroraBaseline(0.9, 3, layer).toFixed(4),
    );
  }
});

test("极光光 ray：亮度系数在约 0.45–1，横向有明暗条纹", () => {
  for (const layer of AURORA_LAYERS) {
    let min = Infinity;
    let max = -Infinity;
    for (let nx = 0; nx <= 1; nx += 0.01) {
      const value = auroraRay(nx, 2, layer);
      assert.ok(value >= 0.45 - 1e-9 && value <= 1 + 1e-9);
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    assert.ok(max - min > 0.3, "光 ray 没有明暗变化");
  }
});

test("极光可见性：玻璃开且深色且无壁纸才显示", () => {
  const root = fakeRoot();
  assert.equal(auroraVisible(root), false);
  root.classList.toggle(LIQUID_GLASS_CLASS, true);
  assert.equal(auroraVisible(root), false);
  root.classList.toggle("dark", true);
  assert.equal(auroraVisible(root), true);
  root.classList.toggle(CUSTOM_BACKGROUND_CLASS, true);
  assert.equal(auroraVisible(root), false);
});

test("自定义背景：样式只在液态玻璃生效时用壁纸取代极光，属性缺失时退回极光底色", () => {
  const rule = cssWithoutComments.match(
    /html\.theme-liquid-glass\.dark\.theme-custom-background\s*\{([^}]*)\}/,
  );
  assert.ok(rule, "没有自定义背景的规则");
  // 顶层可调压暗 + 壁纸图。
  assert.match(rule[1], /var\(--zcode-custom-bg-dim/);
  assert.match(rule[1], /var\(\s*--zcode-custom-background,\s*linear-gradient/);
  assert.match(rule[1], /background-size: cover !important/);
  assert.match(rule[1], /background-position: center !important/);
  assert.match(rule[1], /background-repeat: no-repeat !important/);
  // 与整组玻璃规则一样，受"减少透明度"的媒体查询约束。
  assert.ok(
    cssWithoutComments.indexOf("theme-custom-background") >
      cssWithoutComments.indexOf("@media (prefers-reduced-transparency: no-preference)"),
  );
});

test("初始化在渲染前应用偏好并同步其他窗口的更改", () => {
  const root = fakeRoot();
  const storage = memoryStorage({
    [LIQUID_GLASS_STORAGE_KEY]: "1",
    [CUSTOM_BACKGROUND_STORAGE_KEY]: WEBP_DATA_URL,
  });
  let change;
  initializeLiquidGlassTheme({
    document: { documentElement: root },
    localStorage: storage,
    addEventListener: (type, listener) => {
      assert.equal(type, "storage");
      change = listener;
    },
  });
  assert.ok(root.has(LIQUID_GLASS_CLASS));
  assert.ok(root.has(CUSTOM_BACKGROUND_CLASS));
  storage.removeItem(CUSTOM_BACKGROUND_STORAGE_KEY);
  change({ key: CUSTOM_BACKGROUND_STORAGE_KEY });
  assert.equal(root.has(CUSTOM_BACKGROUND_CLASS), false);
  assert.ok(root.has(LIQUID_GLASS_CLASS));
  storage.removeItem(LIQUID_GLASS_STORAGE_KEY);
  change({ key: null });
  assert.equal(root.has(LIQUID_GLASS_CLASS), false);
});

test("自定义背景与启动接缝在位", () => {
  const row = read("packages/ui/src/custom/liquid-glass-theme/LiquidGlassThemeRow.tsx");
  assert.ok(row.includes("<CustomBackgroundRow />"));
  const main = read("packages/desktop/src/renderer/src/main.tsx");
  assert.ok(main.includes("if (ZCODE_CUSTOM_BUILD) initializeLiquidGlassTheme();"));
  assert.ok(main.indexOf("initializeLiquidGlassTheme();") < main.indexOf("createRoot("));
});

test("样式作用域：玻璃规则都挂在 html.theme-liquid-glass.dark 下，极光画布单独定位", () => {
  assert.match(cssWithoutComments, /@media \(prefers-reduced-transparency: no-preference\)/);
  const selectors = [...cssWithoutComments.matchAll(/([^{}]+)\{/g)]
    .map((match) => match[1].trim())
    .filter((selector) => !selector.startsWith("@media"));
  assert.ok(selectors.length >= 4);
  for (const selector of selectors) {
    assert.ok(
      selector.startsWith(`html.${LIQUID_GLASS_CLASS}.dark`) || selector === "canvas.zcode-aurora",
      `越界的选择器：${selector}`,
    );
  }
});

test("极光画布与聊天区：画布固定垫底，对话区遮罩/模糊调小让背景看得清", () => {
  const rules = Object.fromEntries(rulesOf(cssWithoutComments));
  const canvas = rules["canvas.zcode-aurora"];
  assert.ok(canvas, "没有极光画布的定位规则");
  assert.match(canvas, /position: fixed/);
  assert.match(canvas, /inset: 0/);
  assert.match(canvas, /z-index: -1/);
  assert.match(canvas, /pointer-events: none/);
  // 不再有来回摆动的 CSS 光晕。
  assert.doesNotMatch(cssWithoutComments, /@keyframes aurora-/);
  assert.doesNotMatch(cssWithoutComments, /theme-liquid-glass\.dark::before/);

  const frame = rules["html.theme-liquid-glass.dark [data-workspace-conversation-frame]"];
  const alpha = Number(frame.match(/background-color: rgb\(18 19 23 \/ (\d+)%\)/)[1]);
  const blur = Number(frame.match(/backdrop-filter: blur\((\d+)px\)/)[1]);
  assert.ok(alpha <= 25, `对话区遮罩太暗：${alpha}%`);
  assert.ok(blur <= 12, `对话区模糊太重：${blur}px`);

  // 设了壁纸时更亮、更清晰。
  const wallpaperFrame =
    rules[
      "html.theme-liquid-glass.dark.theme-custom-background [data-workspace-conversation-frame]"
    ];
  const wallpaperAlpha = Number(
    wallpaperFrame.match(/background-color: rgb\(18 19 23 \/ (\d+)%\)/)[1],
  );
  assert.ok(wallpaperAlpha < alpha, "壁纸下对话区应更亮");
  // 壁纸下磨砂模糊由用户滑杆的 CSS 变量控制。
  assert.match(wallpaperFrame, /backdrop-filter: blur\(var\(--zcode-custom-bg-blur/);
});

test("壁纸效果：默认值、读出用户设置、非法回退、写入同步 CSS 变量并钳制范围", () => {
  // 未设置时用默认。
  assert.deepEqual(readBackgroundEffect(memoryStorage({})), {
    blur: DEFAULT_BACKGROUND_BLUR,
    brightness: DEFAULT_BACKGROUND_BRIGHTNESS,
  });
  // 读出用户调过的值。
  assert.deepEqual(
    readBackgroundEffect(
      memoryStorage({
        [CUSTOM_BACKGROUND_BLUR_KEY]: "16",
        [CUSTOM_BACKGROUND_BRIGHTNESS_KEY]: "0.6",
      }),
    ),
    { blur: 16, brightness: 0.6 },
  );
  //  blur 0 合法；非法/越界回退或钳制。
  assert.equal(readBackgroundEffect(memoryStorage({ [CUSTOM_BACKGROUND_BLUR_KEY]: "0" })).blur, 0);
  assert.equal(
    readBackgroundEffect(memoryStorage({ [CUSTOM_BACKGROUND_BLUR_KEY]: "abc" })).blur,
    DEFAULT_BACKGROUND_BLUR,
  );
  assert.equal(
    readBackgroundEffect(memoryStorage({ [CUSTOM_BACKGROUND_BLUR_KEY]: "999" })).blur,
    BACKGROUND_BLUR_MAX,
  );
  assert.equal(
    readBackgroundEffect(memoryStorage({ [CUSTOM_BACKGROUND_BRIGHTNESS_KEY]: "0.01" })).brightness,
    BACKGROUND_BRIGHTNESS_MIN,
  );

  // 写入：存储 + CSS 变量（模糊半径、压暗不透明度）。
  const storage = memoryStorage({});
  const root = fakeRoot();
  writeBackgroundEffect({ blur: 12, brightness: 0.7 }, storage, root);
  assert.equal(storage.dump()[CUSTOM_BACKGROUND_BLUR_KEY], "12");
  assert.equal(storage.dump()[CUSTOM_BACKGROUND_BRIGHTNESS_KEY], "0.7");
  assert.equal(root.properties[CUSTOM_BACKGROUND_BLUR_PROPERTY], "12px");
  assert.ok(Math.abs(Number(root.properties[CUSTOM_BACKGROUND_DIM_PROPERTY]) - 0.3) < 1e-9);
  // 越界写入被钳制。
  writeBackgroundEffect({ blur: 100, brightness: 2 }, storage, root);
  assert.equal(root.properties[CUSTOM_BACKGROUND_BLUR_PROPERTY], `${BACKGROUND_BLUR_MAX}px`);
  assert.equal(root.properties[CUSTOM_BACKGROUND_DIM_PROPERTY], "0");
});

test("popper 浮层：模糊挂在定位包裹层的 ::before 上，浮层根节点自身不带 backdrop-filter", () => {
  // Radix 的二级菜单渲染在一级菜单的 DOM 里，靠 position: fixed 浮出去。浮层根节点带 backdrop-filter
  // 会成为 fixed 后代的包含块，二级菜单就被一级菜单的 overflow 裁掉。规格见
  // docs/custom/liquid-glass-theme.md 的"二级菜单"一节。
  const bodyOf = (selector) => {
    const bodies = rulesOf(cssWithoutComments)
      .filter(([candidate]) => candidate === selector)
      .map(([, body]) => body);
    assert.equal(bodies.length, 1, `应恰好有一条规则：${selector}`);
    return bodies[0];
  };
  const layers = ":is(.bg-popover, .bg-menu, .bg-tooltip)";
  const wrapper = "html.theme-liquid-glass.dark [data-radix-popper-content-wrapper]";
  const beforeBody = bodyOf(`${wrapper}:has(> ${layers})::before`);
  const rootBody = bodyOf(`${wrapper} > ${layers}`);

  // 叶子：绝对定位铺满包裹层，画在最底层；不带 pointer-events，不参与命中。
  assert.match(beforeBody, /content: ""/);
  assert.match(beforeBody, /position: absolute/);
  assert.match(beforeBody, /inset: 0/);
  assert.match(beforeBody, /z-index: -1/);
  assert.match(beforeBody, /pointer-events: none/);
  assert.match(beforeBody, /-webkit-backdrop-filter: blur\(28px\) saturate\(150%\)/);
  assert.match(beforeBody, /(?:^|\s)backdrop-filter: blur\(28px\) saturate\(150%\)/);
  // 通用规则给这三个类的元素直接加了模糊，这一条必须把 popper 根节点上的关掉。
  assert.match(bodyOf(`html.theme-liquid-glass.dark ${layers}`), /backdrop-filter: blur\(/);
  assert.match(rootBody, /-webkit-backdrop-filter: none/);
  assert.match(rootBody, /(?:^|\s)backdrop-filter: none/);
});

test("接缝在位：样式入口保留，玻璃开关与壁纸从官方外观移到自定义页签", () => {
  assert.match(
    read("packages/ui/src/styles.css"),
    /@import "\.\/custom\/liquid-glass-theme\/liquidGlassTheme\.css";/,
  );
  assert.doesNotMatch(read("packages/ui/src/settingsCodePreview.tsx"), /LiquidGlassThemeRow/);
  assert.match(
    read("packages/ui/src/SettingsPage.tsx"),
    /ZCODE_CUSTOM_BUILD[\s\S]*<CustomSettingsSection\b/,
  );
  assert.match(
    read("packages/ui/src/custom/custom-settings/CustomSettingsSection.tsx"),
    /<LiquidGlassThemeRow\b/,
  );
});
