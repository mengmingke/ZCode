/**
 * 液态玻璃的流动极光：一块按屏幕分辨率绘制的画布，垫在玻璃表面之下。
 * 规格：docs/custom/liquid-glass-theme.md「流动极光」。不依赖 React。
 *
 * 目标是接近北极夜空里的极光：深色星野上一片弥漫的发光帘幕，下缘偏亮、向上渐淡，
 * 绿为主、青过渡、顶部带紫，帘幕里有竖直的光 ray 缓慢闪动，整体缓慢漂移。
 * 用「竖直色谱条 + 逐列亮度噪声」画帘幕，叠加星野，按 devicePixelRatio 绘制。
 */
import { LIQUID_GLASS_CLASS } from "./liquidGlassTheme.js";
import { CUSTOM_BACKGROUND_CLASS } from "./customBackground.js";

/** 一层极光帘幕的参数。base/height/amp 都是相对画布高度的比例。 */
export interface AuroraLayer {
  /** 帘幕下缘的基准高度（比例）。 */
  base: number;
  /** 帘幕向上延伸的高度（比例）。 */
  height: number;
  /** 下缘波动幅度（比例）。 */
  amp: number;
  /** 下缘波动的横向波数与漂移速度。 */
  waveFreq: number;
  drift: number;
  /** 竖直光 ray 的横向波数与闪动速度。 */
  rayFreq: number;
  raySpeed: number;
  /** 峰值不透明度。 */
  alpha: number;
  seed: number;
}

export const AURORA_LAYERS: readonly AuroraLayer[] = [
  {
    base: 0.66,
    height: 0.52,
    amp: 0.05,
    waveFreq: 2.2,
    drift: 0.05,
    rayFreq: 46,
    raySpeed: 0.13,
    alpha: 0.5,
    seed: 1,
  },
  {
    base: 0.58,
    height: 0.46,
    amp: 0.07,
    waveFreq: 1.7,
    drift: -0.04,
    rayFreq: 32,
    raySpeed: -0.1,
    alpha: 0.32,
    seed: 7,
  },
  {
    base: 0.48,
    height: 0.42,
    amp: 0.045,
    waveFreq: 2.8,
    drift: 0.03,
    rayFreq: 26,
    raySpeed: 0.08,
    alpha: 0.22,
    seed: 13,
  },
];

/** 平滑的一维噪声（正弦叠加），范围约 [-1, 1]。纯函数，供回归检查。 */
export function auroraNoise(x: number, seed = 0): number {
  return (
    Math.sin(x + seed * 1.7) * 0.5 +
    Math.sin(x * 2.3 + seed * 3.1) * 0.3 +
    Math.sin(x * 4.7 + seed * 5.3) * 0.2
  );
}

/** 某层帘幕在横向比例 nx、时刻 t（秒）处的下缘高度（比例）。纯函数。 */
export function auroraBaseline(nx: number, t: number, layer: AuroraLayer): number {
  return (
    layer.base +
    layer.amp * auroraNoise(nx * layer.waveFreq + t * layer.drift, layer.seed) +
    layer.amp * 0.5 * auroraNoise(nx * layer.waveFreq * 2.1 - t * layer.drift * 1.6, layer.seed + 9)
  );
}

/** 竖直光 ray 的亮度系数（约 0.45–1），让帘幕里有闪动的光束。纯函数。 */
export function auroraRay(nx: number, t: number, layer: AuroraLayer): number {
  return 0.725 + 0.275 * auroraNoise(nx * layer.rayFreq + t * layer.raySpeed, layer.seed + 3);
}

/** 极光可见的条件：玻璃开、深色、无壁纸。减弱动效时画一帧静态，不循环。 */
export function auroraVisible(root: { classList: { contains(c: string): boolean } }): boolean {
  return (
    root.classList.contains(LIQUID_GLASS_CLASS) &&
    root.classList.contains("dark") &&
    !root.classList.contains(CUSTOM_BACKGROUND_CLASS)
  );
}

const BUFFER_SCALE = 0.5;
const MAX_DPR = 2;
const COLUMN_WIDTH = 3;
const FRAME_INTERVAL_MS = 1000 / 30;

/** 竖直色谱条：顶部紫、中段青、下缘亮绿，再淡出。1×256，绘制时按需缩放。 */
function buildAuroraStrip(doc: Document): HTMLCanvasElement {
  const strip = doc.createElement("canvas");
  strip.width = 1;
  strip.height = 256;
  const sctx = strip.getContext("2d")!;
  const g = sctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, "rgba(150,90,230,0)");
  g.addColorStop(0.18, "rgba(150,95,235,0.2)");
  g.addColorStop(0.42, "rgba(70,175,195,0.45)");
  g.addColorStop(0.68, "rgba(60,220,150,0.8)");
  g.addColorStop(0.86, "rgba(125,255,178,0.95)");
  g.addColorStop(1, "rgba(90,240,160,0)");
  sctx.fillStyle = g;
  sctx.fillRect(0, 0, 1, 256);
  return strip;
}

