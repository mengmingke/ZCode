/**
 * 自定义构建的镜像图标生成器。规格见 docs/custom/product-name.md。
 *
 * 背景：自定义版与官方版共用 appId（dev.zcode.app）和主程序名（ZCode.exe），
 * 安装器把快捷方式图标指向 exe 本身（installer.nsh 的 CreateShortCut 用 "$appExe" 0）。
 * 两版图标源完全相同时，任何一方被覆盖都会让另一方的 .lnk 退回白色空白图标。
 * 这里把官方图标做水平镜像，产出自定义版独占的图标文件，从视觉和文件路径上同时区分。
 *
 * 约束：不覆盖 build/ 下的官方图标文件，只写 custom-* 同名文件；镜像后与官方图标
 * 左右对称，用户可一眼分辨当前运行的是自定义版还是官方版。
 *
 * 用法：node packages/desktop/scripts/custom-icon-assets.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Jimp } from "jimp";

const buildDir = join(import.meta.dirname, "..", "build");

/** 自定义版图标文件名。与官方同名文件并存，避免覆盖官方素材。 */
export const CUSTOM_ICON_FILE_NAMES = Object.freeze({
  /** 窗口左上角图标（打包后 resources/icon_windows.png）。 */
  windowsPng: "custom-icon_windows.png",
  /** 状态栏/托盘图标（打包后 resources/tray_icon.ico）。 */
  trayIco: "custom-icon.ico",
  /** 快捷方式与卸载项图标，随安装目录落盘，供 .lnk 独立引用。 */
  shortcutIco: "custom-shortcut.ico",
});

/**
 * 解析 ICO 目录。electron-builder 产出的图标帧全部是 PNG 编码，
 * 这里只接受 PNG 帧；遇到 BMP 帧直接失败，避免写出 Windows 无法渲染的图标。
 */
function parseIco(buffer) {
  const reserved = buffer.readUInt16LE(0);
  const type = buffer.readUInt16LE(2);
  const count = buffer.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count === 0) {
    throw new Error(`invalid ICO header: reserved=${reserved} type=${type} count=${count}`);
  }

  const frames = [];
  for (let index = 0; index < count; index += 1) {
    const entryOffset = 6 + index * 16;
    const width = buffer[entryOffset] === 0 ? 256 : buffer[entryOffset];
    const height = buffer[entryOffset + 1] === 0 ? 256 : buffer[entryOffset + 1];
    const bitCount = buffer.readUInt16LE(entryOffset + 6);
    const bytesInRes = buffer.readUInt32LE(entryOffset + 8);
    const dataOffset = buffer.readUInt32LE(entryOffset + 12);
    const data = buffer.subarray(dataOffset, dataOffset + bytesInRes);
    const isPng = data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
    if (!isPng) {
      throw new Error(`ICO frame ${index} (${width}x${height}) is not PNG-encoded`);
    }
    frames.push({ width, height, bitCount, data });
  }
  return frames;
}

/** 把 PNG 编码的帧重新封装成 ICO。保留原始宽高与位深，Windows 按需选帧。 */
function buildIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  const directory = Buffer.alloc(frames.length * 16);
  let dataOffset = 6 + directory.length;
  const payloads = [];

  frames.forEach((frame, index) => {
    const entryOffset = index * 16;
    directory[entryOffset] = frame.width === 256 ? 0 : frame.width;
    directory[entryOffset + 1] = frame.height === 256 ? 0 : frame.height;
    directory[entryOffset + 2] = 0;
    directory[entryOffset + 3] = 0;
    directory.writeUInt16LE(1, entryOffset + 4);
    directory.writeUInt16LE(frame.bitCount, entryOffset + 6);
    directory.writeUInt32LE(frame.data.length, entryOffset + 8);
    directory.writeUInt32LE(dataOffset, entryOffset + 12);
    dataOffset += frame.data.length;
    payloads.push(frame.data);
  });

  return Buffer.concat([header, directory, ...payloads]);
}

/** 水平镜像单个 PNG。翻转必须作用于像素而非文件字节，PNG 编码本身保持不变。 */
async function mirrorPngBuffer(buffer) {
  const image = await Jimp.read(buffer);
  image.flip({ horizontal: true });
  return Buffer.from(await image.getBuffer("image/png"));
}

/** 镜像整个 ICO：逐帧翻转后按原目录结构重装。 */
async function mirrorIco(buffer) {
  const frames = parseIco(buffer);
  const mirrored = [];
  for (const frame of frames) {
    mirrored.push({ ...frame, data: await mirrorPngBuffer(frame.data) });
  }
  return buildIco(mirrored);
}

async function main() {
  const windowsSource = join(buildDir, "icon_windows.png");
  const icoSource = join(buildDir, "icon.ico");

  const windowsImage = await Jimp.read(windowsSource);
  windowsImage.flip({ horizontal: true });
  await windowsImage.write(join(buildDir, CUSTOM_ICON_FILE_NAMES.windowsPng));

  const trayIco = await mirrorIco(readFileSync(icoSource));
  writeFileSync(join(buildDir, CUSTOM_ICON_FILE_NAMES.trayIco), trayIco);

  // 快捷方式图标与托盘图标同源，但独立成文件：快捷方式图标要随安装目录落盘并被 .lnk
  // 长期引用，与 exe 生命周期解耦，不能与 resources 下的托盘图标共用同一路径。
  writeFileSync(join(buildDir, CUSTOM_ICON_FILE_NAMES.shortcutIco), trayIco);

  const frames = parseIco(trayIco);
  console.log(
    `[custom-icon] 镜像图标已生成：${CUSTOM_ICON_FILE_NAMES.windowsPng}、${CUSTOM_ICON_FILE_NAMES.trayIco}（${frames.length} 帧）、${CUSTOM_ICON_FILE_NAMES.shortcutIco}`,
  );
}

// Windows 下 import.meta.url 是 file:///G:/... 形式，手写拼接容易匹配不上，统一走 pathToFileURL。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

export { buildIco, mirrorIco, mirrorPngBuffer, parseIco };
