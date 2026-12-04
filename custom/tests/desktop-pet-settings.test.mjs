import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDesktopPetSettings } from "../../packages/desktop/src/custom/pet-settings/index.ts";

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
  assert.equal("whisperPrompt" in initial.pets[0], false);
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