/** 确定性随机数，保证星野每次重绘一致。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildStarfield(doc: Document, w: number, h: number): HTMLCanvasElement {
  const stars = doc.createElement("canvas");
  stars.width = w;
  stars.height = h;
  const sctx = stars.getContext("2d")!;
  const rand = mulberry32(20261201);
  const count = Math.round((w * h) / 5200);
  for (let i = 0; i < count; i += 1) {
    const x = rand() * w;
    const y = rand() * h;
    const radius = 0.3 + rand() * 1.1;
    const alpha = 0.15 + rand() * 0.7;
    sctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
    sctx.beginPath();
    sctx.arc(x, y, radius, 0, Math.PI * 2);
    sctx.fill();
  }
  return stars;
}

/**
 * 挂载极光画布并随状态启停。返回清理函数。
 * 只在 auroraVisible 且未减弱动效、页面可见时跑 rAF；其余情况隐藏或画静态帧。
 */
export function mountAurora(target: Window): () => void {
  const doc = target.document;
  const root = doc.documentElement;
  // 精简环境（如回归检查的替身 window）没有画布/观察器，极光不挂载，底色仍在。
  if (
    typeof doc.createElement !== "function" ||
    !doc.body ||
    typeof MutationObserver !== "function" ||
    typeof target.matchMedia !== "function"
  ) {
    return () => {};
  }
  const canvas = doc.createElement("canvas");
  canvas.className = "zcode-aurora";
  canvas.setAttribute("aria-hidden", "true");
  doc.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  const buffer = doc.createElement("canvas");
  const bctx = buffer.getContext("2d");
  const strip = buildAuroraStrip(doc);
  const motion = target.matchMedia("(prefers-reduced-motion: reduce)");
  const transparency = target.matchMedia("(prefers-reduced-transparency: reduce)");

  let width = 0;
  let height = 0;
  let starfield: HTMLCanvasElement | null = null;
  let raf = 0;
  let looping = false;
  let disposed = false;
  let lastFrame = 0;
  const start = target.performance.now();

  const resize = () => {
    const dpr = Math.min(MAX_DPR, target.devicePixelRatio || 1);
    width = target.innerWidth;
    height = target.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    buffer.width = Math.max(1, Math.round(width * BUFFER_SCALE));
    buffer.height = Math.max(1, Math.round(height * BUFFER_SCALE));
    starfield = buildStarfield(doc, buffer.width, buffer.height);
  };

  const draw = (t: number) => {
    if (!ctx || !bctx || width === 0 || !starfield) return;
    const bw = buffer.width;
    const bh = buffer.height;
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, bw, bh);
    bctx.globalCompositeOperation = "lighter";
    for (const layer of AURORA_LAYERS) {
      const stripH = bh * layer.height;
      for (let x = 0; x < bw; x += COLUMN_WIDTH) {
        const nx = x / bw;
        const baseline = auroraBaseline(nx, t, layer) * bh;
        bctx.globalAlpha = layer.alpha * auroraRay(nx, t, layer);
        bctx.drawImage(strip, x, baseline - stripH, COLUMN_WIDTH + 0.5, stripH);
      }
    }
    bctx.globalAlpha = 1;

    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 0.85 + 0.15 * Math.sin(t * 0.4);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(starfield, 0, 0, width, height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(buffer, 0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";
  };

  const frame = (now: number) => {
    raf = target.requestAnimationFrame(frame);
    if (now - lastFrame < FRAME_INTERVAL_MS) return;
    lastFrame = now;
    draw((now - start) / 1000);
  };

  const update = () => {
    if (disposed) return;
    const visible = auroraVisible(root) && !transparency.matches;
    canvas.style.display = visible ? "" : "none";
    const animate = visible && !motion.matches && !doc.hidden;
    if (animate && !looping) {
      looping = true;
      resize();
      raf = target.requestAnimationFrame(frame);
    } else if (!animate && looping) {
      looping = false;
      target.cancelAnimationFrame(raf);
    }
    if (visible && !animate) {
      resize();
      draw(0);
    }
  };

  const onResize = () => {
    if (auroraVisible(root)) {
      resize();
      if (!looping) draw(0);
    }
  };

  const observer = new MutationObserver(update);
  observer.observe(root, { attributes: true, attributeFilter: ["class"] });
  motion.addEventListener("change", update);
  transparency.addEventListener("change", update);
  doc.addEventListener("visibilitychange", update);
  target.addEventListener("resize", onResize);
  resize();
  update();

  return () => {
    disposed = true;
    looping = false;
    target.cancelAnimationFrame(raf);
    observer.disconnect();
    motion.removeEventListener("change", update);
    transparency.removeEventListener("change", update);
    doc.removeEventListener("visibilitychange", update);
    target.removeEventListener("resize", onResize);
    canvas.remove();
  };
}
