import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildFoxMainConfig } from "../../packages/desktop/src/custom/pet-overlay/fox-config.ts";
import { IMPLEMENTED_ACTIONS } from "../pet/glm-fox/install-glm-fox.mjs";

const foxRoot = join(import.meta.dirname, "..", "pet", "glm-fox");
const template = JSON.parse(readFileSync(join(foxRoot, "config.template.json"), "utf8"));

test("内置 fox 模板：基础池动画不进 events 池，否则随机链被 isEventAnim 短路成死待机", () => {
  const eventAnims = new Set(Object.values(template.animations.events).flat());
  for (const pool of ["idle", "turn", "drag", "clicks"]) {
    for (const anim of template.animations[pool]) {
      assert.equal(eventAnims.has(anim), false, `${pool} 动画「${anim}」出现在 events 池`);
    }
  }
});

test("turn 池只放真正的转向片段「东张西望」且权重为 5；会循环播放的素材都登记了闭环窗口", () => {
  // 回归：turn 曾复用「待机呼吸」。渲染端 handleEnded 见到 turn 池里的动画播完就翻朝向，于是每段待机
  // 播完小狐娘都镜像一次，叠加 180ms 交叉淡化就是循环接缝处的半透明重影。
  // 2026-12-04 d1 东张西望到位后放回 turn：单次播放、播完回自然站姿，翻朝向才是「转身」。
  assert.deepEqual(template.animations.turn, ["东张西望"]);
  assert.equal(template.animationWeights.turn, 5);

  // 会循环播放的只有两处：待机池、非终态工作状态档（思考 / 忙碌 / 等待，单候选走原生 loop）。
  const byName = new Map(IMPLEMENTED_ACTIONS.map((action) => [action.name, action]));
  const workStatus = template.animations.events.workStatus;
  for (const name of [...template.animations.idle, workStatus[0], workStatus[1], workStatus[3]]) {
    assert.ok(byName.get(name)?.loop, `循环播放的「${name}」缺闭环窗口，整片循环接缝会闪`);
  }
});

test("内置 fox 模板：所有入池动作都有随包 webm 素材", () => {
  const webm = new Set(readdirSync(join(foxRoot, "webm")).map((f) => f.replace(/\.webm$/, "")));
  const a = template.animations;
  const pooled = [
    ...a.idle,
    ...a.turn,
    ...a.drag,
    ...a.clicks,
    ...a.moves.actions.map((m) => m.name),
    ...a.categories.flatMap((c) => c.actions),
    ...Object.values(a.events).flat(),
  ];
  for (const anim of new Set(pooled)) assert.ok(webm.has(anim), `动作「${anim}」缺少 webm`);
});

test("首次部署写完整模板；重部署保留用户改过的宠物字段，id 强制为 glm-fox", () => {
  const first = buildFoxMainConfig(template);
  assert.equal(first.pets[0].id, "glm-fox");
  assert.equal(first.pets[0].display, "desktop");
  assert.deepEqual(first.animations, template.animations);
  // 人设（whisperPrompt）不再随模板部署：桌宠没有 AI 对话能力，设置页也没有该入口。
  assert.equal("whisperPrompt" in template, false);
  assert.equal("whisperPrompt" in first, false);
  // 碎碎念同样依赖模型：模板默认关闭（r10），自动轮询不再空转失败。
  assert.equal(template.pets[0].whisperEnabled, false);
  assert.equal(first.pets[0].whisperEnabled, false);

  const previous = {
    id: "glm-fox",
    size: 462,
    display: "none",
    fixedEnabled: true,
    position: { corner: "top-left", marginX: 1, marginY: 2 },
    balanceEnabled: true,
    whisperEnabled: false,
  };
  const next = buildFoxMainConfig(template, previous);
  assert.equal(next.pets[0].size, 462);
  assert.equal(next.pets[0].display, "none");
  assert.equal(next.pets[0].fixedEnabled, true);
  assert.deepEqual(next.pets[0].position, previous.position);
  // 不在可调名单里的字段以模板为准（余额功能必须保持关闭）。
  assert.equal(next.pets[0].balanceEnabled, false);
  assert.equal(next.pets[0].whisperEnabled, template.pets[0].whisperEnabled);
  assert.deepEqual(next.animations, template.animations);
});