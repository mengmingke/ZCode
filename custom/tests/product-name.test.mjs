// 自定义构建产品显示名的回归检查。规格见 docs/custom/product-name.md。
// 运行：node --import tsx --test custom/tests/product-name.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("三处接缝都带标记，接缝只做 import 与一次调用", () => {
  const builderConfig = read("packages/desktop/electron-builder.config.js");
  const bundle = read("packages/desktop/scripts/bundle.mjs");
  const viteConfig = read("packages/desktop/vite.config.ts");
  const count = (text) => (text.match(/\[custom\] product-name/g) ?? []).length;

  assert.equal(count(builderConfig), 3);
  assert.equal(count(bundle), 2);
  assert.equal(count(viteConfig), 2);
  assert.match(builderConfig, /const desktopProductIdentity = applyCustomProductName\(/);
  assert.match(bundle, /const desktopProductIdentity = applyCustomProductName\(/);
  assert.match(viteConfig, /customProductTitlePlugin\(\), \/\/ \[custom\] product-name/);
  assert.match(builderConfig, /from "\.\/scripts\/custom-product-name\.mjs"/);
  assert.match(bundle, /from "\.\/custom-product-name\.mjs"/); // [custom] product-name
  assert.match(viteConfig, /from "\.\/scripts\/custom-product-name\.mjs"/);
});
