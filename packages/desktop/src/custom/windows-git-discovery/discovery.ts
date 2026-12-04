import { execFile, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { dirname, win32 as win32Path } from "node:path";
import type { WindowsGitDiscoveryOptions, WindowsGitDiscoveryResult } from "./contract.js";

const REGISTRY_QUERY_TIMEOUT_MS = 2_000;
const GIT_PROBE_TIMEOUT_MS = 2_500;

const GIT_FOR_WINDOWS_REG_KEYS = [
  "HKLM\\SOFTWARE\\GitForWindows",
  "HKCU\\SOFTWARE\\GitForWindows",
  "HKLM\\SOFTWARE\\WOW6432Node\\GitForWindows",
] as const;

/** 解析 `reg query <key> /v InstallPath` 输出，兼容路径中的空格与 REG_SZ/REG_EXPAND_SZ。 */
export function parseRegInstallPath(stdout: string): string | null {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const match = /^\s*InstallPath\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/i.exec(rawLine);
    if (match?.[1]) {
      const value = match[1]
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .trim();
      if (value.length > 0) return value;
    }
  }
  return null;
}

export function buildGitExeCandidatesFromInstallRoot(installRoot: string): string[] {
  const root = installRoot.trim().replace(/[\\/]+$/, "");
  if (!root) return [];
  return [win32Path.join(root, "cmd", "git.exe"), win32Path.join(root, "bin", "git.exe")];
}

export function buildWindowsFallbackGitCandidates(env: NodeJS.ProcessEnv): string[] {
  const roots: string[] = [];
  const localAppData = env.LOCALAPPDATA?.trim();
  if (localAppData) {
    roots.push(win32Path.join(localAppData, "Programs", "Git"));
  }
  const userProfile = env.USERPROFILE?.trim();
  if (userProfile) {
    roots.push(win32Path.join(userProfile, "scoop", "apps", "git", "current"));
  }
  roots.push("D:\\Program Files\\Git", "D:\\Git", "E:\\Program Files\\Git", "E:\\Git", "C:\\Git");
  return roots.flatMap(buildGitExeCandidatesFromInstallRoot);
}

function normalizeWindowsDirForCompare(dir: string): string {
  return dir
    .trim()
    .replace(/[\\/]+$/, "")
    .toLowerCase();
}

/** 保留 Windows env 中既有 Path/PATH 键名大小写，去重追加目录；有变更返回 true。 */
export function appendDirToPathEnv(env: NodeJS.ProcessEnv, dir: string): boolean {
  const trimmed = dir.trim();
  if (!trimmed) return false;
  const targetNorm = normalizeWindowsDirForCompare(trimmed);
  const existingKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const raw = env[existingKey] ?? "";
  const entries = raw
    .split(";")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.some((entry) => normalizeWindowsDirForCompare(entry) === targetNorm)) {
    return false;
  }
  const nextValue = raw.trim().length === 0 ? trimmed : `${raw.replace(/;+$/, "")};${trimmed}`;
  env[existingKey] = nextValue;
  return true;
}

function defaultQueryRegKey(regKey: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "reg.exe",
      ["query", regKey, "/v", "InstallPath"],
      { windowsHide: true, timeout: REGISTRY_QUERY_TIMEOUT_MS },
      (error, stdout) => {
        if (error || typeof stdout !== "string") {
          resolve(null);
          return;
        }
        resolve(parseRegInstallPath(stdout));
      },
    );
  });
}

async function defaultQueryRegistryInstallPaths(): Promise<string[]> {
  const results = await Promise.all(GIT_FOR_WINDOWS_REG_KEYS.map(defaultQueryRegKey));
  return results.filter((value): value is string => Boolean(value));
}

async function defaultFileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function defaultCanExecuteGit(binary: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binary, ["--version"], {
        env,
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // 忽略已退出进程的 kill 异常
      }
      finish(false);
    }, GIT_PROBE_TIMEOUT_MS);
    child.once("error", () => finish(false));
    child.once("close", (code) => finish(code === 0));
  });
}

/**
 * Windows 桌面主进程启动兜底：当 PATH 中找不到 git 且未显式设置 ZCODE_GIT_BINARY 时，
 * 通过 GitForWindows 注册表与常见非 C 盘目录异步定位 git.exe，写入 env 供 Host/CLI 继承。
 */
export async function ensureWindowsGitBinaryEnv(
  options: WindowsGitDiscoveryOptions = {},
): Promise<WindowsGitDiscoveryResult> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    return { status: "skipped-platform", gitBinary: null, pathUpdated: false };
  }

  const env = options.env ?? process.env;
  const configured = env.ZCODE_GIT_BINARY?.trim();
  if (configured) {
    return { status: "already-configured", gitBinary: configured, pathUpdated: false };
  }

  const canExecuteGit = options.canExecuteGit ?? defaultCanExecuteGit;
  const fileExists = options.fileExists ?? defaultFileExists;
  const queryRegistryInstallPaths =
    options.queryRegistryInstallPaths ?? defaultQueryRegistryInstallPaths;

  try {
    if (await canExecuteGit("git", env)) {
      return { status: "available-in-path", gitBinary: "git", pathUpdated: false };
    }

    const regRoots = await queryRegistryInstallPaths();
    const rawCandidates = [
      ...regRoots.flatMap(buildGitExeCandidatesFromInstallRoot),
      ...buildWindowsFallbackGitCandidates(env),
    ];

    const seen = new Set<string>();
    for (const candidate of rawCandidates) {
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      if (!(await fileExists(candidate))) continue;
      if (!(await canExecuteGit(candidate, env))) continue;

      env.ZCODE_GIT_BINARY = candidate;
      const pathUpdated = appendDirToPathEnv(env, dirname(candidate));
      options.logger?.info("[windows-git-discovery] 通过注册表/非默认路径定位到 Git", {
        gitBinary: candidate,
        pathUpdated,
      });
      return { status: "discovered", gitBinary: candidate, pathUpdated };
    }
  } catch (error) {
    options.logger?.warn("[windows-git-discovery] 探测 Windows Git 失败，保留默认行为", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return { status: "not-found", gitBinary: null, pathUpdated: false };
}
