import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultAdvisorSettings } from "@zcode/shared";
import {
  createDesktopAdvisorSettings,
  resolveAdvisorSettingsPath,
} from "../../packages/desktop/src/custom/advisor-settings/index.ts";

/** 用临时目录隔离 ZCODE_STORAGE_DIR，避免写到真实 ~/.zcode。 */
function useStorageDir(t, dir) {
  const previous = process.env.ZCODE_STORAGE_DIR;
  process.env.ZCODE_STORAGE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.ZCODE_STORAGE_DIR;
    else process.env.ZCODE_STORAGE_DIR = previous;
  });
}

test("配置文件缺失时 read 返回 missing，保存后创建文件并只改 enabled", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-missing-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  useStorageDir(t, dir);
  const bridge = createDesktopAdvisorSettings();

  assert.deepEqual(await bridge.read(), { status: "missing" });

  const updated = await bridge.update({ enabled: true });
  assert.equal(updated.status, "ready");
  assert.equal(updated.status === "ready" && updated.settings.enabled, true);

  const file = join(dir, "cli", "advisor.json");
  assert.equal(existsSync(file), true);
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.enabled, true);
  // 其余字段保持默认。
  assert.equal(saved.intervalSteps, defaultAdvisorSettings.intervalSteps);
  assert.deepEqual(saved.model, defaultAdvisorSettings.model);
  assert.deepEqual(saved.fastTier, defaultAdvisorSettings.fastTier);
  assert.deepEqual(saved.deepTier, defaultAdvisorSettings.deepTier);
  assert.deepEqual(saved.timeoutMs, defaultAdvisorSettings.timeoutMs);

  const reread = await bridge.read();
  assert.equal(reread.status, "ready");
  assert.equal(reread.status === "ready" && reread.settings.enabled, true);
});

test("旧配置缺少承诺预算时可直接读取，不改写文件", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-legacy-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, "advisor.json");
  const bridge = createDesktopAdvisorSettings({ path: file });
  const legacy = { ...defaultAdvisorSettings, enabled: true, intervalSteps: 10 };
  delete legacy.commitmentTier;
  const raw = JSON.stringify(legacy);
  await writeFile(file, raw, "utf8");

  assert.deepEqual(await bridge.read(), {
    status: "ready",
    settings: { ...legacy, commitmentTier: { perTurnBudget: 10 } },
  });
  assert.equal(await readFile(file, "utf8"), raw);
});

test("读取忽略旧会话上限，保存只移除退役字段", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-legacy-budget-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, "advisor.json");
  const bridge = createDesktopAdvisorSettings({ path: file });
  const current = {
    ...defaultAdvisorSettings,
    enabled: true,
    perTurnBudget: 7,
    deepTier: { ...defaultAdvisorSettings.deepTier, perTurnBudget: 5 },
    commitmentTier: { perTurnBudget: 4 },
  };
  const raw = JSON.stringify({
    ...current,
    perSessionBudget: 1,
    deepTier: { ...current.deepTier, perSessionBudget: 2 },
    commitmentTier: { ...current.commitmentTier, perSessionBudget: 3 },
  });
  await writeFile(file, raw, "utf8");

  assert.deepEqual(await bridge.read(), { status: "ready", settings: current });
  assert.equal(await readFile(file, "utf8"), raw);
  assert.deepEqual(await bridge.update({ perSessionBudget: 9 }), { status: "invalid" });
  assert.equal(await readFile(file, "utf8"), raw);

  const updated = { ...current, intervalSteps: 8 };
  assert.deepEqual(await bridge.update({ intervalSteps: 8 }), {
    status: "ready",
    settings: updated,
  });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), updated);
});

test("按顶层键合并：改数值不动 model/timeoutMs，改 model 整体替换", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-merge-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  useStorageDir(t, dir);
  const bridge = createDesktopAdvisorSettings();

  const commitmentTier = { perTurnBudget: 4 };
  await bridge.update({ enabled: true, commitmentTier });
  const afterInterval = await bridge.update({ intervalSteps: 8 });
  assert.equal(afterInterval.status, "ready");
  const intervalSettings = afterInterval.status === "ready" ? afterInterval.settings : undefined;
  assert.equal(intervalSettings?.intervalSteps, 8);
  // 没提交的顶层键保持原值。
  assert.deepEqual(intervalSettings?.model, defaultAdvisorSettings.model);
  assert.deepEqual(intervalSettings?.timeoutMs, defaultAdvisorSettings.timeoutMs);
  assert.deepEqual(intervalSettings?.commitmentTier, commitmentTier);
  assert.equal(intervalSettings?.enabled, true);

  const afterModel = await bridge.update({
    model: { providerId: "zhipu", modelId: "glm-5.2", reasoningLevel: "high" },
  });
  assert.equal(afterModel.status, "ready");
  const modelSettings = afterModel.status === "ready" ? afterModel.settings : undefined;
  // model 是完整三元组，整体替换。
  assert.deepEqual(modelSettings?.model, {
    providerId: "zhipu",
    modelId: "glm-5.2",
    reasoningLevel: "high",
  });
  assert.deepEqual(modelSettings?.timeoutMs, defaultAdvisorSettings.timeoutMs);
});

