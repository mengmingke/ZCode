// 自定义构建产品显示名的回归检查。规格见 docs/custom/product-name.md。
// 运行：node --import tsx --test custom/tests/product-name.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const repoRoot = resolve(import.meta.dirname, "../..");
const desktopRoot = join(repoRoot, "packages/desktop");
const read = (relativePath) => readFileSync(resolve(repoRoot, relativePath), "utf8");
const loadCustomProductName = () =>
  import("../../packages/desktop/scripts/custom-product-name.mjs");

const OFFICIAL_PRODUCTION_IDENTITY = {
  flavor: "production",
  appId: "dev.zcode.app",
  productName: "ZCode",
  linuxExecutableName: "zcode",
  linuxPackageName: "zcode",
  cuaHelperInstallVariant: null,
};

test("官方身份模块没有被改动，production 身份仍是 ZCode", async () => {
  const identity = await import("../../packages/desktop/scripts/desktop-product-identity.mjs");
  assert.deepEqual(
    identity.resolveDesktopProductIdentity({
      ZCODE_ENV: "production",
      ZCODE_PREVIEW_IDENTITY: "0",
    }),
    OFFICIAL_PRODUCTION_IDENTITY,
  );
  assert.equal(identity.resolveWindowsAppUserModelId({ ZCODE_ENV: "production" }), "dev.zcode.app");
});

test("自定义显示名只替换 productName，其余身份字段和原对象都不变", async () => {
  const { applyCustomProductName, CUSTOM_PRODUCT_NAME } = await loadCustomProductName();
  const preview = {
    flavor: "preview",
    appId: "dev.zcode.app.preview",
    productName: "ZCode Preview",
  };

  assert.deepEqual(applyCustomProductName(OFFICIAL_PRODUCTION_IDENTITY), {
    ...OFFICIAL_PRODUCTION_IDENTITY,
    productName: CUSTOM_PRODUCT_NAME,
  });
  assert.equal(OFFICIAL_PRODUCTION_IDENTITY.productName, "ZCode");
  assert.deepEqual(applyCustomProductName(preview), {
    ...preview,
    productName: CUSTOM_PRODUCT_NAME,
  });
});

test("运行时应用名与用户数据目录不跟随显示名", () => {
  // 数据目录由 runtimeApplicationName 决定；它必须保持官方字面量，否则自定义版会丢掉与官方版共用的数据。
  const runtimeEnv = read("packages/desktop/src/main/desktopRuntimeEnv.ts");
  assert.match(
    runtimeEnv,
    /isLocalDevelopmentRuntime \? "ZCode Dev" : isPreviewPackagedRuntime \? "ZCode Preview" : "ZCode"\);/,
  );
  // ZCODE_DESKTOP_APPLICATION_NAME 是运行时应用名的覆盖入口，用了会连带改掉数据目录。
  assert.doesNotMatch(
    read("packages/desktop/electron-builder.config.js"),
    /ZCODE_DESKTOP_APPLICATION_NAME/,
  );
});

test("图标关联隔离：快捷方式与卸载项图标不指向 exe，注册表键独立，exe 名不变", () => {
  const installerNsh = read("packages/desktop/build/installer.nsh");

  // 根因回归：官方模板把快捷方式图标指向 $appExe 索引 0；exe 被官方版覆盖或被旧版本清理删掉后，
  // .lnk 就退回白色空白文件图标。自定义版必须改指向随安装目录落盘的独立 .ico。
  assert.doesNotMatch(installerNsh, /CreateShortCut[^\n]*"\$appExe" 0/);
  assert.match(
    installerNsh,
    /CreateShortCut[^\n]*"\$INSTDIR\\\$\{ZCODE_CUSTOM_SHORTCUT_ICON\}" 0/,
  );
  // 卸载项 DisplayIcon 同样解耦 exe，否则「应用和功能」里的图标会跟着 exe 一起失效。
  assert.match(
    installerNsh,
    /WriteRegStr SHELL_CONTEXT "\$\{UNINSTALL_REGISTRY_KEY\}" "DisplayIcon" "\$INSTDIR\\\$\{ZCODE_CUSTOM_SHORTCUT_ICON\},0"/,
  );
  // 安装信息键与卸载注册表键必须独立于官方派生值，否则后装一方覆写先装一方的卸载项。
  assert.match(installerNsh, /!define INSTALL_REGISTRY_KEY "Software\\ZCodeCustom"/);
  assert.match(
    installerNsh,
    /!define UNINSTALL_REGISTRY_KEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ZCodeCustom"/,
  );
  // 快捷方式 AUMID 用自定义身份，避免与官方版被当成同一应用互相挤占图标。
  assert.match(installerNsh, /WinShell::SetLnkAUMI[^\n]*\$\{ZCODE_CUSTOM_APP_ID\}/);
  // 红线：主程序名与 appId 不得改动，否则用户配置文件存储路径不再共用。
  assert.doesNotMatch(installerNsh, /!define APP_ID/);
});

