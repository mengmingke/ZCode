import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  bindPetOverlayScope,
  createDesktopPetSettings,
} from "../../packages/desktop/src/custom/pet-settings/index.ts";

const pet = {
  id: "main",
  name: "Pet",
  size: 462,
  position: { corner: "top-right", marginX: 24, marginY: 100, screenId: "secondary" },
  display: "desktop",
  fixedEnabled: false,
  workStatusEnabled: true,
  balanceEnabled: false,
  whisperPrompt: "fixture",
};

test("桌宠配置按字段合并，保留同层宠物，写入鉴权且处理损坏配置", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-pet-settings-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const runtimeFile = join(dir, "standalone-runtime.json");
  const bridge = createDesktopPetSettings(runtimeFile);
  assert.deepEqual(await bridge.read(), { status: "unavailable" });

  const token = "t".repeat(43);
  const other = { ...pet, id: "sidekick" };
  const config = { main: { pets: [pet, other] } };
  let rejectSave = false;
  let writes = 0;
  const server = createServer(async (req, res) => {
    if (req.url !== "/dsh-pet-7340/config") return res.writeHead(404).end();
    if (req.method === "PUT") {
      if (req.headers["x-dsh-pet-token"] !== token) return res.writeHead(403).end();
      if (rejectSave) return res.writeHead(409).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      config.main.pets = JSON.parse(Buffer.concat(chunks)).pets;
      writes++;
    }
    res.end(JSON.stringify(config));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await writeFile(runtimeFile, JSON.stringify({ port: server.address().port, token }));
  const initial = await bridge.read();
  assert.equal(initial.status, "ready");
  // 人设（whisperPrompt）与碎碎念开关（whisperEnabled）已不再暴露给表单；
  // 仍未公开的字段（如 balanceEnabled）继续被剥掉。
  assert.equal("whisperPrompt" in initial.pets[0], false);
  assert.equal("whisperEnabled" in initial.pets[0], false);
  assert.equal("balanceEnabled" in initial.pets[0], false);
  // 全局字段缺失时按内置默认兜底，表单据此提交完整对象。
  assert.deepEqual(initial.globals, {
    notificationsEnabled: true,
    confineToScreen: false,
    physics: {
      gravity: 1400,
      restitution: 0.78,
      groundFriction: 2.5,
      ceilingBounce: true,
      throwPower: 1,
      petCollision: false,
    },
    font: { family: "candy", size: 21, followPet: true },
  });
  const [width, position] = await Promise.all([
    bridge.update({ id: pet.id, changes: { size: 500 } }),
    bridge.update({ id: pet.id, changes: { position: { marginY: -10 } } }),
  ]);
  assert.equal(width.status, "ready");
  assert.equal(position.status, "ready");
  assert.deepEqual(config.main.pets, [
    { ...pet, size: 500, position: { ...pet.position, marginY: -10 } },
    other,
  ]);
  assert.deepEqual(await bridge.update({ id: pet.id, changes: { size: 0 } }), { status: "failed" });
  rejectSave = true;
  assert.deepEqual(await bridge.update({ id: pet.id, changes: { size: 700 } }), {
    status: "invalid-config",
  });
  assert.equal(writes, 2);
  // 已经在运行时启动直接返回 ready，不再另起进程。
  assert.deepEqual(await bridge.launch(), { status: "ready" });
});

test("桌宠未运行且找不到适配器时，启动返回 failed", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-pet-launch-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const runtimeFile = join(dir, "standalone-runtime.json");
  await writeFile(runtimeFile, JSON.stringify({ port: 1, token: "t".repeat(43) }));
  // 指向空目录，plugins.dirs 兜底也找不到适配器，避免回归检查真的拉起桌宠。
  const previousHome = process.env.ZCODE_HOME;
  process.env.ZCODE_HOME = dir;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ZCODE_HOME;
    else process.env.ZCODE_HOME = previousHome;
  });
  const bridge = createDesktopPetSettings(runtimeFile);
  assert.deepEqual(await bridge.launch(), { status: "failed" });
});

