export interface CapsuleFxWeights {
  breathe: number;
  glow: number;
  shimmer: number;
  stars: number;
  electric: number;
  mixBoost: number;
  overload: number;
  pixelate: number;
  shake: number;
}

export interface CapsuleFxTargets {
  shell: HTMLElement;
  borderLayer: HTMLElement;
  content: HTMLElement;
  innerCanvas: HTMLCanvasElement;
  outerCanvas: HTMLCanvasElement;
}

export interface CapsuleFxController {
  setSpeed: (speed: number) => void;
  dispose: () => void;
}

interface StarParticle {
  x: number;
  y: number;
  r: number;
  vx: number;
  phase: number;
  hue: number;
}

interface ElectricStream {
  pos: number;
  lane: number;
  hueSlot: number;
  speedFactor: number;
}

interface OuterStaticArc {
  x0: number;
  y0: number;
  nx: number;
  ny: number;
  len: number;
  driftX: number;
  age: number;
  life: number;
  seed: number;
  hueSlot: number;
}

interface Point {
  x: number;
  y: number;
}

const OUTER_PAD_CSS_PX = 16;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** 按实时 tok/s 计算各特效通道的连续权重（0..1），确保跨速段圆滑渐变无跳变。 */
export function computeCapsuleFxWeights(speed: number): CapsuleFxWeights {
  const s = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  return {
    breathe: smoothstep(1, 12, s),
    glow: smoothstep(18, 44, s),
    shimmer: smoothstep(20, 42, s),
    stars: smoothstep(42, 66, s),
    electric: smoothstep(68, 90, s),
    mixBoost: smoothstep(92, 118, s),
    overload: smoothstep(118, 142, s),
    pixelate: smoothstep(185, 225, s),
    shake: smoothstep(285, 325, s),
  };
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function buildSharpSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  jaggedness: number,
  depth: number,
  seed: number,
): Point[] {
  let pts: Point[] = [
    { x: x0, y: y0 },
    { x: x1, y: y1 },
  ];
  let disp = jaggedness;
  for (let d = 0; d < depth; d++) {
    const next: Point[] = [pts[0]!];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const offset = (hash01(seed + d * 31.7 + i * 13.3) - 0.5) * 2 * disp;
      next.push({
        x: (a.x + b.x) * 0.5 + nx * offset,
        y: (a.y + b.y) * 0.5 + ny * offset,
      });
      next.push(b);
    }
    pts = next;
    disp *= 0.55;
  }
  return pts;
}

function buildFlowingBolt(headX: number, yLane: number, tailLen: number, h: number, seed: number) {
  const tailX = headX - tailLen;
  const headY = yLane * h + (hash01(seed + 1.1) - 0.5) * h * 0.16;
  const tailY = (0.5 + (yLane - 0.5) * 0.6) * h;
  const mainPts = buildSharpSegment(tailX, tailY, headX, headY, h * 0.19, 3, seed);
  const branches: Array<{ pts: Point[]; level: 0 | 1 | 2 }> = [{ pts: mainPts, level: 0 }];

  for (let s = 0; s < 3; s++) {
    const idx = Math.max(
      1,
      Math.min(mainPts.length - 2, Math.floor(mainPts.length * (0.32 + s * 0.24))),
    );
    const start = mainPts[idx]!;
    const dirY = (s % 2 === 0 ? 1 : -1) * (hash01(seed + s * 9.7) < 0.7 ? 1 : -1);
    const subLenX = tailLen * (0.24 + hash01(seed + s * 5.3) * 0.22);
    const subLenY = dirY * h * (0.22 + hash01(seed + s * 7.1) * 0.26);
    const ex = start.x + subLenX;
    const ey = Math.max(2, Math.min(h - 2, start.y + subLenY));
    const subPts = buildSharpSegment(start.x, start.y, ex, ey, h * 0.09, 2, seed + s * 17.3);
    branches.push({ pts: subPts, level: 1 });

    const twigCount = hash01(seed + s * 23.1) > 0.35 ? 2 : 1;
    for (let tw = 0; tw < twigCount; tw++) {
      const tIdx = Math.max(
        1,
        Math.min(subPts.length - 2, Math.floor(subPts.length * (0.4 + tw * 0.32))),
      );
      const tStart = subPts[tIdx]!;
      const tDirY = tw === 0 ? dirY : -dirY;
      const tex = tStart.x + subLenX * (0.35 + hash01(seed + s * 31 + tw * 7) * 0.25);
      const tey = Math.max(2, Math.min(h - 2, tStart.y + tDirY * h * 0.16));
      const twigPts = buildSharpSegment(
        tStart.x,
        tStart.y,
        tex,
        tey,
        h * 0.045,
        2,
        seed + s * 41 + tw * 13,
      );
      branches.push({ pts: twigPts, level: 2 });
    }
  }

  return { headX, headY, tailX, branches };
}

