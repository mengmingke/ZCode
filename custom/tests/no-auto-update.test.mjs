// 自定义构建禁用自动更新的回归检查。规则见 docs/custom/no-auto-update.md。
// 运行：node --import tsx --test custom/tests/no-auto-update.test.mjs
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

const DEFINE = "__ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED__";

test("未注入 define 时常量为 false，官方行为不变", async () => {
  const { ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED } = await import("../../packages/shared/src/env.ts");
  assert.equal(ZCODE_CUSTOM_AUTO_UPDATE_SUPPRESSED, false);
});

test("更新入口：正式身份默认显示，Preview 或自定义构建不显示", async () => {
  const { shouldShowDesktopUpdateEntry } =
    await import("../../packages/ui/src/lib/desktopUpdateMenu.ts");
  assert.equal(shouldShowDesktopUpdateEntry("production", false), true);
  assert.equal(shouldShowDesktopUpdateEntry("preview", false), false);
  assert.equal(shouldShowDesktopUpdateEntry("production", true), false);
  assert.equal(shouldShowDesktopUpdateEntry(), false);
});

test("tsup 的每个 bundle 都注入压制常量", async () => {
  const { default: config } = await import("../../packages/desktop/tsup.config.ts");
  const configs = Array.isArray(config) ? config : [config];
  assert.ok(configs.length > 0);
  for (const entry of configs) {
    assert.equal(entry.define?.[DEFINE], "true", `tsup ${entry.name} 缺少 ${DEFINE}`);
  }
});

test("renderer 的 vite 配置注入压制常量", async () => {
  const { loadConfigFromFile } = await import("vite");
  const desktopRoot = resolve(import.meta.dirname, "../../packages/desktop");
  const result = await loadConfigFromFile(
    { command: "serve", mode: "development", isPreview: false, isSsrBuild: false },
    resolve(desktopRoot, "vite.config.ts"),
    desktopRoot,
    "silent",
  );
  assert.equal(result?.config.define?.[DEFINE], "true");
});
