import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  DESKTOP_PET_GLOBALS_DEFAULTS,
  DesktopPetSettingsChannels,
  desktopPetFontSchema,
  desktopPetPhysicsSchema,
  desktopPetScopeSchema,
  desktopPetSettingsSchema,
  desktopPetUpdateSchema,
  type DesktopPetGlobals,
  type DesktopPetLaunchResult,
  type DesktopPetScope,
  type DesktopPetScopeResult,
  type DesktopPetSettingsResult,
} from "@zcode/shared";
import type { DesktopPetSettingsPort } from "./contract.js";

const CONFIG_PATH = "/dsh-pet-7340/config";
const PET_DISPLAY_PATH = "/dsh-pet-7340/pet-display";
const MAX_CONFIG_BYTES = 1024 * 1024;
const LAUNCH_TIMEOUT_MS = 20_000;
const LAUNCH_POLL_MS = 500;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Runtime = { port: number; token: string };

/**
 * 显示范围（appOnly）的状态所有者是 pet-overlay（窗口模块）；本模块只转发设置页命令，
 * 不落副本。main 接缝在创建 controller 后调用 bindPetOverlayScope 注入。
 *
 * 这里用结构化最小接口而不是 import pet-overlay 的控制器类型：本模块有独立 tsconfig
 * （rootDir 限定在 src/custom/pet-settings），跨 project 类型导入会被 tsc 判为越界。
 */
interface PetOverlayScopeBinding {
  isRunning(): boolean;
  readScope(): DesktopPetScope;
  updateScope(input: DesktopPetScope): DesktopPetScope;
}

let overlayScope: PetOverlayScopeBinding | undefined;

export function bindPetOverlayScope(controller: PetOverlayScopeBinding | undefined): void {
  overlayScope = controller;
}

async function readRuntime(runtimeFile: string): Promise<Runtime | undefined> {
  try {
    const { port, token } = JSON.parse(await readFile(runtimeFile, "utf8"));
    if (
      Number.isInteger(port) &&
      port > 0 &&
      port <= 65535 &&
      /^[-\w]{43}$/.test(token) &&
      typeof token === "string"
    ) {
      return { port, token };
    }
  } catch {
    // 桌宠退出时会删除运行文件，启动期间也可能暂时未写完。
  }
}

async function requestPetApi(
  runtime: Runtime,
  path: string,
  method: "GET" | "PUT" | "POST",
  body?: string,
): Promise<unknown> {
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: runtime.port,
        path,
        method,
        agent: false,
        signal: AbortSignal.timeout(2000),
        headers:
          body === undefined
            ? undefined
            : {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(body),
                "x-dsh-pet-token": runtime.token,
              },
      },
      resolve,
    );
    req.on("error", reject);
    req.end(body);
  });

  if (response.statusCode !== 200) {
    response.destroy();
    if (response.statusCode === 409) throw new Error("invalid-config");
    throw new Error("failed");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > MAX_CONFIG_BYTES) throw new Error("failed");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const requestConfig = (runtime: Runtime, body?: string) =>
  requestPetApi(runtime, CONFIG_PATH, body === undefined ? "GET" : "PUT", body);

type RawPet = Record<string, unknown> & { id?: unknown; position?: Record<string, unknown> };

function parsePets(config: unknown) {
  if (!config || typeof config !== "object") throw new Error("failed");
  const entries = Object.entries(config as Record<string, unknown>).sort(([a], [b]) =>
    a === "main" ? -1 : b === "main" ? 1 : a.localeCompare(b),
  );
  const byEntry = new Map<string, RawPet[]>();
  const settings: Array<ReturnType<typeof desktopPetSettingsSchema.parse>> = [];
  const ownerOf = new Map<string, { entry: string; index: number }>();

  for (const [entry, value] of entries) {
    const pets = (value as { pets?: unknown } | null)?.pets;
    if (!Array.isArray(pets) || pets.length === 0) continue;
    const rawPets = pets as RawPet[];
    byEntry.set(entry, rawPets);
    rawPets.forEach((pet, index) => {
      const parsed = desktopPetSettingsSchema.parse(pet);
      if (ownerOf.has(parsed.id)) throw new Error("failed");
      ownerOf.set(parsed.id, { entry, index });
      settings.push(parsed);
    });
  }
  if (settings.length === 0) throw new Error("failed");
  return { byEntry, settings, ownerOf };
}