test("任务栏图标：exe 内嵌图标用镜像版，运行时与快捷方式 AUMID 同源", async () => {
  const { CUSTOM_INSTALLER_IDENTITY } = await loadCustomProductName();
  const { CUSTOM_ICON_FILE_NAMES } = await import(
    "../../packages/desktop/scripts/custom-icon-assets.mjs"
  );
  const { default: config } = await import("../../packages/desktop/electron-builder.config.js");

  // 根因回归：任务栏图标、Alt-Tab 与资源管理器里的 exe 图标都取自 exe 内嵌图标。
  // 不显式配置 win.icon 时 electron-builder 默认取 build/icon.ico（官方图标），
  // 只改窗口/托盘/快捷方式资源不会影响任务栏——重装后任务栏仍是官方 Z 就是这个原因。
  assert.equal(config.win.icon, `build/${CUSTOM_ICON_FILE_NAMES.trayIco}`);
  assert.notEqual(config.win.icon, "build/icon.ico");

  // 官方要求打包态 AUMID 与 NSIS 快捷方式一致，否则 Shell 把它们当成不同应用，任务栏图标回退。
  // 运行时（index.ts）与安装器（installer.nsh）必须读同一个常量，避免两处硬编码漂移。
  const mainSource = read("packages/desktop/src/main/index.ts");
  assert.match(mainSource, /CUSTOM_INSTALLER_IDENTITY\.appUserModelId/);
  assert.match(
    mainSource,
    /ZCODE_CUSTOM_BUILD\s*\?\s*CUSTOM_INSTALLER_IDENTITY\.appUserModelId/,
  );
  assert.match(
    read("packages/desktop/build/installer.nsh"),
    /!include \/NONFATAL "\$\{__FILEDIR__\}\\generated\\zcode-custom-aumid\.nsh"/,
  );
  // 自定义 AUMID 不得与官方两个 flavor 相同，否则两版在任务栏又被当成同一应用互相挤占。
  assert.notEqual(CUSTOM_INSTALLER_IDENTITY.appUserModelId, "dev.zcode.app");
  assert.notEqual(CUSTOM_INSTALLER_IDENTITY.appUserModelId, "dev.zcode.app.preview");
});

test("镜像图标资源已生成且与官方图标左右对称", async () => {
  const { CUSTOM_ICON_FILE_NAMES, parseIco } = await import(
    "../../packages/desktop/scripts/custom-icon-assets.mjs"
  );
  const { Jimp } = await import("jimp");
  const buildDir = join(desktopRoot, "build");
  const intToRGBA = (color) => ({
    r: (color >> 24) & 255,
    g: (color >> 16) & 255,
    b: (color >> 8) & 255,
    a: color & 255,
  });

  // 官方图标文件不得被覆盖：自定义版只写 custom-* 同名文件。
  for (const name of Object.values(CUSTOM_ICON_FILE_NAMES)) {
    assert.ok(existsSync(join(buildDir, name)), `缺少自定义图标资源：${name}`);
  }
  const official = await Jimp.read(join(buildDir, "icon_windows.png"));
  const mirrored = await Jimp.read(join(buildDir, CUSTOM_ICON_FILE_NAMES.windowsPng));
  assert.equal(mirrored.width, official.width);
  assert.equal(mirrored.height, official.height);

  // 逐点核对：镜像图第 x 列必须等于原图第 (width-1-x) 列。
  const samples = [0.05, 0.2, 0.5, 0.8, 0.95];
  let identical = 0;
  let checked = 0;
  for (const fy of samples) {
    for (const fx of samples) {
      const x = Math.floor(official.width * fx);
      const y = Math.floor(official.height * fy);
      const expected = intToRGBA(official.getPixelColor(official.width - 1 - x, y));
      const actual = intToRGBA(mirrored.getPixelColor(x, y));
      checked += 1;
      if (
        expected.r === actual.r &&
        expected.g === actual.g &&
        expected.b === actual.b &&
        expected.a === actual.a
      ) {
        identical += 1;
      }
    }
  }
  assert.equal(identical, checked, "镜像图标与官方图标不是左右对称");

  // ICO 必须保持完整帧结构，Windows 才能按需选帧。
  const frames = parseIco(readFileSync(join(buildDir, CUSTOM_ICON_FILE_NAMES.trayIco)));
  assert.ok(frames.length > 0, "镜像 ICO 没有帧");
});

