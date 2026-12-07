import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";

// 入睡链接线（r11）四件套对齐：模板 sleep 配置、三段素材、部署 revision、渲染端补丁。
// 任何一处漂移（素材改名/模板字段丢失/revision 忘了 bump/补丁丢失）都会在这里失败。

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const template = JSON.parse(
  readFileSync(join(root, "custom", "pet", "glm-fox", "config.template.json"), "utf8"),
);

test("模板登记入睡链配置且三段素材齐全", () => {
  const sleep = template.animations?.sleep;
  assert.ok(sleep, "config.template.json 缺 animations.sleep");
  assert.ok(Number.isFinite(sleep.after) && sleep.after >= 30, "sleep.after 应为 ≥30 的秒数");
  for (const key of ["enter", "loop", "wake"]) {
    assert.ok(typeof sleep[key] === "string" && sleep[key].length > 0, `sleep.${key} 应为非空动画名`);
    assert.ok(
      existsSync(join(root, "custom", "pet", "glm-fox", "webm", `${sleep[key]}.webm`)),
      `随包素材缺失：${sleep[key]}.webm`,
    );
  }
});

test("部署 revision 与渲染端补丁在位", () => {
  const index = readFileSync(join(root, "packages", "desktop", "src", "custom", "pet-overlay", "index.ts"), "utf8");
  assert.match(index, /deployRevision = `\$\{version\}:r11`/);
  const prepare = readFileSync(join(root, "packages", "desktop", "scripts", "prepare-pet-runtime.mjs"), "utf8");
  assert.ok(prepare.includes("export function patchSleepChain"), "patchSleepChain 应在 prepare 脚本中");
  // 唤醒必须校验睡姿仍在台上（enter/loop），防止 workStatus 顶替后从站姿硬跳睡姿起手。
  assert.ok(
    prepare.includes("this.anim === this.sleep.enter || this.anim === this.sleep.loop"),
    "唤醒应校验当前动画仍为睡姿",
  );
});