test("支持读取并更新外部角色配置（如 glm-fox），同时关闭余额功能", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-pet-extra-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const runtimeFile = join(dir, "standalone-runtime.json");
  const petDir = join(dir, "pet");
  await mkdir(petDir, { recursive: true });
  const fox = { ...pet, id: "glm-fox", name: "GLM小狐娘", display: "none", balanceEnabled: true };
  const extraFile = join(petDir, "glm-fox-config.json");
  await writeFile(extraFile, JSON.stringify({ pets: [fox] }, null, 2));

  const token = "t".repeat(43);
  const config = { main: { pets: [pet] }, "glm-fox": { pets: [fox] } };
  const displayCalls = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/dsh-pet-7340/config" && req.method === "GET") {
      return res.end(JSON.stringify(config));
    }
    if (req.url === "/dsh-pet-7340/config" && req.method === "PUT") {
      if (req.headers["x-dsh-pet-token"] !== token) return res.writeHead(403).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      config.main.pets = JSON.parse(Buffer.concat(chunks).toString("utf8")).pets;
      return res.end(JSON.stringify(config));
    }
    if (req.url === "/dsh-pet-7340/pet-display" && req.method === "POST") {
      if (req.headers["x-dsh-pet-token"] !== token) return res.writeHead(403).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      displayCalls.push(body);
      config["glm-fox"].pets[0] = { ...config["glm-fox"].pets[0], display: body.display };
      return res.end(JSON.stringify({ ok: true }));
    }
    return res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await writeFile(runtimeFile, JSON.stringify({ port: server.address().port, token }));

  const bridge = createDesktopPetSettings(runtimeFile);
  const initial = await bridge.read();
  assert.equal(initial.status, "ready");
  assert.deepEqual(
    initial.pets.map(({ id }) => id),
    ["main", "glm-fox"],
  );

  const updated = await bridge.update({
    id: "glm-fox",
    changes: { display: "desktop", size: 320 },
  });
  assert.equal(updated.status, "ready");
  assert.deepEqual(displayCalls, [{ id: "glm-fox", display: "desktop" }]);
  const savedExtra = JSON.parse(await readFile(extraFile, "utf8"));
  assert.equal(savedExtra.pets[0].display, "desktop");
  assert.equal(savedExtra.pets[0].size, 320);
  assert.equal(savedExtra.pets[0].balanceEnabled, false);
  // 角色显示排他：选中 fox 可见后，主配置蓝毛小女仆被隐藏。
  assert.equal(config.main.pets[0].display, "none");
});