function createOuterStatic(ow: number, oh: number, pad: number): OuterStaticArc {
  const capW = Math.max(20, ow - pad * 2);
  const capH = Math.max(10, oh - pad * 2);
  const topOrBottom = Math.random() < 0.82;
  let x0: number;
  let y0: number;
  let nx: number;
  let ny: number;

  if (topOrBottom) {
    const isTop = Math.random() < 0.5;
    x0 = pad + capH * 0.5 + Math.random() * Math.max(4, capW - capH);
    y0 = isTop ? pad + 1 : pad + capH - 1;
    nx = (Math.random() - 0.5) * 0.6;
    ny = isTop ? -1 : 1;
  } else {
    const isLeft = Math.random() < 0.5;
    const angle = (Math.random() - 0.5) * Math.PI * 0.85;
    const r = capH * 0.5;
    const cx = isLeft ? pad + r : pad + capW - r;
    const cy = pad + r;
    const dir = isLeft ? -1 : 1;
    x0 = cx + dir * Math.cos(angle) * r;
    y0 = cy + Math.sin(angle) * r;
    nx = dir * Math.cos(angle);
    ny = Math.sin(angle);
  }

  return {
    x0,
    y0,
    nx,
    ny,
    len: 6 + Math.random() * 7,
    driftX: (8 + Math.random() * 14) * (Math.random() < 0.85 ? 1 : -1),
    age: 0,
    life: 0.38 + Math.random() * 0.42,
    seed: Math.random() * 500,
    hueSlot: Math.random(),
  };
}

function strokeSharpPolyline(ctx: CanvasRenderingContext2D, pts: Point[]): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i]!.x, pts[i]!.y);
  }
  ctx.stroke();
}

function isLightAppearance(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  if (root.classList.contains("dark")) return false;
  if (root.classList.contains("light")) return true;
  const theme = root.getAttribute("data-theme");
  if (theme === "light") return true;
  if (theme === "dark") return false;
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches
    ? true
    : false;
}

/**
 * 驱动模型状态栏胶囊的实时速率特效：
 * - 非运行或速率回落至 0 后自动停止 rAF，空闲零消耗。
 * - 遵守 prefers-reduced-motion，开启减弱动态效果时直接保持静态透明玻璃。
 */
