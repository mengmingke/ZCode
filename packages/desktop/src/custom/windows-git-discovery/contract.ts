export interface WindowsGitDiscoveryLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

export type WindowsGitDiscoveryStatus =
  | "skipped-platform"
  | "already-configured"
  | "available-in-path"
  | "discovered"
  | "not-found";

export interface WindowsGitDiscoveryResult {
  status: WindowsGitDiscoveryStatus;
  gitBinary: string | null;
  pathUpdated: boolean;
}

export interface WindowsGitDiscoveryOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  logger?: WindowsGitDiscoveryLogger;
  /** 测试注入点：覆写注册表 InstallPath 查询实现。 */
  queryRegistryInstallPaths?: () => Promise<string[]>;
  /** 测试注入点：覆写文件存在性检查。 */
  fileExists?: (filePath: string) => Promise<boolean>;
  /** 测试注入点：覆写 git --version 可执行校验。 */
  canExecuteGit?: (binary: string, env: NodeJS.ProcessEnv) => Promise<boolean>;
}