/**
 * 全局字段（通知 / 锁定当前屏幕 / 物理 / 字体）只认 main 条目——host 把用户层写在
 * main-config.jsonc 顶层的值当作所有条目的默认值，渲染端也只读 merged.main.*。
 * host 的 GET 已把非法值归一为内置默认，这里再兜一层：某段解析不了就用内置默认，
 * 避免一个坏字段把整个桌宠面板打不开（写入时表单始终提交完整对象，不会写出半段）。
 */
function parseGlobals(config: unknown): DesktopPetGlobals {
  const main = (config as { main?: Record<string, unknown> } | null)?.main;
  const raw = main && typeof main === "object" ? main : {};
  const physics = desktopPetPhysicsSchema.safeParse(
    raw.physics ?? DESKTOP_PET_GLOBALS_DEFAULTS.physics,
  );
  const font = desktopPetFontSchema.safeParse(raw.font ?? DESKTOP_PET_GLOBALS_DEFAULTS.font);
  return {
    notificationsEnabled:
      typeof raw.notificationsEnabled === "boolean"
        ? raw.notificationsEnabled
        : DESKTOP_PET_GLOBALS_DEFAULTS.notificationsEnabled,
    confineToScreen:
      typeof raw.confineToScreen === "boolean"
        ? raw.confineToScreen
        : DESKTOP_PET_GLOBALS_DEFAULTS.confineToScreen,
    physics: physics.success ? physics.data : DESKTOP_PET_GLOBALS_DEFAULTS.physics,
    font: font.success ? font.data : DESKTOP_PET_GLOBALS_DEFAULTS.font,
  };
}

function configFailure(error: unknown): DesktopPetSettingsResult {
  if (error instanceof Error && error.message === "invalid-config")
    return { status: "invalid-config" };
  if ((error as NodeJS.ErrnoException)?.code === "ECONNREFUSED") return { status: "unavailable" };
  return { status: "failed" };
}

/**
 * 找到本机 dsh-pet 独立模式入口。优先用运行文件里 dsh-pet 自己写的 pluginRoot（退出后可能仍在），
 * 否则扫 CLI 配置 plugins.dirs 里登记的适配器目录。只接受真实存在的 standalone.js，不接受渲染层传路径。
 */
async function discoverStandalone(
  runtimeFile: string,
): Promise<{ path: string; cwd: string } | undefined> {
  const roots: string[] = [];
  try {
    const raw = JSON.parse(await readFile(runtimeFile, "utf8")) as { pluginRoot?: unknown };
    if (typeof raw.pluginRoot === "string") roots.push(raw.pluginRoot);
  } catch {
    // 运行文件可能已被清理，落到 plugins.dirs 兜底。
  }
  try {
    const configHome = process.env.ZCODE_HOME || join(homedir(), ".zcode");
    const config = JSON.parse(await readFile(join(configHome, "cli", "config.json"), "utf8")) as {
      plugins?: { dirs?: unknown };
    };
    const dirs = config.plugins?.dirs;
    if (Array.isArray(dirs)) {
      for (const dir of dirs) {
        if (typeof dir === "string") {
          // 兼容扁平插件目录（glm-fox-pet）与嵌套 plugin/ 目录（zcode-pet/plugin）。
          roots.push(join(dir, "node_modules", "dsh-pet"));
          roots.push(join(dirname(dir), "node_modules", "dsh-pet"));
        }
      }
    }
  } catch {
    // 没有 CLI 配置或读不到时，仅靠运行文件。
  }
  for (const root of roots) {
    const path = join(root, "lib", "standalone.js");
    if (existsSync(path)) return { path, cwd: dirname(dirname(root)) };
  }
  return undefined;
}