test("真实加载 electron-builder 配置：显示名生效，主程序名保持官方值，app id 与 Linux 包名不变", async () => {
  const { default: config } = await import("../../packages/desktop/electron-builder.config.js");
  const { resolveDesktopProductIdentity } =
    await import("../../packages/desktop/scripts/desktop-product-identity.mjs");
  const { CUSTOM_PRODUCT_NAME, CUSTOM_WINDOWS_EXECUTABLE_NAME } = await loadCustomProductName();
  const official = resolveDesktopProductIdentity(process.env);

  assert.equal(config.productName, CUSTOM_PRODUCT_NAME);
  // electron-builder 只在产品名是纯 ASCII 时才拿它当安装目录名；主程序名必须是官方的 ASCII 值，
  // 否则默认安装目录会回退成包名 @zcodedesktop。
  assert.equal(config.win.executableName, CUSTOM_WINDOWS_EXECUTABLE_NAME);
  assert.equal(CUSTOM_WINDOWS_EXECUTABLE_NAME, official.productName);
  assert.match(CUSTOM_WINDOWS_EXECUTABLE_NAME, /^[-_+0-9a-zA-Z .]+$/);
  assert.equal(config.appId, official.appId);
  assert.equal(config.extraMetadata.zcodeProductFlavor, official.flavor);
  assert.equal(config.linux.executableName, official.linuxExecutableName);
  assert.equal(config.rpm.packageName, official.linuxPackageName);
  // 安装包文件名跟随显示名。
  assert.match(config.win.artifactName, /^\$\{productName\}-\$\{version\}-win-\$\{arch\}/);
});

test("Vite 插件把 index.html 的标题换成显示名，其它页面原样返回", async () => {
  const { loadConfigFromFile } = await import("vite");
  const { CUSTOM_PRODUCT_NAME, customProductTitlePlugin } = await loadCustomProductName();
  const result = await loadConfigFromFile(
    { command: "build", mode: "production", isPreview: false, isSsrBuild: false },
    resolve(desktopRoot, "vite.config.ts"),
    desktopRoot,
    "silent",
  );
  const plugin = result.config.plugins.flat().find((item) => item?.name === "custom:product-title");
  assert.ok(plugin, "vite.config.ts 没有挂上 custom:product-title 插件");

  const indexHtml = read("packages/desktop/src/renderer/index.html");
  assert.match(indexHtml, /<title>ZCode<\/title>/);
  const { handler } = plugin.transformIndexHtml;
  assert.match(handler(indexHtml), new RegExp(`<title>${CUSTOM_PRODUCT_NAME}</title>`));
  assert.doesNotMatch(handler(indexHtml), /<title>ZCode<\/title>/);

  const other = "<html><head><title>Something Else</title></head></html>";
  assert.equal(handler(other), other);
  assert.equal(customProductTitlePlugin().name, "custom:product-title");
});

test("接缝都带标记，接缝只做 import 与一次调用", () => {
  const builderConfig = read("packages/desktop/electron-builder.config.js");
  const bundle = read("packages/desktop/scripts/bundle.mjs");
  const viteConfig = read("packages/desktop/vite.config.ts");
  const installerNsh = read("packages/desktop/build/installer.nsh");
  const count = (text) => (text.match(/\[custom\] product-name/g) ?? []).length;

  // electron-builder.config.js 的接缝随图标隔离增加：身份 import、图标常量 import、
  // 窗口图标映射、托盘图标映射、extraFiles 快捷方式图标、win.icon、AUMID 注入函数与调用，共 11 处。
  assert.equal(count(builderConfig), 11);
  assert.equal(count(bundle), 2);
  assert.equal(count(viteConfig), 2);
  // installer.nsh 是官方文件，接缝集中在头部身份宏、图标宏、customInstall 内的图标改指向与 AUMID include。
  assert.equal(count(installerNsh), 8);
  assert.match(builderConfig, /const desktopProductIdentity = applyCustomProductName\(/);
  assert.match(bundle, /const desktopProductIdentity = applyCustomProductName\(/);
  assert.match(viteConfig, /customProductTitlePlugin\(\), \/\/ \[custom\] product-name/);
  assert.match(builderConfig, /from "\.\/scripts\/custom-product-name\.mjs"/);
  assert.match(bundle, /from "\.\/custom-product-name\.mjs"/); // [custom] product-name
  assert.match(viteConfig, /from "\.\/scripts\/custom-product-name\.mjs"/);
});