test("配置文件损坏时 read 返回 invalid，update 能修复", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-invalid-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  useStorageDir(t, dir);
  const bridge = createDesktopAdvisorSettings();
  const file = join(dir, "cli", "advisor.json");
  await mkdir(join(dir, "cli"), { recursive: true });

  await writeFile(file, "{ not json", "utf8");
  assert.deepEqual(await bridge.read(), { status: "invalid" });

  await writeFile(
    file,
    JSON.stringify({
      ...defaultAdvisorSettings,
      model: { providerId: "zhipu", modelId: "", reasoningLevel: "high" },
    }),
    "utf8",
  );
  assert.deepEqual(await bridge.read(), { status: "invalid" });

  const fixed = await bridge.update({ enabled: true });
  assert.equal(fixed.status, "ready");
  const reread = await bridge.read();
  assert.equal(reread.status, "ready");
  assert.deepEqual(reread, fixed);
});

test("非法入参返回 invalid 且不写文件", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-bad-input-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  useStorageDir(t, dir);
  const bridge = createDesktopAdvisorSettings();
  const file = join(dir, "cli", "advisor.json");

  // 文件还不存在时，非法入参也不能把文件创建出来。
  assert.deepEqual(await bridge.update({ perTurnBudget: 0 }), { status: "invalid" });
  assert.deepEqual(await bridge.update({ enabled: "yes" }), { status: "invalid" });
  assert.deepEqual(await bridge.update({ commitmentTier: { perTurnBudget: 0 } }), {
    status: "invalid",
  });
  assert.deepEqual(
    await bridge.update({ model: { providerId: "zhipu", modelId: "", reasoningLevel: "high" } }),
    { status: "invalid" },
  );
  assert.equal(existsSync(file), false);

  assert.equal((await bridge.update({ enabled: true })).status, "ready");
  const before = await readFile(file, "utf8");
  assert.deepEqual(await bridge.update({ perTurnBudget: 0 }), { status: "invalid" });
  assert.deepEqual(await bridge.update({ enabled: "yes" }), { status: "invalid" });
  assert.equal(await readFile(file, "utf8"), before);
});

test("并发 update 串行化，最终文件内容是最后一次写入的结果", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-concurrent-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  useStorageDir(t, dir);
  const bridge = createDesktopAdvisorSettings();

  const results = await Promise.all([
    bridge.update({ intervalSteps: 7 }),
    bridge.update({ intervalSteps: 9 }),
    bridge.update({ intervalSteps: 11 }),
  ]);
  for (const result of results) assert.equal(result.status, "ready");

  const saved = JSON.parse(await readFile(join(dir, "cli", "advisor.json"), "utf8"));
  assert.equal(saved.intervalSteps, 11);
  // 合并是逐次叠加的，最终值同时带上前面几次写入的其它键。
  assert.equal(saved.enabled, false);
  assert.deepEqual(saved.model, defaultAdvisorSettings.model);
});

test("ZCODE_STORAGE_DIR 指向 cli 目录时不再补一层 cli", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-advisor-cli-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  useStorageDir(t, join(dir, "cli"));

  assert.equal(resolveAdvisorSettingsPath(process.env), join(dir, "cli", "advisor.json"));
  const bridge = createDesktopAdvisorSettings();
  assert.equal((await bridge.update({ enabled: true })).status, "ready");
  assert.equal(existsSync(join(dir, "cli", "advisor.json")), true);
  assert.equal(existsSync(join(dir, "cli", "cli", "advisor.json")), false);
});

test("ZCODE_STORAGE_DIR 指向普通目录时落在其 cli 子目录", (t) => {
  const dir = join(tmpdir(), "zcode-advisor-layout");
  useStorageDir(t, dir);
  assert.equal(resolveAdvisorSettingsPath(process.env), join(dir, "cli", "advisor.json"));
});

// 根因回归（2026-12-05）：CLI 存储根从不读 ZCODE_DATA_BASE_DIR，顾问路径也不得读它。
// 桌面给 agent 注入 ZCODE_DATA_BASE_DIR=<app 数据目录>（≠homedir）时，旧实现会让读取侧
// 偏离桌面写入侧与 CLI 存储（都在 homedir），agent 永远读不到 advisor.json、顾问静默禁用。
test("忽略 ZCODE_DATA_BASE_DIR：未设 ZCODE_STORAGE_DIR 时仍落在 homedir/.zcode/cli", (t) => {
  const prevStorage = process.env.ZCODE_STORAGE_DIR;
  const prevBase = process.env.ZCODE_DATA_BASE_DIR;
  delete process.env.ZCODE_STORAGE_DIR;
  process.env.ZCODE_DATA_BASE_DIR = join(tmpdir(), "zcode-advisor-decoy-base");
  t.after(() => {
    if (prevStorage === undefined) delete process.env.ZCODE_STORAGE_DIR;
    else process.env.ZCODE_STORAGE_DIR = prevStorage;
    if (prevBase === undefined) delete process.env.ZCODE_DATA_BASE_DIR;
    else process.env.ZCODE_DATA_BASE_DIR = prevBase;
  });
  assert.equal(
    resolveAdvisorSettingsPath(process.env),
    join(homedir(), ".zcode", "cli", "advisor.json"),
  );
});