export function createDesktopPetSettings(runtimeFile: string): DesktopPetSettingsPort {
  let pendingWrite: Promise<unknown> = Promise.resolve();
  let pendingLaunch: Promise<DesktopPetLaunchResult> | null = null;
  const read = async (): Promise<DesktopPetSettingsResult> => {
    const runtime = await readRuntime(runtimeFile);
    if (!runtime) return { status: "unavailable" };
    try {
      const config = await requestConfig(runtime);
      return {
        status: "ready",
        pets: parsePets(config).settings,
        globals: parseGlobals(config),
      };
    } catch (error) {
      return configFailure(error);
    }
  };
  const launch = (): Promise<DesktopPetLaunchResult> => {
    if (pendingLaunch) return pendingLaunch;
    pendingLaunch = (async (): Promise<DesktopPetLaunchResult> => {
      try {
        if ((await read()).status === "ready") return { status: "ready" };
        const found = await discoverStandalone(runtimeFile);
        if (!found) return { status: "failed" };
        // 以纯 Node 方式跑独立模式宿主；它自己再唤起 ~/.dsh/electron 的桌宠窗口。
        const child = spawn(process.execPath, [found.path], {
          cwd: found.cwd,
          detached: true,
          stdio: "ignore",
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        });
        child.unref();
        const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
        while (Date.now() < deadline) {
          await delay(LAUNCH_POLL_MS);
          if ((await read()).status === "ready") return { status: "ready" };
        }
        return { status: "failed" };
      } catch {
        return { status: "failed" };
      } finally {
        pendingLaunch = null;
      }
    })();
    return pendingLaunch;
  };
  return {
    read,
    launch,
    update(input) {
      const parsed = desktopPetUpdateSchema.safeParse(input);
      if (!parsed.success) return Promise.resolve({ status: "failed" });
      const result = pendingWrite.then(async (): Promise<DesktopPetSettingsResult> => {
        const runtime = await readRuntime(runtimeFile);
        if (!runtime) return { status: "unavailable" };
        try {
          const {
            id,
            changes: { position, whisperPrompt, ...fields },
            globals,
          } = parsed.data;
          const config = await requestConfig(runtime);
          const { byEntry, ownerOf } = parsePets(config);
          const owner = ownerOf.get(id);
          if (!owner) return { status: "failed" };
          const pets = byEntry.get(owner.entry);
          if (!pets) return { status: "failed" };
          const original = pets[owner.index];
          if (!original) return { status: "failed" };
          const updatedPet: RawPet = {
            ...original,
            ...fields,
            // 桌宠余额功能已停用，保存时统一关闭。
            balanceEnabled: false,
            // 表单只读公开字段，保存时要保留桌宠配置中的其他字段。
            ...(position ? { position: { ...original.position, ...position } } : {}),
          };
          // 实例级人设：null = 清除（回落条目级人设），字符串 = 覆盖。
          if (whisperPrompt === null) delete updatedPet.whisperPrompt;
          else if (typeof whisperPrompt === "string") updatedPet.whisperPrompt = whisperPrompt;
          // 角色显示排他：显式把某只设为可见时其余宠物隐藏，避免两只同时出现。
          const showRequested = typeof fields.display === "string" && fields.display !== "none";
          if (owner.entry === "main") {
            pets[owner.index] = updatedPet;
            if (showRequested) {
              for (let i = 0; i < pets.length; i++) {
                const other = pets[i];
                if (i !== owner.index && other) pets[i] = { ...other, display: "none" };
              }
            }
            // 全局字段与宠物级更改合并成一次写入（host 对 physics / font 整段校验）。
            const saved = await requestConfig(runtime, JSON.stringify({ pets, ...globals }));
            return {
              status: "ready",
              pets: parsePets(saved).settings,
              globals: parseGlobals(saved),
            };
          }
          // 外部角色配置（pet/<entry>-config.json）：写回原文件后通过 pet-display 触发桌面端热重载。
          const extraPath = join(dirname(runtimeFile), "pet", `${owner.entry}-config.json`);
          const extraRaw = JSON.parse(await readFile(extraPath, "utf8")) as { pets?: RawPet[] };
          if (!Array.isArray(extraRaw.pets)) return { status: "failed" };
          const extraIndex = extraRaw.pets.findIndex((item) => item.id === id);
          const extraOriginal = extraIndex === -1 ? undefined : extraRaw.pets[extraIndex];
          if (!extraOriginal) return { status: "failed" };
          extraRaw.pets[extraIndex] = {
            ...extraOriginal,
            ...fields,
            balanceEnabled: false,
            ...(position ? { position: { ...extraOriginal.position, ...position } } : {}),
          };
          if (whisperPrompt === null) delete extraRaw.pets[extraIndex].whisperPrompt;
          else if (typeof whisperPrompt === "string")
            extraRaw.pets[extraIndex].whisperPrompt = whisperPrompt;
          await writeFile(extraPath, `${JSON.stringify(extraRaw, null, 2)}\n`, "utf8");
          const nextDisplay = updatedPet.display;
          if (typeof nextDisplay === "string") {
            await requestPetApi(
              runtime,
              PET_DISPLAY_PATH,
              "POST",
              JSON.stringify({ id, display: nextDisplay }),
            );
          }
          // 主层：全局字段 + 外部角色显式可见时隐藏主配置宠物（同一时间只显示选中的一只）。
          const mainPets = byEntry.get("main");
          const nextMain =
            showRequested && mainPets?.length
              ? mainPets.map((pet) => ({ ...pet, display: "none" }))
              : mainPets;
          if (nextMain?.length && (globals || showRequested)) {
            await requestConfig(runtime, JSON.stringify({ pets: nextMain, ...globals }));
          }
          const latest = await requestConfig(runtime);
          return {
            status: "ready",
            pets: parsePets(latest).settings,
            globals: parseGlobals(latest),
          };
        } catch (error) {
          return configFailure(error);
        }
      });
      pendingWrite = result;
      return result;
    },
    async readScope(): Promise<DesktopPetScopeResult> {
      // 内置 overlay 未起（无窗口）时该开关无意义：报 unavailable，设置页置灰并说明原因。
      if (!overlayScope || !overlayScope.isRunning()) return { status: "unavailable" };
      try {
        return { status: "ready", scope: overlayScope.readScope() };
      } catch {
        return { status: "failed" };
      }
    },
    async updateScope(input: DesktopPetScope): Promise<DesktopPetScopeResult> {
      if (!overlayScope || !overlayScope.isRunning()) return { status: "unavailable" };
      const parsed = desktopPetScopeSchema.safeParse(input);
      if (!parsed.success) return { status: "failed" };
      try {
        return { status: "ready", scope: overlayScope.updateScope(parsed.data) };
      } catch {
        return { status: "failed" };
      }
    },
    async openMaidGuide() {
      // 懒加载 electron：本模块在 node 回归测试中被导入，顶层 value-import 会破坏测试。
      const { shell } = await import("electron");
      // 随包发布的指引优先；开发态回落仓库 docs。
      const candidates = [
        join(process.resourcesPath ?? "", "tools", "pet-runtime", "maid-guide.md"),
        join(process.cwd(), "docs", "custom", "pet-maid-install.md"),
      ];
      const guide = candidates.find((p) => existsSync(p));
      if (!guide) return { success: false, error: "maid guide not found" };
      const error = await shell.openPath(guide);
      return { success: error === "", error: error || undefined };
    },
    async openConfigDir() {
      const { shell } = await import("electron");
      const dir = dirname(runtimeFile);
      mkdirSync(dir, { recursive: true });
      const error = await shell.openPath(dir);
      return { success: error === "", error: error || undefined };
    },
  };
}