export function createCapsuleFxController(targets: CapsuleFxTargets): CapsuleFxController {
  const ctx = targets.innerCanvas.getContext("2d");
  const oCtx = targets.outerCanvas.getContext("2d");

  const stars: StarParticle[] = Array.from({ length: 30 }, () => ({
    x: Math.random(),
    y: 0.14 + Math.random() * 0.72,
    r: 0.55 + Math.random() * 1.05,
    vx: 0.14 + Math.random() * 0.34,
    phase: Math.random() * Math.PI * 2,
    hue: Math.random(),
  }));

  const streams: ElectricStream[] = [
    { pos: 0.15, lane: 0.32, hueSlot: 0.15, speedFactor: 1.0 },
    { pos: 0.65, lane: 0.68, hueSlot: 0.62, speedFactor: 1.18 },
    { pos: 0.42, lane: 0.5, hueSlot: 0.85, speedFactor: 1.36 },
  ];

  const outerStatics: OuterStaticArc[] = [];
  let outerCooldown = 0;
  let shimmerPhase = Math.random();
  let borderPhase = Math.random() * 100;
  let targetSpeed = 0;
  let smoothSpeed = 0;
  let w = 0;
  let h = 0;
  let ow = 0;
  let oh = 0;
  let rafId: number | null = null;
  let lastTs = 0;
  let disposed = false;

  const clearVisuals = () => {
    targets.shell.style.boxShadow = "";
    targets.shell.style.borderRadius = "";
    targets.shell.style.transform = "";
    targets.borderLayer.style.opacity = "0";
    targets.content.style.textShadow = "";
    if (ctx && w > 0 && h > 0) ctx.clearRect(0, 0, w, h);
    if (oCtx && ow > 0 && oh > 0) oCtx.clearRect(0, 0, ow, oh);
    outerStatics.length = 0;
  };

  const syncCanvasSize = (): number => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = targets.innerCanvas.getBoundingClientRect();
    const nw = Math.max(1, Math.round(rect.width * dpr));
    const nh = Math.max(1, Math.round(rect.height * dpr));
    if (w !== nw || h !== nh) {
      w = nw;
      h = nh;
      targets.innerCanvas.width = nw;
      targets.innerCanvas.height = nh;
    }

    const oRect = targets.outerCanvas.getBoundingClientRect();
    const now = Math.max(1, Math.round(oRect.width * dpr));
    const noh = Math.max(1, Math.round(oRect.height * dpr));
    if (ow !== now || oh !== noh) {
      ow = now;
      oh = noh;
      targets.outerCanvas.width = now;
      targets.outerCanvas.height = noh;
    }
    return dpr;
  };

  const stopLoop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const tick = (now: number) => {
    rafId = null;
    if (disposed || !ctx || !oCtx) return;

    const dt = lastTs > 0 ? Math.min(0.05, (now - lastTs) / 1000) : 0.016;
    lastTs = now;
    const t = now / 1000;

    // 加速灵敏跟手，减速/停止时用更舒缓的阻尼，避免响应结束瞬间特效突兀熄灭。
    const damping = targetSpeed < smoothSpeed ? 1.9 : 5.5;
    smoothSpeed += (targetSpeed - smoothSpeed) * Math.min(1, dt * damping);
    if (Math.abs(targetSpeed - smoothSpeed) < 0.05) smoothSpeed = targetSpeed;

    if (smoothSpeed <= 0.05 && targetSpeed <= 0 && outerStatics.length === 0) {
      clearVisuals();
      return;
    }

    const wgt = computeCapsuleFxWeights(smoothSpeed);
    const isLight = isLightAppearance();
    const dpr = syncCanvasSize();

    ctx.clearRect(0, 0, w, h);
    oCtx.clearRect(0, 0, ow, oh);

    // 0. >200 tok/s 像素化圆角收缩 + >300 tok/s 高频微幅机械抖动
    if (wgt.pixelate > 0.01) {
      const radiusPx = 14 * (1 - wgt.pixelate) + 2 * wgt.pixelate;
      targets.shell.style.borderRadius = `${radiusPx.toFixed(1)}px`;
    } else {
      targets.shell.style.borderRadius = "";
    }

    if (wgt.shake > 0.01) {
      const amp = wgt.shake * 1.9;
      const sx = (Math.sin(t * 97.3) * 0.6 + Math.cos(t * 149.1) * 0.4) * amp;
      const sy = (Math.cos(t * 113.7) * 0.6 + Math.sin(t * 173.9) * 0.4) * amp * 0.72;
      const rot = Math.sin(t * 83.1) * wgt.shake * 0.45;
      targets.shell.style.transform = `translate3d(${sx.toFixed(2)}px, ${sy.toFixed(2)}px, 0) rotate(${rot.toFixed(2)}deg)`;
    } else {
      targets.shell.style.transform = "";
    }

    // 1. 外发光与流光描边
    const glowAlpha = wgt.glow * (isLight ? 0.32 : 0.48) + wgt.overload * 0.18;
    const pulse = 0.5 + 0.5 * Math.sin(t * (2.6 + wgt.overload * 3.0));
    const glowRadius = 10 + wgt.glow * 10 + wgt.overload * (8 + pulse * 6);

    if (glowAlpha > 0.01) {
      const c1 = `rgba(56, 189, 248, ${(glowAlpha * (1 - wgt.overload * 0.25)).toFixed(3)})`;
      const c2 = `rgba(168, 85, 247, ${((wgt.stars * 0.32 + wgt.mixBoost * 0.22 + wgt.overload * 0.2) * (isLight ? 0.7 : 1)).toFixed(3)})`;
      const c3 = `rgba(244, 114, 182, ${(wgt.overload * (isLight ? 0.32 : 0.48)).toFixed(3)})`;
      targets.shell.style.boxShadow = `0 0 ${glowRadius.toFixed(1)}px ${c1}, 0 0 ${(glowRadius * 0.65).toFixed(1)}px ${c2}, 0 0 ${(glowRadius * 0.45).toFixed(1)}px ${c3}`;
    } else {
      targets.shell.style.boxShadow = "";
    }

    const borderOpacity = Math.min(1, wgt.mixBoost * 0.72 + wgt.overload * 0.28);
    targets.borderLayer.style.opacity = borderOpacity.toFixed(3);
    if (borderOpacity > 0.01) {
      borderPhase = (borderPhase + dt * (45 + wgt.overload * 65)) % 300;
      targets.borderLayer.style.background =
        wgt.overload > 0.35
          ? "linear-gradient(90deg, #22d3ee, #818cf8, #f472b6, #fbbf24, #34d399, #22d3ee)"
          : "linear-gradient(90deg, rgba(34,211,238,0.85), rgba(168,85,247,0.88), rgba(56,189,248,0.85))";
      targets.borderLayer.style.backgroundSize = "300% 100%";
      targets.borderLayer.style.backgroundPosition = `${borderPhase.toFixed(1)}% 50%`;
    }

    const shadowStrength = wgt.electric * 0.55 + wgt.overload * 0.35;
    if (wgt.shake > 0.15) {
      const ca = (wgt.shake * 1.1).toFixed(2);
      targets.content.style.textShadow = `${ca}px 0 rgba(34,211,238,0.65), -${ca}px 0 rgba(244,114,182,0.65), 0 1px 4px rgba(0,0,0,0.75)`;
    } else if (shadowStrength > 0.02) {
      targets.content.style.textShadow = isLight
        ? `0 0 6px rgba(255,255,255,${(shadowStrength * 0.95).toFixed(2)})`
        : `0 1px 4px rgba(0,0,0,${(shadowStrength * 0.75).toFixed(2)})`;
    } else {
      targets.content.style.textShadow = "";
    }

    // 2. 低速呼吸闪动
    if (wgt.breathe > 0.01) {
      const breatheWave = 0.5 - 0.5 * Math.cos(t * (2.8 + wgt.overload * 2.6));
      const alpha = wgt.breathe * breatheWave * (isLight ? 0.14 : 0.18);
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 2, w * 0.5, h * 0.5, w * 0.55);
      grad.addColorStop(
        0,
        wgt.overload > 0.4
          ? `rgba(244, 114, 182, ${(alpha * 0.9).toFixed(3)})`
          : `rgba(56, 189, 248, ${alpha.toFixed(3)})`,
      );
      grad.addColorStop(1, "rgba(56, 189, 248, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // 3. 丝滑流光
    if (wgt.shimmer > 0.01) {
      const flowSpeed = 0.36 + wgt.stars * 0.25 + wgt.electric * 0.35 + wgt.overload * 0.55;
      shimmerPhase = (shimmerPhase + dt * flowSpeed) % 1;
      const cx = (shimmerPhase * 1.6 - 0.3) * w;
      const bandW = w * 0.34;
      const grad = ctx.createLinearGradient(cx - bandW, 0, cx + bandW, h * 0.35);
      const a = wgt.shimmer * (isLight ? 0.24 : 0.32);
      grad.addColorStop(0, "rgba(255,255,255,0)");
      grad.addColorStop(0.35, `rgba(56, 189, 248, ${(a * 0.65).toFixed(3)})`);
      grad.addColorStop(
        0.5,
        wgt.overload > 0.3
          ? `rgba(255, 245, 250, ${(a * 1.25).toFixed(3)})`
          : `rgba(224, 242, 254, ${(a * 1.1).toFixed(3)})`,
      );
      grad.addColorStop(
        0.65,
        wgt.stars > 0.2
          ? `rgba(192, 132, 252, ${(a * 0.72).toFixed(3)})`
          : `rgba(56, 189, 248, ${(a * 0.65).toFixed(3)})`,
      );
      grad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // 4. 流动星光粒子
    if (wgt.stars > 0.01) {
      const count = Math.max(
        4,
        Math.round(6 + wgt.stars * 12 + wgt.mixBoost * 6 + wgt.overload * 6),
      );
      const speedMul = 0.42 + wgt.stars * 0.22 + wgt.mixBoost * 0.55 + wgt.overload * 0.65;

      for (let i = 0; i < count; i++) {
        const s = stars[i]!;
        s.x += s.vx * speedMul * dt;
        if (s.x > 1.06) {
          s.x = -0.06;
          s.y = 0.14 + Math.random() * 0.72;
        }
        const px = s.x * w;
        const py = s.y * h;
        const twinkle =
          (0.35 + 0.65 * Math.abs(Math.sin(t * (2.6 + s.hue * 3) + s.phase))) * wgt.stars;

        let rgb: string;
        if (wgt.overload > 0.4) {
          rgb = s.hue < 0.33 ? "251,191,36" : s.hue < 0.66 ? "244,114,182" : "56,189,248";
        } else if (wgt.mixBoost > 0.3) {
          rgb = s.hue < 0.5 ? "192,132,252" : "125,211,252";
        } else {
          rgb = isLight ? "79,70,229" : "224,231,255";
        }

        const tailLen = (6 + wgt.mixBoost * 7 + wgt.overload * 6) * dpr;
        const grad = ctx.createLinearGradient(px - tailLen, py, px, py);
        grad.addColorStop(0, `rgba(${rgb},0)`);
        grad.addColorStop(1, `rgba(${rgb},${(twinkle * 0.85).toFixed(3)})`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(0.8, s.r * 0.85 * dpr);
        ctx.beginPath();
        ctx.moveTo(px - tailLen, py);
        ctx.lineTo(px, py);
        ctx.stroke();

        ctx.fillStyle = `rgba(${rgb},${twinkle.toFixed(3)})`;
        if (wgt.pixelate > 0.35) {
          const sz = Math.max(2, Math.round(s.r * 2.2 * dpr));
          ctx.fillRect(Math.round(px / sz) * sz, Math.round(py / sz) * sz, sz, sz);
        } else {
          ctx.beginPath();
          ctx.arc(px, py, s.r * 0.9 * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 5. 管内流动特斯拉分裂电弧 + 6. 胶囊外围隐约小静电
    if (wgt.electric > 0.01) {
      const activeStreams = wgt.overload > 0.4 ? 3 : wgt.mixBoost > 0.35 ? 2 : 1;
      const baseFlow = 0.58 + wgt.mixBoost * 0.38 + wgt.overload * 0.52;
      const morphStep = Math.floor(t * (18 + wgt.overload * 10));

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "miter";
      ctx.globalCompositeOperation = isLight ? "source-over" : "lighter";

      for (let sIdx = 0; sIdx < activeStreams; sIdx++) {
        const st = streams[sIdx]!;
        st.pos += dt * baseFlow * st.speedFactor;
        if (st.pos > 1.38) {
          st.pos = -0.18;
          st.lane = 0.24 + Math.random() * 0.52;
        }

        const headX = st.pos * w;
        const tailLen = w * (0.28 + wgt.overload * 0.12);
        const edgeFade = smoothstep(-0.15, 0.12, st.pos) * (1 - smoothstep(1.02, 1.36, st.pos));
        const streamGain =
          sIdx === 0 ? 1 : sIdx === 1 ? Math.max(0.4, wgt.mixBoost) : wgt.overload;
        const env = edgeFade * streamGain * wgt.electric;
        if (env <= 0.02) continue;

        const seed = morphStep * 1.7 + sIdx * 53.1;
        const bolt = buildFlowingBolt(headX, st.lane, tailLen, h, seed);

        const isPink = wgt.overload > 0.4 && st.hueSlot > 0.7;
        const isViolet = wgt.mixBoost > 0.35 && st.hueSlot > 0.45 && !isPink;
        const glowRgb = isPink
          ? "244,114,182"
          : isViolet
            ? "167,139,250"
            : isLight
              ? "2,132,199"
              : "56,189,248";

        const outerGrad = ctx.createLinearGradient(bolt.tailX, 0, bolt.headX + 8 * dpr, 0);
        outerGrad.addColorStop(0, `rgba(${glowRgb},0)`);
        outerGrad.addColorStop(0.45, `rgba(${glowRgb},${(env * 0.55).toFixed(3)})`);
        outerGrad.addColorStop(1, `rgba(${glowRgb},${(env * 0.92).toFixed(3)})`);

        const coreGrad = ctx.createLinearGradient(bolt.tailX, 0, bolt.headX + 8 * dpr, 0);
        coreGrad.addColorStop(0, "rgba(240,249,255,0)");
        coreGrad.addColorStop(0.5, `rgba(240,249,255,${(env * 0.65).toFixed(3)})`);
        coreGrad.addColorStop(1, `rgba(255,255,255,${(env * 0.98).toFixed(3)})`);

        for (const br of bolt.branches) {
          const levelScale = br.level === 0 ? 1 : br.level === 1 ? 0.68 : 0.42;
          ctx.globalAlpha = levelScale;

          ctx.strokeStyle = outerGrad;
          ctx.lineWidth = (br.level === 0 ? 2.2 : br.level === 1 ? 1.25 : 0.7) * dpr;
          ctx.shadowColor = `rgba(${glowRgb},${(env * 0.85).toFixed(3)})`;
          ctx.shadowBlur = (br.level === 0 ? 7 : 3.5) * dpr;
          strokeSharpPolyline(ctx, br.pts);

          ctx.strokeStyle = coreGrad;
          ctx.lineWidth = (br.level === 0 ? 0.8 : br.level === 1 ? 0.45 : 0.28) * dpr;
          ctx.shadowBlur = 0;
          strokeSharpPolyline(ctx, br.pts);
        }

        ctx.globalAlpha = 1;
        const coronaR = (5 + wgt.overload * 2) * dpr;
        const cGrad = ctx.createRadialGradient(
          bolt.headX,
          bolt.headY,
          0,
          bolt.headX,
          bolt.headY,
          coronaR,
        );
        cGrad.addColorStop(0, `rgba(255,255,255,${(env * 0.95).toFixed(3)})`);
        cGrad.addColorStop(0.45, `rgba(${glowRgb},${(env * 0.6).toFixed(3)})`);
        cGrad.addColorStop(1, `rgba(${glowRgb},0)`);
        ctx.fillStyle = cGrad;
        ctx.beginPath();
        ctx.arc(bolt.headX, bolt.headY, coronaR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      const pad = OUTER_PAD_CSS_PX * dpr;
      const maxOuter = Math.max(
        1,
        Math.round(1 + wgt.electric * 1.5 + wgt.mixBoost * 2 + wgt.overload * 2.5),
      );
      outerCooldown -= dt;
      if (outerStatics.length < maxOuter && outerCooldown <= 0) {
        outerStatics.push(createOuterStatic(ow, oh, pad));
        outerCooldown =
          (0.28 - wgt.mixBoost * 0.1 - wgt.overload * 0.08) * (0.7 + Math.random() * 0.6);
      }
    }

    // 6. 胶囊外围隐约小静电：停止生成后仍让已存在电弧自然走完生命周期淡出，不硬清空。
    if (outerStatics.length > 0) {
      const pad = OUTER_PAD_CSS_PX * dpr;
      oCtx.save();
      oCtx.lineCap = "round";
      oCtx.lineJoin = "miter";
      oCtx.globalCompositeOperation = isLight ? "source-over" : "lighter";
      const outerMorph = Math.floor(t * 14);
      const electricFloor = Math.max(wgt.electric, 0.25);

      for (let i = outerStatics.length - 1; i >= 0; i--) {
        const st = outerStatics[i]!;
        st.age += dt;
        st.x0 += st.driftX * dpr * dt;
        if (st.age >= st.life || st.x0 < pad * 0.7 || st.x0 > ow - pad * 0.7) {
          outerStatics.splice(i, 1);
          continue;
        }

        const p = st.age / st.life;
        const softEnv = Math.sin(p * Math.PI) * electricFloor * (isLight ? 0.46 : 0.56);
        if (softEnv <= 0.02) continue;

        const len = st.len * dpr * (0.85 + wgt.overload * 0.28);
        const ex = st.x0 + st.nx * len + st.driftX * 0.18 * dpr;
        const ey = st.y0 + st.ny * len;
        const pts = buildSharpSegment(
          st.x0,
          st.y0,
          ex,
          ey,
          3.2 * dpr,
          2,
          st.seed + outerMorph * 0.9,
        );

        const isPink = wgt.overload > 0.45 && st.hueSlot > 0.66;
        const isViolet = wgt.mixBoost > 0.35 && st.hueSlot > 0.45 && !isPink;
        const rgb = isPink
          ? "244,114,182"
          : isViolet
            ? "167,139,250"
            : isLight
              ? "2,132,199"
              : "56,189,248";

        oCtx.strokeStyle = `rgba(${rgb},${(softEnv * 0.68).toFixed(3)})`;
        oCtx.lineWidth = 1.2 * dpr;
        oCtx.shadowColor = `rgba(${rgb},${(softEnv * 0.75).toFixed(3)})`;
        oCtx.shadowBlur = 4 * dpr;
        strokeSharpPolyline(oCtx, pts);

        oCtx.strokeStyle = `rgba(240,249,255,${(softEnv * 0.72).toFixed(3)})`;
        oCtx.lineWidth = 0.45 * dpr;
        oCtx.shadowBlur = 0;
        strokeSharpPolyline(oCtx, pts);

        if (pts.length >= 3) {
          const mid = pts[Math.floor(pts.length * 0.55)]!;
          const bAngle = Math.atan2(ey - st.y0, ex - st.x0) + (st.hueSlot > 0.5 ? 0.65 : -0.65);
          const bLen = len * 0.45;
          const bPts = buildSharpSegment(
            mid.x,
            mid.y,
            mid.x + Math.cos(bAngle) * bLen,
            mid.y + Math.sin(bAngle) * bLen,
            1.6 * dpr,
            1,
            st.seed + outerMorph * 1.3 + 7,
          );
          oCtx.strokeStyle = `rgba(${rgb},${(softEnv * 0.52).toFixed(3)})`;
          oCtx.lineWidth = 0.65 * dpr;
          strokeSharpPolyline(oCtx, bPts);
        }
      }
      oCtx.restore();
    }

    // 7. >200 tok/s 像素化晶格马赛克流（覆盖在管内特效之上，文字之下）
    if (wgt.pixelate > 0.01) {
      const cell = Math.max(4, Math.round(5 * dpr));
      const cols = Math.ceil(w / cell);
      const rows = Math.ceil(h / cell);
      const step = Math.floor(t * (12 + wgt.shake * 14));
      const palette = ["34,211,238", "129,140,248", "244,114,182", "251,191,36", "52,211,153"];

      ctx.save();
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const v = hash01((c - step) * 3.17 + r * 17.93);
          if (v > 0.76 - wgt.shake * 0.08) {
            const color =
              palette[Math.floor(hash01(c * 7.1 + r * 13.7 + step * 0.3) * palette.length)]!;
            const a = ((v - 0.7) / 0.3) * wgt.pixelate * (isLight ? 0.28 : 0.36);
            ctx.fillStyle = `rgba(${color},${a.toFixed(3)})`;
            ctx.fillRect(c * cell, r * cell, cell - 1, cell - 1);
          }
        }
      }
      ctx.restore();
    }

    rafId = requestAnimationFrame(tick);
  };

  const ensureRunning = () => {
    if (disposed || rafId !== null) return;
    if (typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      clearVisuals();
      return;
    }
    lastTs = 0;
    rafId = requestAnimationFrame(tick);
  };

  return {
    setSpeed(speed: number) {
      targetSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 0;
      if (targetSpeed > 0 || smoothSpeed > 0.05) {
        ensureRunning();
      } else {
        clearVisuals();
      }
    },
    dispose() {
      disposed = true;
      stopLoop();
      clearVisuals();
    },
  };
}
