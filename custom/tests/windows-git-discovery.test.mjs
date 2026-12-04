// Windows 非默认路径 Git 自动探测的回归检查。规则见 docs/custom/windows-git-discovery.md。
// 运行：node --import tsx --test custom/tests/windows-git-discovery.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  appendDirToPathEnv,
  buildGitExeCandidatesFromInstallRoot,
  buildWindowsFallbackGitCandidates,
  ensureWindowsGitBinaryEnv,
  parseRegInstallPath,
} from "../../packages/desktop/src/custom/windows-git-discovery/index.ts";

test("parseRegInstallPath：解析含空格的 REG_SZ 与 REG_EXPAND_SZ 输出", () => {
  const sample = [
    "",
    "HKEY_LOCAL_MACHINE\\SOFTWARE\\GitForWindows",
    "    InstallPath    REG_SZ    D:\\Program Files\\Git",
    "",
  ].join("\r\n");
  assert.equal(parseRegInstallPath(sample), "D:\\Program Files\\Git");

  const expandSample =
    'HKEY_CURRENT_USER\\SOFTWARE\\GitForWindows\n    InstallPath    REG_EXPAND_SZ    "E:\\Tools\\Git"\n';
  assert.equal(parseRegInstallPath(expandSample), "E:\\Tools\\Git");
  assert.equal(
    parseRegInstallPath("ERROR: The system was unable to find the specified key."),
    null,
  );
});

test("候选路径生成与 PATH 去重追加保留原键名大小写", () => {
  assert.deepEqual(buildGitExeCandidatesFromInstallRoot("D:\\Program Files\\Git\\"), [
    "D:\\Program Files\\Git\\cmd\\git.exe",
    "D:\\Program Files\\Git\\bin\\git.exe",
  ]);

  const fallback = buildWindowsFallbackGitCandidates({
    LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local",
    USERPROFILE: "C:\\Users\\demo",
  });
  assert.ok(fallback.includes("C:\\Users\\demo\\AppData\\Local\\Programs\\Git\\cmd\\git.exe"));
  assert.ok(fallback.includes("C:\\Users\\demo\\scoop\\apps\\git\\current\\cmd\\git.exe"));
  assert.ok(fallback.includes("D:\\Program Files\\Git\\cmd\\git.exe"));

  const env = { Path: "C:\\Windows\\System32;D:\\Program Files\\nodejs\\" };
  assert.equal(appendDirToPathEnv(env, "D:\\Program Files\\Git\\cmd"), true);
  assert.equal(
    env.Path,
    "C:\\Windows\\System32;D:\\Program Files\\nodejs\\;D:\\Program Files\\Git\\cmd",
  );
  // 大小写和尾斜杠不同但目录相同，不重复追加。
  assert.equal(appendDirToPathEnv(env, "d:\\program files\\git\\cmd\\"), false);
});

test("ensureWindowsGitBinaryEnv：非 Windows、已配置 ZCODE_GIT_BINARY 或 PATH 可用时不覆盖", async () => {
  const macRes = await ensureWindowsGitBinaryEnv({ platform: "darwin", env: {} });
  assert.equal(macRes.status, "skipped-platform");

  const configuredEnv = { ZCODE_GIT_BINARY: "X:\\custom\\git.exe", Path: "C:\\Windows\\System32" };
  const configuredRes = await ensureWindowsGitBinaryEnv({
    platform: "win32",
    env: configuredEnv,
    canExecuteGit: async () => {
      throw new Error("should not probe");
    },
  });
  assert.equal(configuredRes.status, "already-configured");
  assert.equal(configuredRes.gitBinary, "X:\\custom\\git.exe");

  const inPathEnv = { Path: "C:\\Windows\\System32" };
  const inPathRes = await ensureWindowsGitBinaryEnv({
    platform: "win32",
    env: inPathEnv,
    canExecuteGit: async (bin) => bin === "git",
  });
  assert.equal(inPathRes.status, "available-in-path");
  assert.equal(inPathEnv.ZCODE_GIT_BINARY, undefined);
});

test("ensureWindowsGitBinaryEnv：PATH 无 git 时按注册表优先发现并写入 ZCODE_GIT_BINARY 与 Path", async () => {
  const env = { Path: "C:\\Windows\\System32" };
  const logs = [];
  const res = await ensureWindowsGitBinaryEnv({
    platform: "win32",
    env,
    logger: {
      info: (msg, meta) => logs.push({ level: "info", msg, meta }),
      warn: (msg, meta) => logs.push({ level: "warn", msg, meta }),
    },
    queryRegistryInstallPaths: async () => ["F:\\DevTools\\Git"],
    fileExists: async (p) => p === "F:\\DevTools\\Git\\cmd\\git.exe",
    canExecuteGit: async (bin) => bin === "F:\\DevTools\\Git\\cmd\\git.exe",
  });
  assert.deepEqual(res, {
    status: "discovered",
    gitBinary: "F:\\DevTools\\Git\\cmd\\git.exe",
    pathUpdated: true,
  });
  assert.equal(env.ZCODE_GIT_BINARY, "F:\\DevTools\\Git\\cmd\\git.exe");
  assert.equal(env.Path, "C:\\Windows\\System32;F:\\DevTools\\Git\\cmd");
  assert.equal(logs.length, 1);
  assert.equal(logs[0].level, "info");
});

test("真实无 Git 的精简 PATH 场景：本机 Windows 下通过注册表自动定位 git.exe", async (t) => {
  if (process.platform !== "win32") {
    t.skip("仅在 Windows 上运行真实注册表探测");
    return;
  }
  const isolatedEnv = {
    SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
    ComSpec: process.env.ComSpec ?? "C:\\Windows\\System32\\cmd.exe",
    Path: "C:\\Windows\\System32;C:\\Windows",
  };
  const res = await ensureWindowsGitBinaryEnv({
    platform: "win32",
    env: isolatedEnv,
  });
  assert.equal(res.status, "discovered");
  assert.ok(
    res.gitBinary && /git\.exe$/i.test(res.gitBinary),
    `意外的 gitBinary: ${res.gitBinary}`,
  );
  assert.equal(isolatedEnv.ZCODE_GIT_BINARY, res.gitBinary);
  assert.equal(res.pathUpdated, true);
});

test("接缝在位：desktop main 在 app.whenReady 的 ZCODE_CUSTOM_BUILD 块内调用并登记 tsconfig", () => {
  const mainSource = readFileSync(
    new URL("../../packages/desktop/src/main/index.ts", import.meta.url),
    "utf8",
  );
  assert.match(mainSource, /ensureWindowsGitBinaryEnv[\s\S]*\[custom\] windows-git-discovery/);
  assert.match(mainSource, /initialRuntimeProcessEnvPreparation = null;/);

  const tsconfigMain = readFileSync(
    new URL("../../packages/desktop/tsconfig.main.json", import.meta.url),
    "utf8",
  );
  assert.match(tsconfigMain, /tsconfig\.windows-git-discovery\.json/);
});