export function registerDesktopPetSettingsIpc(
  ipc: IpcMain,
  isAppFrame: (event: IpcMainInvokeEvent) => boolean,
) {
  const home =
    process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || homedir(), ".dsh");
  const settings = createDesktopPetSettings(join(home, "dsh-pet", "standalone-runtime.json"));
  ipc.handle(DesktopPetSettingsChannels.Read, (event) =>
    isAppFrame(event) ? settings.read() : { status: "failed" },
  );
  ipc.handle(DesktopPetSettingsChannels.Update, (event, input) =>
    isAppFrame(event) ? settings.update(input) : { status: "failed" },
  );
  ipc.handle(DesktopPetSettingsChannels.Launch, (event) =>
    isAppFrame(event) ? settings.launch() : { status: "failed" },
  );
  ipc.handle(DesktopPetSettingsChannels.OpenMaidGuide, (event) =>
    isAppFrame(event) ? settings.openMaidGuide() : { success: false },
  );
  ipc.handle(DesktopPetSettingsChannels.OpenConfigDir, (event) =>
    isAppFrame(event) ? settings.openConfigDir() : { success: false },
  );
  ipc.handle(DesktopPetSettingsChannels.ScopeRead, (event) =>
    isAppFrame(event) ? settings.readScope() : { status: "failed" },
  );
  ipc.handle(DesktopPetSettingsChannels.ScopeUpdate, (event, input) =>
    isAppFrame(event) ? settings.updateScope(input) : { status: "failed" },
  );
}
