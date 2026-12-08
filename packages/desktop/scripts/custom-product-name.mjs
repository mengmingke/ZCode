/**
 * 自定义构建的产品显示名。规格见 docs/custom/product-name.md，登记见 CUSTOM.md 第 12 节。
 *
 * 只替换显示名。app id、运行时应用名、用户数据目录、单实例锁和协议注册都不经过这里，
 * 自定义版与官方版继续共用数据。
 */
export const CUSTOM_PRODUCT_NAME = "贼Code";

/**
 * Windows 主程序文件名，沿用官方值。electron-builder 用它决定 exe 名和默认安装目录名；
 * 不显式指定时，非 ASCII 的显示名会让目录回退成包名 `@zcodedesktop`，exe 变成中文名。
 */
export const CUSTOM_WINDOWS_EXECUTABLE_NAME = "ZCode";

/**
 * 自定义发版序号 N：安装包版本号 = 官方版本号 + `.xm.{N}`（如 `4.2.0.xm.1`）。
 * 根 package.json 保持官方值不动（上游同步 diff、更新比较都按官方版本走），
 * 每次自定义发版在这里 bump N，换官方基线后重置为 1。规格见 docs/custom/version-suffix.md。
 */
export const CUSTOM_RELEASE_NUMBER = 1;

/**
 * 自定义版在安装器层的独立身份。appId 保持官方值不变（它不参与数据目录），
 * 这里只隔离「谁覆盖谁」的三条通道：安装信息键、卸载注册表键、快捷方式图标来源。
 *
 * 根因：官方模板的 UNINSTALL_REGISTRY_KEY / INSTALL_REGISTRY_KEY 都由 APP_GUID（源自 appId）
 * 派生，快捷方式图标又直接指向 `$appExe` 索引 0。两版共用这些键时，后装的一方会覆写先装一方
 * 的卸载项并让对方的 exe 参与旧版本清理，exe 一旦被删/被替换，指向它的 .lnk 就退回白色空白图标。
 *
 * 隔离后自定义版在「应用和功能」里是独立条目，与官方版并排共存、互不覆盖；
 * 数据目录仍由 runtimeApplicationName 决定，两版继续共用同一份配置。
 */
export const CUSTOM_INSTALLER_IDENTITY = Object.freeze({
  /** 自定义版安装信息键（electron-builder 默认 `Software\${APP_GUID}`）。 */
  installRegistryKey: "Software\\ZCodeCustom",
  /** 自定义版卸载注册表键（electron-builder 默认 `...\Uninstall\${UNINSTALL_APP_KEY}`）。 */
  uninstallRegistryKey: "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ZCodeCustom",
  /**
   * 自定义版 AppUserModelId。快捷方式（installer.nsh）与运行时（index.ts）必须用同一个值：
   * 官方要求打包态 AUMID 与 NSIS 快捷方式一致，否则 Shell 把它们当成不同应用，任务栏图标回退。
   * 与官方 `dev.zcode.app` 区分开，两版在任务栏/开始菜单各自独立，不再互相挤占图标。
   */
  appUserModelId: "dev.zcode.app.custom",
  /** 随安装目录落盘的快捷方式图标文件名，由 custom-icon-assets.mjs 生成。 */
  shortcutIconFileName: "custom-shortcut.ico",
});

const OFFICIAL_HTML_TITLE = "<title>ZCode</title>";

/** 保留身份对象的其余字段，只替换显示名。 */
export function applyCustomProductName(identity) {
  return Object.freeze({ ...identity, productName: CUSTOM_PRODUCT_NAME });
}

/** Vite 插件：把主窗口 index.html 的标题换成显示名。没有官方标题的页面原样返回。 */
export function customProductTitlePlugin() {
  return /** @type {import("vite").Plugin} */ ({
    name: "custom:product-title",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => html.replace(OFFICIAL_HTML_TITLE, `<title>${CUSTOM_PRODUCT_NAME}</title>`),
    },
  });
}
