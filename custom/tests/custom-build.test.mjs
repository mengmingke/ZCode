// 自定义构建标识的回归检查。规则见 CUSTOM.md 第 12 节。
// 运行：node --import tsx --test custom/tests/custom-build.test.mjs
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

const DEFINE = "__ZCODE_CUSTOM_BUILD__";

test("未注入 define 的环境里 ZCODE_CUSTOM_BUILD 为 false，自定义入口全部关闭", async () => {
  const { ZCODE_CUSTOM_BUILD } = await import("../../packages/shared/src/env.ts");
  assert.equal(ZCODE_CUSTOM_BUILD, false);
});

test("tsup 的每个 bundle 都注入自定义构建标识", async () => {
  const { default: config } = await import("../../packages/desktop/tsup.config.ts");
  const configs = Array.isArray(config) ? config : [config];
  assert.ok(configs.length > 0);
  for (const entry of configs) {
    assert.equal(entry.define?.[DEFINE], "true", `tsup ${entry.name} 缺少 ${DEFINE}`);
  }
});

test("renderer 的 vite 配置注入自定义构建标识", async () => {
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

test("自定义入口在调用处用 ZCODE_CUSTOM_BUILD 做了编译期开关", async () => {
  // 未注入时这些 JSX 应被整段摇掉，官方构建不渲染自定义 UI。
  // 状态栏的接缝由 custom/tests/model-status-bar.test.mjs 核对。
  const { readFileSync } = await import("node:fs");
  const read = (path) => readFileSync(resolve(import.meta.dirname, "../..", path), "utf8");
  assert.match(
    read("packages/ui/src/SettingsPage.tsx"),
    /ZCODE_CUSTOM_BUILD && activeSection === "custom"\s*\? \(\s*<CustomSettingsSection\b/,
  );
  assert.match(
    read("packages/ui/src/settings/settingsPageConfig.ts"),
    /if \(ZCODE_CUSTOM_BUILD && isDesktop\) \{\s*settingsSections\.push\(\{ id: "custom"/,
  );
});
