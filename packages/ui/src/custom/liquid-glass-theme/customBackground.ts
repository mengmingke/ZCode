/**
 * 自定义背景：用户选一张图做液态玻璃下的壁纸。规格：docs/custom/liquid-glass-theme.md 的"自定义背景"。
 * 不依赖 React，纯函数可被 custom/tests 直接导入。
 *
 * 保真优先：不再做自适应压暗/对比度循环，尽量保留原图。只为塞进 localStorage 做适度缩放与高质量编码；
 * 聊天区的遮罩与模糊在样式里调小，让图片看得清。文字可读性靠玻璃表面自身的底色。
 */

/** localStorage 键，值是处理后的图片 data URL。 */
export const CUSTOM_BACKGROUND_STORAGE_KEY = "zcode-custom-background";
/** `<html>` 上的标记 class；壁纸只在它、`theme-liquid-glass` 与官方 `dark` 同时存在时显示。 */
export const CUSTOM_BACKGROUND_CLASS = "theme-custom-background";
/** `<html>` 上的自定义属性，样式表用它当背景图。 */
export const CUSTOM_BACKGROUND_PROPERTY = "--zcode-custom-background";

/** 壁纸效果（用户可调）：磨砂程度与亮度的存储键、CSS 变量、默认值与范围。 */
export const CUSTOM_BACKGROUND_BLUR_KEY = "zcode-custom-background-blur";
export const CUSTOM_BACKGROUND_BRIGHTNESS_KEY = "zcode-custom-background-brightness";
export const CUSTOM_BACKGROUND_BLUR_PROPERTY = "--zcode-custom-bg-blur";
export const CUSTOM_BACKGROUND_DIM_PROPERTY = "--zcode-custom-bg-dim";
export const BACKGROUND_BLUR_MIN = 0;
export const BACKGROUND_BLUR_MAX = 24;
export const BACKGROUND_BRIGHTNESS_MIN = 0.4;
export const BACKGROUND_BRIGHTNESS_MAX = 1;
export const DEFAULT_BACKGROUND_BLUR = 8;
export const DEFAULT_BACKGROUND_BRIGHTNESS = 0.85;

