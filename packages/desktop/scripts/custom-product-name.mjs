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