test("宠物级新字段与全局字段一次写入；人设与碎碎念开关不再可写且原值保留", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-pet-globals-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const runtimeFile = join(dir, "standalone-runtime.json");
  const token = "t".repeat(43);
  const config = {
    main: {
      pets: [{ ...pet, whisperEnabled: true }],
      confineToScreen: false,
      notificationsEnabled: true,
      physics: {
        gravity: 1400,
        restitution: 0.78,
        groundFriction: 2.5,
        ceilingBounce: true,
        throwPower: 1,
        petCollision: false,
      },
      font: { family: "candy", size: 21, followPet: true },
      // 未暴露的顶层字段必须原样保留（host 只覆盖本次提交的键）。
      animationWeights: { idle: 10, turn: 5, move: 5 },
    },
  };
  const server = createServer(async (req, res) => {
    if (req.url !== "/dsh-pet-7340/config") return res.writeHead(404).end();
    if (req.method === "PUT") {
      if (req.headers["x-dsh-pet-token"] !== token) return res.writeHead(403).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      config.main = { ...config.main, ...body };
    }
    res.end(JSON.stringify(config));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await writeFile(runtimeFile, JSON.stringify({ port: server.address().port, token }));

  const bridge = createDesktopPetSettings(runtimeFile);
  const updated = await bridge.update({
    id: "main",
    changes: { name: "小狐娘" },
    globals: {
      confineToScreen: true,
      physics: {
        gravity: 900,
        restitution: 0.6,
        groundFriction: 3,
        ceilingBounce: false,
        throwPower: 1.2,
        petCollision: true,
      },
      font: { family: "kaiti", size: 24, followPet: false },
    },
  });
  assert.equal(updated.status, "ready");
  assert.equal(config.main.pets[0].name, "小狐娘");
  // 人设与碎碎念开关不再由表单编辑：配置里已有的这两个字段按未公开字段原样保留。
  assert.equal(config.main.pets[0].whisperPrompt, "fixture");
  assert.equal(config.main.pets[0].whisperEnabled, true);
  assert.equal(config.main.confineToScreen, true);
  assert.deepEqual(config.main.physics, {
    gravity: 900,
    restitution: 0.6,
    groundFriction: 3,
    ceilingBounce: false,
    throwPower: 1.2,
    petCollision: true,
  });
  assert.deepEqual(config.main.font, { family: "kaiti", size: 24, followPet: false });
  // 未暴露的顶层字段不被覆盖。
  assert.deepEqual(config.main.animationWeights, { idle: 10, turn: 5, move: 5 });
  // 回显：读回值带新全局字段与新宠物级字段。
  assert.equal(updated.globals.confineToScreen, true);
  assert.equal(updated.globals.font.family, "kaiti");
  assert.equal(updated.pets[0].name, "小狐娘");
  // 人设与碎碎念开关已从协议移除：提交这两个字段直接被拒，不写半段。
  assert.deepEqual(await bridge.update({ id: "main", changes: { whisperPrompt: "x" } }), {
    status: "failed",
  });
  assert.deepEqual(await bridge.update({ id: "main", changes: { whisperEnabled: false } }), {
    status: "failed",
  });
  // 非法全局值（host 整段校验口径）直接拒绝，不写半段。
  assert.deepEqual(
    await bridge.update({
      id: "main",
      changes: {},
      globals: {
        physics: {
          gravity: -1,
          restitution: 2,
          groundFriction: 0,
          ceilingBounce: true,
          throwPower: 1,
          petCollision: false,
        },
      },
    }),
    { status: "failed" },
  );
});

test("显示范围转发给 pet-overlay 控制器；内置 overlay 未起时不可用", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zcode-pet-scope-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const bridge = createDesktopPetSettings(join(dir, "standalone-runtime.json"));
  t.after(() => bindPetOverlayScope(undefined));

  // 没有绑定控制器（内置 overlay 未起）：读写都报 unavailable，不写任何配置。
  assert.deepEqual(await bridge.readScope(), { status: "unavailable" });
  assert.deepEqual(await bridge.updateScope({ appOnly: true }), { status: "unavailable" });

  let running = true;
  let stored = { appOnly: false };
  const calls = [];
  bindPetOverlayScope({
    isRunning: () => running,
    readScope: () => stored,
    updateScope: (input) => {
      calls.push(input);
      stored = input;
      return stored;
    },
  });
  assert.deepEqual(await bridge.readScope(), { status: "ready", scope: { appOnly: false } });
  assert.deepEqual(await bridge.updateScope({ appOnly: true }), {
    status: "ready",
    scope: { appOnly: true },
  });
  assert.deepEqual(calls, [{ appOnly: true }]);
  // 非法入参不转发。
  assert.deepEqual(await bridge.updateScope({ appOnly: "yes" }), { status: "failed" });
  assert.equal(calls.length, 1);
  // 控制器未运行（窗口未建）时同样不可用。
  running = false;
  assert.deepEqual(await bridge.readScope(), { status: "unavailable" });
  assert.deepEqual(await bridge.updateScope({ appOnly: false }), { status: "unavailable" });
});