export interface BackgroundEffect {
  /** 聊天区磨砂模糊半径（px）。 */
  blur: number;
  /** 壁纸整体亮度（0.4–1），越小越暗。 */
  brightness: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 读出用户调过的磨砂与亮度；缺失或非法时回退默认。 */
export function readBackgroundEffect(
  storage: Pick<Storage, "getItem"> | undefined,
): BackgroundEffect {
  const read = (key: string, fallback: number, min: number, max: number) => {
    const item = storage?.getItem(key);
    if (item === null || item === undefined || item === "") return fallback;
    const raw = Number(item);
    return Number.isFinite(raw) ? clamp(raw, min, max) : fallback;
  };
  try {
    return {
      blur: read(
        CUSTOM_BACKGROUND_BLUR_KEY,
        DEFAULT_BACKGROUND_BLUR,
        BACKGROUND_BLUR_MIN,
        BACKGROUND_BLUR_MAX,
      ),
      brightness: read(
        CUSTOM_BACKGROUND_BRIGHTNESS_KEY,
        DEFAULT_BACKGROUND_BRIGHTNESS,
        BACKGROUND_BRIGHTNESS_MIN,
        BACKGROUND_BRIGHTNESS_MAX,
      ),
    };
  } catch {
    return { blur: DEFAULT_BACKGROUND_BLUR, brightness: DEFAULT_BACKGROUND_BRIGHTNESS };
  }
}

/** 把磨砂与亮度写成 `<html>` 上的 CSS 变量：模糊半径与压暗不透明度。 */
export function syncBackgroundEffect(root: RootTarget, effect: BackgroundEffect): void {
  const blur = clamp(effect.blur, BACKGROUND_BLUR_MIN, BACKGROUND_BLUR_MAX);
  const brightness = clamp(effect.brightness, BACKGROUND_BRIGHTNESS_MIN, BACKGROUND_BRIGHTNESS_MAX);
  root.style.setProperty(CUSTOM_BACKGROUND_BLUR_PROPERTY, `${blur}px`);
  root.style.setProperty(CUSTOM_BACKGROUND_DIM_PROPERTY, String(1 - brightness));
}

/** 持久化磨砂与亮度并同步 `<html>`。写存储失败时只对本窗口生效，不抛出。 */
export function writeBackgroundEffect(
  effect: BackgroundEffect,
  storage: Pick<Storage, "setItem"> | undefined,
  root: RootTarget,
): void {
  syncBackgroundEffect(root, effect);
  try {
    storage?.setItem(
      CUSTOM_BACKGROUND_BLUR_KEY,
      String(clamp(effect.blur, BACKGROUND_BLUR_MIN, BACKGROUND_BLUR_MAX)),
    );
    storage?.setItem(
      CUSTOM_BACKGROUND_BRIGHTNESS_KEY,
      String(clamp(effect.brightness, BACKGROUND_BRIGHTNESS_MIN, BACKGROUND_BRIGHTNESS_MAX)),
    );
  } catch {
    // 存储不可用：本次会话内仍然生效。
  }
}

// 值会被原样拼进 url("…")，所以只接受字符集固定的图片 data URL。
const DATA_URL_PATTERN = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/;

interface RootTarget {
  classList: { toggle(className: string, force?: boolean): void };
  style: { setProperty(name: string, value: string): void };
}

export function isCustomBackgroundDataUrl(value: unknown): value is string {
  return typeof value === "string" && DATA_URL_PATTERN.test(value);
}

/** 读取并校验存储里的壁纸；没有或格式不对时返回 undefined。 */
export function readCustomBackground(
  storage: Pick<Storage, "getItem"> | undefined,
): string | undefined {
  try {
    const value = storage?.getItem(CUSTOM_BACKGROUND_STORAGE_KEY);
    return isCustomBackgroundDataUrl(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** 让 `<html>` 的 class 与属性和壁纸一致。 */
export function syncCustomBackground(root: RootTarget, dataUrl: string | undefined): void {
  root.classList.toggle(CUSTOM_BACKGROUND_CLASS, dataUrl !== undefined);
  // 空字符串等于移除属性（CSSOM 的约定）。
  root.style.setProperty(
    CUSTOM_BACKGROUND_PROPERTY,
    dataUrl === undefined ? "" : `url("${dataUrl}")`,
  );
}

/** 写壁纸并同步 `<html>`。写存储失败时只对本窗口生效，不抛出。 */
export function writeCustomBackground(
  dataUrl: string | undefined,
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined,
  root: RootTarget,
): void {
  if (dataUrl !== undefined && !isCustomBackgroundDataUrl(dataUrl)) return;
  syncCustomBackground(root, dataUrl);
  try {
    if (dataUrl === undefined) storage?.removeItem(CUSTOM_BACKGROUND_STORAGE_KEY);
    else storage?.setItem(CUSTOM_BACKGROUND_STORAGE_KEY, dataUrl);
  } catch {
    // 存储不可用或配额已满：本次会话内仍然生效，重启后回到极光。
  }
}

/** data URL 的字符数上限；localStorage 的配额与别的键共用，留出余量。 */
export const MAX_DATA_URL_LENGTH = 2_500_000;
/** 编码质量：保真优先，取较高的 WebP 质量。 */
const ENCODE_QUALITY = 0.92;

/** 缩放后的画布尺寸：长边不超过 limit，不放大。 */
export function backgroundCanvasSize(
  width: number,
  height: number,
  limit: number,
): { width: number; height: number } {
  const scale = Math.min(1, limit / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const encodeAs = (canvas: HTMLCanvasElement, type: "image/webp" | "image/jpeg") =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, ENCODE_QUALITY));

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read encoded image"));
    reader.readAsDataURL(blob);
  });

/** 编成 WebP；不支持时退到 JPEG（画布已铺底色，没有透明）。 */
async function encodeCanvas(canvas: HTMLCanvasElement): Promise<Blob> {
  const webp = await encodeAs(canvas, "image/webp");
  const blob = webp?.type === "image/webp" ? webp : await encodeAs(canvas, "image/jpeg");
  if (!blob) throw new Error("Canvas encoding unavailable");
  return blob;
}

/** 缩放到长边 longEdge，铺一层底色（透明图片也有底），画出原图，不做压暗。 */
async function renderCustomBackground(bitmap: ImageBitmap, longEdge: number): Promise<string> {
  const { width, height } = backgroundCanvasSize(bitmap.width, bitmap.height, longEdge);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas 2d context unavailable");
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#17181c";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  return blobToDataUrl(await encodeCanvas(canvas));
}

/**
 * 把用户选的文件做成壁纸 data URL：缩放、铺底色、高质量编码，尽量保留原图。
 * 依次尝试长边 2560 和 1600，都超出大小上限时抛出。
 */
export async function createCustomBackground(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    let last: string | undefined;
    for (const longEdge of [2560, 1600]) {
      last = await renderCustomBackground(bitmap, longEdge);
      if (last.length <= MAX_DATA_URL_LENGTH) return last;
    }
    throw new Error(`Custom background too large: ${last?.length ?? 0} chars`);
  } finally {
    bitmap.close();
  }
}
