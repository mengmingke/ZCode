import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { registerPetHookPlugin } from "../../packages/desktop/src/custom/pet-overlay/hook-registration.ts";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "zcode-pet-hook-reg-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const hookDir = join(dir, "tools", "pet-runtime", "hook-plugin");
  await mkdir(join(hookDir, "hooks"), { recursive: true });
  await writeFile(join(hookDir, "hooks", "hooks.json"), "{}");
  const configPath = join(dir, "cli", "config.json");
  await mkdir(join(dir, "cli"), { recursive: true });
  return { dir, hookDir, configPath };
}

test("首次注册建最小配置；重复注册幂等不重写", async (t) => {
  const { hookDir, configPath } = await fixture(t);
  assert.equal(registerPetHookPlugin(configPath, hookDir), true);
  const first = JSON.parse(await readFile(configPath, "utf8"));
  assert.deepEqual(first.plugins.dirs, [hookDir]);
  const mtime = (await readFile(configPath, "utf8")).length;
  assert.equal(registerPetHookPlugin(configPath, hookDir), false);
  assert.equal((await readFile(configPath, "utf8")).length, mtime);
});

test("保留用户既有配置字段与目录，清理失效旧安装路径", async (t) => {
  const { dir, hookDir, configPath } = await fixture(t);
  const stale = join(dir, "old-install", "pet-runtime", "hook-plugin");
  const userDir = join(dir, "my-plugins");
  await mkdir(userDir, { recursive: true });
  await writeFile(
    configPath,
    JSON.stringify({ theme: "dark", plugins: { dirs: [userDir, stale], other: 1 } }),
  );
  assert.equal(registerPetHookPlugin(configPath, hookDir), true);
  const next = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(next.theme, "dark");
  assert.equal(next.plugins.other, 1);
  assert.deepEqual(next.plugins.dirs, [userDir, hookDir]);
});

test("损坏配置不覆盖；hook 素材缺失不注册", async (t) => {
  const { dir, hookDir, configPath } = await fixture(t);
  await writeFile(configPath, "{ broken json");
  assert.equal(registerPetHookPlugin(configPath, hookDir), false);
  assert.equal(await readFile(configPath, "utf8"), "{ broken json");
  assert.equal(registerPetHookPlugin(configPath, join(dir, "missing")), false);
});