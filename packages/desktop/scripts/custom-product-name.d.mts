/**
 * 手写声明的原因：`custom-product-name.mjs` 是构建脚本与 main 进程共用的 ESM 模块，
 * 仓库未开启 allowJs，缺少本文件时 TS 会把它整体当成隐式 any，main 侧调用点就失去类型校验。
 * 与官方 `desktop-product-identity.d.mts` 同一模式；改 .mjs 导出时必须同步本文件。
 */
export const CUSTOM_PRODUCT_NAME: string;
export const CUSTOM_WINDOWS_EXECUTABLE_NAME: string;
/** 自定义发版序号 N，安装包版本号 = 官方版本号 + `.xm.{N}`。 */
export const CUSTOM_RELEASE_NUMBER: number;

export interface CustomInstallerIdentity {
  /** 自定义版安装信息键（electron-builder 默认 `Software\${APP_GUID}`）。 */
  readonly installRegistryKey: string;
  /** 自定义版卸载注册表键。 */
  readonly uninstallRegistryKey: string;
  /**
   * 自定义版 AppUserModelId。快捷方式（installer.nsh）与运行时（index.ts）必须用同一个值，
   * 否则 Windows Shell 把它们当成不同应用，任务栏图标回退。
   */
  readonly appUserModelId: string;
  /** 随安装目录落盘的快捷方式图标文件名。 */
  readonly shortcutIconFileName: string;
}

export const CUSTOM_INSTALLER_IDENTITY: CustomInstallerIdentity;

export function applyCustomProductName<T extends { productName: string }>(
  identity: T,
): Readonly<T & { productName: string }>;

export function customProductTitlePlugin(): import("vite").Plugin;
