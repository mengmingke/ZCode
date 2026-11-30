import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  DesktopPetSettingsChannels,
  desktopPetSettingsSchema,
  desktopPetUpdateSchema,
  type DesktopPetLaunchResult,
  type DesktopPetSettingsResult,
} from "@zcode/shared";
import type { DesktopPetSettingsPort } from "./contract.js";

const CONFIG_PATH = "/dsh-pet-7340/config";
const MAX_CONFIG_BYTES = 1024 * 1024;
const LAUNCH_TIMEOUT_MS = 20_000;
const LAUNCH_POLL_MS = 500;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Runtime = { port: number; token: string };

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

async function requestConfig(runtime: Runtime, body?: string): Promise<unknown> {
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: runtime.port,
        path: CONFIG_PATH,
        method: body === undefined ? "GET" : "PUT",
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

function parsePets(config: unknown) {
  const pets = (config as { main?: { pets?: unknown } } | null)?.main?.pets;
  if (!Array.isArray(pets) || pets.length === 0) throw new Error("failed");
  const settings = pets.map((pet) => desktopPetSettingsSchema.parse(pet));
  if (new Set(settings.map(({ id }) => id)).size !== settings.length) throw new Error("failed");
  return { pets, settings };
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
        if (typeof dir === "string") roots.push(join(dirname(dir), "node_modules", "dsh-pet"));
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
      return { status: "ready", pets: parsePets(await requestConfig(runtime)).settings };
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
            changes: { position, ...fields },
          } = parsed.data;
          const { pets, settings } = parsePets(await requestConfig(runtime));
          const index = settings.findIndex((pet) => pet.id === id);
          if (index === -1) return { status: "failed" };
          const original = pets[index];
          pets[index] = {
            ...original,
            ...fields,
            // 表单只读公开字段，保存时要保留桌宠配置中的其他字段。
            ...(position ? { position: { ...original.position, ...position } } : {}),
          };
          const saved = await requestConfig(runtime, JSON.stringify({ pets }));
          return { status: "ready", pets: parsePets(saved).settings };
        } catch (error) {
          return configFailure(error);
        }
      });
      pendingWrite = result;
      return result;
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
}
