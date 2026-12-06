import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  AdvisorSettingsChannels,
  advisorSettingsSchema,
  advisorSettingsUpdateSchema,
  defaultAdvisorSettings,
  type AdvisorSettings,
  type AdvisorSettingsResult,
} from "@zcode/shared";
import type { AdvisorSettingsPort, AdvisorSettingsUpdate } from "./contract.js";

/**
 * 顾问配置文件路径。与 core 读取侧逐字一致：存储根 `ZCODE_STORAGE_DIR` 优先，否则 `homedir()/.zcode`，
 * 目录名已经是 `cli` 时直接使用，否则补一层 `cli`。
 * 修复（2026-12-05）：不再回退 `ZCODE_DATA_BASE_DIR`——CLI 存储根（sea-runtime-tools.ts）从不读该键，
 * 旧实现会让 agent 读取侧与桌面写入侧/CLI 存储分叉（详见 core settings.ts 注释）。
 */
export function resolveAdvisorSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  const storageRoot = env.ZCODE_STORAGE_DIR?.trim() || join(homedir(), ".zcode");
  const cliRoot = basename(storageRoot) === "cli" ? storageRoot : join(storageRoot, "cli");
  return join(cliRoot, "advisor.json");
}

/** 复制一层嵌套对象，避免把默认值或磁盘上的对象直接交出去被调用方就地改写。 */
function cloneSettings(settings: AdvisorSettings): AdvisorSettings {
  return {
    ...settings,
    model: { ...settings.model },
    fastTier: { ...settings.fastTier },
    deepTier: { ...settings.deepTier },
    commitmentTier: { ...settings.commitmentTier },
    timeoutMs: { ...settings.timeoutMs },
  };
}

async function readSettingsFile(path: string): Promise<AdvisorSettingsResult> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    // 文件不存在是“还没配置”，不是错误；其余 IO 错误才是 failed。
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return { status: "missing" };
    return { status: "failed" };
  }
  try {
    const parsed = advisorSettingsSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return { status: "invalid" };
    return { status: "ready", settings: parsed.data };
  } catch {
    // JSON 非法同样算损坏配置：core 侧会降级为默认关闭，这里提示修复。
    return { status: "invalid" };
  }
}

let tempCounter = 0;

/** 先写临时文件再 rename，避免读到写了一半的配置。 */
async function writeSettingsFile(path: string, settings: AdvisorSettings): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  tempCounter += 1;
  const tempPath = `${path}.${process.pid}.${tempCounter}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
    await rename(tempPath, path);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * 桌面主进程侧的顾问配置端口。
 *
 * 读不做串行化（只读文件）；写串行化，并发更新按 promise 链排队，后到的更新读到前一次的结果再合并。
 */
export function createDesktopAdvisorSettings(options: { path?: string } = {}): AdvisorSettingsPort {
  const filePath = () => options.path ?? resolveAdvisorSettingsPath();
  let pendingWrite: Promise<unknown> = Promise.resolve();
  return {
    read: () => readSettingsFile(filePath()),
    update(input: AdvisorSettingsUpdate): Promise<AdvisorSettingsResult> {
      const parsed = advisorSettingsUpdateSchema.safeParse(input);
      // 入参非法时直接返回，不落盘，避免把坏配置写进文件。
      if (!parsed.success) return Promise.resolve({ status: "invalid" });
      const result = pendingWrite.then(async (): Promise<AdvisorSettingsResult> => {
        const path = filePath();
        const current = await readSettingsFile(path);
        // 缺失或损坏时以默认配置为底；损坏文件保存一次即可修复。
        const base =
          current.status === "ready"
            ? cloneSettings(current.settings)
            : cloneSettings(defaultAdvisorSettings);
        // 顶层键合并：各嵌套对象整体替换，不做深合并。
        const merged = advisorSettingsSchema.safeParse({ ...base, ...parsed.data });
        if (!merged.success) return { status: "invalid" };
        try {
          await writeSettingsFile(path, merged.data);
          return { status: "ready", settings: merged.data };
        } catch {
          return { status: "failed" };
        }
      });
      pendingWrite = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

export function registerDesktopAdvisorSettingsIpc(
  ipc: IpcMain,
  isAppFrame: (event: IpcMainInvokeEvent) => boolean,
) {
  const settings = createDesktopAdvisorSettings();
  ipc.handle(AdvisorSettingsChannels.Read, (event) =>
    isAppFrame(event) ? settings.read() : { status: "failed" },
  );
  ipc.handle(AdvisorSettingsChannels.Update, (event, input) =>
    isAppFrame(event) ? settings.update(input) : { status: "failed" },
  );
}
