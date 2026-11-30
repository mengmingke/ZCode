import { useEffect, useRef, useState } from "react";
import type { Locale } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { SettingsRangeControl, SettingsRow } from "@/settings/SettingsPageParts.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_BLUR_MIN,
  BACKGROUND_BRIGHTNESS_MAX,
  BACKGROUND_BRIGHTNESS_MIN,
  CUSTOM_BACKGROUND_BLUR_KEY,
  CUSTOM_BACKGROUND_BRIGHTNESS_KEY,
  CUSTOM_BACKGROUND_STORAGE_KEY,
  createCustomBackground,
  readBackgroundEffect,
  readCustomBackground,
  writeBackgroundEffect,
  writeCustomBackground,
  type BackgroundEffect,
} from "./customBackground.js";

type MessageId =
  | "label"
  | "description"
  | "choose"
  | "replace"
  | "reset"
  | "processing"
  | "failed"
  | "frost"
  | "brightness";

// 自定义文案放模块内，按当前语言取值，不合并进官方语言文件（CUSTOM.md 第 5 节）。
const MESSAGES: Partial<Record<Locale, Record<MessageId, string>>> = {
  "zh-CN": {
    label: "背景图片",
    description: "液态玻璃下用作界面背景，尽量保留原图",
    choose: "选择图片…",
    replace: "更换图片…",
    reset: "恢复默认",
    processing: "处理中…",
    failed: "无法使用这张图片，请换一张试试",
    frost: "磨砂程度",
    brightness: "亮度",
  },
  "en-US": {
    label: "Background image",
    description: "Shown behind Liquid Glass, kept close to the original image",
    choose: "Choose image…",
    replace: "Change image…",
    reset: "Reset",
    processing: "Processing…",
    failed: "Couldn't use this image. Try another one",
    frost: "Frost",
    brightness: "Brightness",
  },
};

/** "背景图片"行：由 LiquidGlassThemeRow 渲染在液态玻璃开关下方。设了壁纸时再给出磨砂与亮度滑杆。 */
export function CustomBackgroundRow() {
  const { locale } = useZCodeIntl();
  const messages = MESSAGES[locale] ?? MESSAGES["en-US"]!;
  const inputRef = useRef<HTMLInputElement>(null);
  // 每次选图递增；只有最后一次的结果才会写入。
  const requestRef = useRef(0);
  const [background, setBackground] = useState(() => readCustomBackground(window.localStorage));
  const [effect, setEffect] = useState<BackgroundEffect>(() =>
    readBackgroundEffect(window.localStorage),
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // 其他窗口换图、恢复默认或调效果时，<html> 由模块的初始化入口同步，这里只跟住控件状态。
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === CUSTOM_BACKGROUND_STORAGE_KEY) {
        setBackground(readCustomBackground(window.localStorage));
      }
      if (
        event.key === null ||
        event.key === CUSTOM_BACKGROUND_BLUR_KEY ||
        event.key === CUSTOM_BACKGROUND_BRIGHTNESS_KEY
      ) {
        setEffect(readBackgroundEffect(window.localStorage));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // 卸载后到达的处理结果不再写入。
  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  const handleFiles = async (file: File | undefined) => {
    if (!file) return;
    const request = ++requestRef.current;
    setBusy(true);
    setFailed(false);
    try {
      const dataUrl = await createCustomBackground(file);
      if (request !== requestRef.current) return;
      writeCustomBackground(dataUrl, window.localStorage, document.documentElement);
      setBackground(dataUrl);
    } catch {
      if (request !== requestRef.current) return;
      setFailed(true);
    } finally {
      if (request === requestRef.current) setBusy(false);
    }
  };

  const handleReset = () => {
    requestRef.current += 1;
    writeCustomBackground(undefined, window.localStorage, document.documentElement);
    setBackground(undefined);
    setBusy(false);
    setFailed(false);
  };

  const updateEffect = (next: BackgroundEffect) => {
    setEffect(next);
    writeBackgroundEffect(next, window.localStorage, document.documentElement);
  };

  return (
    <>
      <SettingsRow
        label={messages.label}
        description={messages.description}
        control={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0 rounded-lg"
              data-testid="custom-background-pick"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
            >
              {busy ? messages.processing : background ? messages.replace : messages.choose}
            </Button>
            {background ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 shrink-0 rounded-lg"
                data-testid="custom-background-reset"
                disabled={busy}
                onClick={handleReset}
              >
                {messages.reset}
              </Button>
            ) : null}
            {/* 沿用反馈截图选择器的做法：隐藏的文件输入，由按钮触发。 */}
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              className="hidden"
              data-testid="custom-background-input"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                void handleFiles(file);
              }}
            />
          </div>
        }
        detail={
          failed ? (
            <div className="text-ui-base text-destructive">{messages.failed}</div>
          ) : undefined
        }
      />
      {background ? (
        <>
          <SettingsRow
            label={messages.frost}
            control={
              <SettingsRangeControl
                value={effect.blur}
                min={BACKGROUND_BLUR_MIN}
                max={BACKGROUND_BLUR_MAX}
                step={1}
                onChange={(blur) => updateEffect({ ...effect, blur })}
                valueLabel={`${effect.blur}px`}
              />
            }
          />
          <SettingsRow
            label={messages.brightness}
            control={
              <SettingsRangeControl
                value={Math.round(effect.brightness * 100)}
                min={Math.round(BACKGROUND_BRIGHTNESS_MIN * 100)}
                max={Math.round(BACKGROUND_BRIGHTNESS_MAX * 100)}
                step={1}
                onChange={(percent) => updateEffect({ ...effect, brightness: percent / 100 })}
                valueLabel={`${Math.round(effect.brightness * 100)}%`}
              />
            }
          />
        </>
      ) : null}
    </>
  );
}
