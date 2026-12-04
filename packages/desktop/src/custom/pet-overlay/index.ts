import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { app, BrowserWindow, ipcMain, protocol, screen, shell } from "electron";
import type { PetOverlayController, PetOverlayLogger } from "./contract.js";
import { PetOverlayChannels } from "./contract.js";
import { buildFoxMainConfig } from "./fox-config.js";
import { registerPetHookPlugin } from "./hook-registration.js";

export type { PetOverlayController, PetOverlayLogger } from "./contract.js";

const BRIDGE_SCHEME = "dsh-pet-bridge";
const HOST_ROUTE_PREFIX = "/dsh-pet-7340";
const READY_TIMEOUT_MS = 20_000;
const READY_POLL_MS = 400;
const POINTER_POLL_MS = 60;
const DEFAULT_SIZE = 300;

interface Runtime {
  port: number;
  token: string;
}

/** 包内桌宠运行时目录（打包态 resources/tools/pet-runtime；开发态回落 bundled-tools）。 */
function petRuntimeDir(): string {
  const packaged = join(process.resourcesPath ?? "", "tools", "pet-runtime");
  if (existsSync(join(packaged, "lib", "standalone.js"))) return packaged;
  const dev = resolve(
    app.getAppPath(),
    "bundled-tools",
    `${process.platform}-${process.arch}`,
    "pet-runtime",
  );
  return dev;
}

/** 隔离数据目录：避免与外部插件版 dsh-pet（~/.dsh）冲突。main 接缝据此设 DSH_HOME。 */
export function petHome(): string {
  return join(app.getPath("userData"), "pet-home");
}

function readRuntime(home: string): Runtime | undefined {
  try {
    const { port, token } = JSON.parse(
      readFileSync(join(home, "dsh-pet", "standalone-runtime.json"), "utf8"),
    );
    if (Number.isInteger(port) && port > 0 && typeof token === "string") return { port, token };
  } catch {
    /* 启动期间运行文件可能尚未写完 */
  }
  return undefined;
}

/** 首启把内置 fox 素材部署为主角色（幂等：按 manifest 版本标记）。 */
function deployFox(runtimeDir: string, home: string, logger: PetOverlayLogger): void {
  const foxDir = join(runtimeDir, "fox");
  if (!existsSync(join(foxDir, "config.template.json"))) {
    logger.warn("[pet-overlay] 内置 fox 素材缺失，跳过部署", foxDir);
    return;
  }
  const petRoot = join(home, "dsh-pet");
  const marker = join(petRoot, ".fox-deployed");
  const manifest = JSON.parse(readFileSync(join(runtimeDir, "manifest.json"), "utf8")) as {
    dshPetVersion?: string;
  };
  const version = manifest.dshPetVersion ?? "unknown";
  // 部署修订号：配置/素材部署内容变更时递增，使已装机器重新部署。
  //   r2 修复丢失 animations 段；r3 修复 events.balance 复用 idle 动画导致随机链被 isEventAnim 短路 → 死待机；
  //   r4 循环类素材裁到闭环窗口（首尾闭合、无亮度台阶）+ turn 池留空（不再每段待机镜像翻转）；
  //   r5「忙碌」换成重做版（笔记本翻开写字）+「东张西望」入 turn 池、权重恢复 5（播完才翻朝向）。
  //   r6「等待/完成/拖拽悬空」换成 sed2 V3 重做版（等待窗口 [42..96] 2.29s；meggy2 的 V2/V3 花屏废弃）。
  //   r7 批量补 14 个插槽动作入池（点击×6、小动作×5、奔跑、甩飞、碎碎念；once 用闭合提示词回初始姿势，
  //      奔跑裁 [67..118]、碎碎念裁 [61..113] 闭环窗口；被摸头素材为「撒娇」语义，避免模型画出人手）。
  //   r8 部署滤镜重写：首帧归一化（按每条素材首个部署帧的角色框算缩放贴位，动作切换不再位置/大小跳变；
  //      跳类动作加「贴基线装画布」上限，头顶腾空余量不裁）+ 边缘 alpha 羽化（σ=0.9，去硬抠图贴纸感）；
  //      渲染端换片淡化 180ms→260ms（plus-lighter 无下陷保持不变）。
  const deployRevision = `${version}:r8`;
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === deployRevision) return;

  // fox 作为主角色：webm 落 main-animation/webm，配置落 main-config.jsonc（host 不拉 helper）。
  const webmTarget = join(petRoot, "main-animation", "webm");
  mkdirSync(webmTarget, { recursive: true });
  cpSync(join(foxDir, "webm"), webmTarget, { recursive: true });
  // 必须部署完整模板（含 animations/whisperPrompt）：只写 pets 会让 host 回退蓝毛默认动画名，
  // 与 fox webm 文件名不符 → 素材 404 → 桌宠整窗透明、右键菜单变成蓝毛动作。
  const template = JSON.parse(readFileSync(join(foxDir, "config.template.json"), "utf8")) as Record<
    string,
    unknown
  > & { pets?: Array<Record<string, unknown>> };
  let previousPet: Record<string, unknown> | undefined;
  try {
    previousPet = (
      JSON.parse(readFileSync(join(petRoot, "main-config.jsonc"), "utf8")) as {
        pets?: Array<Record<string, unknown>>;
      }
    ).pets?.find((pet) => pet.id === "glm-fox");
  } catch {
    // 首次部署或旧配置损坏：不保留，按模板全新部署。
  }
  writeFileSync(join(petRoot, "main-config.jsonc"), JSON.stringify(buildFoxMainConfig(template, previousPet), null, 2), "utf8");
  writeFileSync(marker, deployRevision, "utf8");
  logger.info("[pet-overlay] 已部署内置 GLM 小狐娘素材与完整动画配置", webmTarget);
}

/** 主进程 → host 子进程的一次 HTTP 转发（bridge 代理与就绪探测共用）。 */
function hostRequest(
  runtime: Runtime,
  method: string,
  path: string,
  body?: string,
): Promise<{ status: number; contentType: string; body: Buffer }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: runtime.port,
        path,
        method,
        agent: false,
        signal: AbortSignal.timeout(45_000),
        headers:
          method === "GET" || method === "HEAD"
            ? undefined
            : {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(body ?? ""),
                "x-dsh-pet-token": runtime.token,
              },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolvePromise({
            status: res.statusCode ?? 502,
            contentType: res.headers["content-type"] ?? "application/octet-stream",
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

export function createPetOverlay(logger: PetOverlayLogger): PetOverlayController {
  const runtimeDir = petRuntimeDir();
  const rendererDir = join(runtimeDir, "runtime", "electron-helper");
  const home = petHome();
  // 复用 dsh-pet 的 CJS 纯判定模块（点击穿透兜底 + 桌面几何），避免移植漂移。
  const helperRequire = createRequire(join(rendererDir, "package.json"));
  const { decideWindowIgnore, pointerZone } = helperRequire("./pointer-target.js") as {
    decideWindowIgnore: (
      b: { x: number; y: number; width: number; height: number },
      p: { x: number; y: number },
      ignoring: boolean,
      busy: boolean,
      offBodyMs?: number,
      input?: { dragging: boolean; rects: Array<{ x: number; y: number; width: number; height: number }> },
      margins?: { l: number; t: number },
    ) => boolean;
    pointerZone: (
      b: { x: number; y: number; width: number; height: number },
      p: { x: number; y: number },
      margins?: { l: number; t: number },
    ) => "outside" | "body" | "margin";
  };
  const { buildDeskGeometry } = helperRequire("./desktop-geometry.js") as {
    buildDeskGeometry: (
      displays: Array<{ id: number; workArea: Rect; bounds: Rect }>,
      primaryId: number,
      platform: string,
    ) => DeskGeometry;
  };

  let child: ChildProcess | undefined;
  let win: BrowserWindow | undefined;
  let runtime: Runtime | undefined;
  let pointerTimer: NodeJS.Timeout | undefined;
  let displayDebounce: NodeJS.Timeout | undefined;
  let stopping = false;

  // 穿透状态镜像（renderer 通道与兜底轮询共用，避免失步）
  let windowIgnore = true;
  let inputBusy = false;
  let inputRegions: { dragging: boolean; rects: Array<{ x: number; y: number; width: number; height: number }> } = { dragging: false, rects: [] };
  let winMargins: { l: number; t: number } | undefined;
  let offBodyMs = 0;
  let lastBoundsKey = "";

  const geometry = (): DeskGeometry =>
    buildDeskGeometry(
      screen.getAllDisplays() as unknown as Array<{ id: number; workArea: Rect; bounds: Rect }>,
      screen.getPrimaryDisplay().id,
      process.platform,
    );

  const setIgnore = (ignore: boolean): void => {
    windowIgnore = ignore;
    if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(ignore, { forward: true });
  };

  const registerIpc = (): void => {
    ipcMain.on("pet:set-bounds", (event, p: BoundsPayload) => {
      if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
      winMargins = { l: p.marginL, t: p.marginT };
      const key = `${p.x},${p.y},${p.width},${p.height}`;
      if (key === lastBoundsKey) return;
      lastBoundsKey = key;
      win.setContentBounds({ x: p.x, y: p.y, width: p.width, height: p.height }, false);
    });
    ipcMain.on("pet:set-interactive", (event, interactive: boolean) => {
      if (win && !win.isDestroyed() && event.sender === win.webContents) setIgnore(!interactive);
    });
    ipcMain.on("pet:input-busy", (event, busy: boolean) => {
      if (event.sender === win?.webContents) inputBusy = !!busy;
    });
    ipcMain.on("pet:input-regions", (event, input: typeof inputRegions) => {
      if (event.sender === win?.webContents) inputRegions = input ?? { dragging: false, rects: [] };
    });
    ipcMain.on("pet:open-site", (_event, payload: { url?: string }) => {
      if (typeof payload?.url === "string" && /^https?:\/\//.test(payload.url)) {
        void shell.openExternal(payload.url);
      }
    });
    // 单宠场景：跨窗碰撞 broker 无对象，空实现即可。
    ipcMain.on("pet:report-flight", () => {});
    ipcMain.on("pet:collide-result", () => {});
  };

  const startPointerFallback = (): void => {
    pointerTimer = setInterval(() => {
      if (!win || win.isDestroyed()) return;
      const bounds = win.getBounds();
      const point = screen.getCursorScreenPoint();
      const zone = pointerZone(bounds, point, winMargins);
      offBodyMs = zone === "margin" && !inputBusy ? offBodyMs + POINTER_POLL_MS : 0;
      const next = decideWindowIgnore(bounds, point, windowIgnore, inputBusy, offBodyMs, inputRegions, winMargins);
      if (next !== windowIgnore) setIgnore(next);
    }, POINTER_POLL_MS);
    pointerTimer.unref?.();
  };

  const pushDisplays = (): void => {
    clearTimeout(displayDebounce);
    displayDebounce = setTimeout(() => {
      if (win && !win.isDestroyed()) win.webContents.send("pet:displays", geometry());
    }, 300);
    displayDebounce.unref?.();
  };

  const createWindow = (): void => {
    const geo = geometry();
    const primary = geo.areas[geo.primaryIndex] ?? geo.areas[0] ?? { x: 0, y: 0, width: 1280, height: 720 };
    const margin = Math.round(DEFAULT_SIZE * 0.5);
    const width = DEFAULT_SIZE + margin * 2;
    const height = Math.round((DEFAULT_SIZE * 9) / 16) + margin * 2;
    win = new BrowserWindow({
      width,
      height,
      x: primary.x + primary.width - width - 24,
      y: primary.y + primary.height - height - 100,
      show: false,
      useContentSize: true,
      enableLargerThanScreen: true,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      hasShadow: false,
      focusable: true,
      webPreferences: {
        preload: join(rendererDir, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
      },
    });
    win.setAlwaysOnTop(true, process.platform === "darwin" ? "floating" : "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.setBackgroundThrottling(false);
    win.webContents.on("context-menu", (e) => e.preventDefault());
    setIgnore(true);
    const query: Record<string, string> = {
      configUrl: `http://127.0.0.1:${runtime?.port ?? 3080}${HOST_ROUTE_PREFIX}/config`,
      bridge: "1",
      openTarget: "site",
      scale: "1",
      petIndex: "0",
      workAreaW: String(primary.width),
      workAreaH: String(primary.height),
      workAreaX: String(primary.x),
      workAreaY: String(primary.y),
      areas: JSON.stringify(geo.areas),
      workAreas: JSON.stringify(geo.workAreas),
      panels: JSON.stringify(geo.panels),
      primaryIndex: String(geo.primaryIndex),
      topInsetRatio: String(geo.topInsetRatio),
    };
    void win.loadFile(join(rendererDir, "index.html"), { query });
    win.once("ready-to-show", () => win?.showInactive());
    // paintWhenInitiallyHidden:false 可能永不触发 ready-to-show，兜底显示。
    win.webContents.once("did-finish-load", () => {
      setTimeout(() => {
        if (win && !win.isDestroyed() && !win.isVisible()) win.showInactive();
      }, 400);
    });
    win.on("closed", () => {
      win = undefined;
    });
    startPointerFallback();
    screen.on("display-metrics-changed", pushDisplays);
    screen.on("display-added", pushDisplays);
    screen.on("display-removed", pushDisplays);
  };

  const spawnHost = (): Promise<Runtime> =>
    new Promise((resolvePromise, reject) => {
      const entry = join(runtimeDir, "lib", "standalone.js");
      child = spawn(process.execPath, [entry], {
        cwd: home,
        detached: false,
        stdio: "ignore",
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          DSH_PET_NO_DESKTOP: "1",
          DSH_HOME: home,
        },
      });
      child.on("error", (e) => logger.error("[pet-overlay] host 启动失败", e.message));
      const deadline = Date.now() + READY_TIMEOUT_MS;
      const poll = (): void => {
        const rt = readRuntime(home);
        if (rt) {
          hostRequest(rt, "GET", `${HOST_ROUTE_PREFIX}/config`)
            .then((res) => {
              if (res.status === 200) resolvePromise(rt);
              else if (Date.now() < deadline) setTimeout(poll, READY_POLL_MS);
              else reject(new Error("host readiness timeout"));
            })
            .catch(() => {
              if (Date.now() < deadline) setTimeout(poll, READY_POLL_MS);
              else reject(new Error("host readiness timeout"));
            });
          return;
        }
        if (Date.now() < deadline) setTimeout(poll, READY_POLL_MS);
        else reject(new Error("host runtime file timeout"));
      };
      poll();
    });

  return {
    isRunning: () => !!win && !win.isDestroyed() && !!runtime,
    async start() {
      if (stopping) return;
      if (!existsSync(join(runtimeDir, "lib", "standalone.js"))) {
        logger.warn("[pet-overlay] 包内桌宠运行时缺失，跳过", runtimeDir);
        return;
      }
      try {
        mkdirSync(home, { recursive: true });
        deployFox(runtimeDir, home, logger);
        // 工作状态联动：hook 内联插件登记进 CLI plugins.dirs；寻址靠 main 接缝注入的 DSH_HOME。
        const configHome = process.env.ZCODE_HOME || join(homedir(), ".zcode");
        const hookDir = join(runtimeDir, "hook-plugin");
        if (registerPetHookPlugin(join(configHome, "cli", "config.json"), hookDir)) {
          logger.info("[pet-overlay] 已注册内置桌宠工作状态 hook 插件", hookDir);
        }
        runtime = await spawnHost();
        // bridge 代理：renderer 的 dsh-pet-bridge:// 请求 → host HTTP（避开 CORS/跨 origin）。
        protocol.handle(BRIDGE_SCHEME, async (request) => {
          if (!runtime) return new Response("pet host unavailable", { status: 503 });
          const url = new URL(request.url);
          const path = url.pathname + url.search;
          const method = request.method.toUpperCase();
          const body = method === "GET" || method === "HEAD" ? undefined : await request.text();
          try {
            const res = await hostRequest(runtime, method, path, body);
            return new Response(new Uint8Array(res.body), {
              status: res.status,
              headers: { "content-type": res.contentType, "access-control-allow-origin": "*" },
            });
          } catch {
            return new Response("pet host bridge error", { status: 502 });
          }
        });
        registerIpc();
        createWindow();
        logger.info("[pet-overlay] 内置桌宠已启动", { port: runtime.port });
      } catch (error) {
        logger.error("[pet-overlay] 启动失败", error instanceof Error ? error.message : error);
      }
    },
    async stop() {
      stopping = true;
      clearInterval(pointerTimer);
      clearTimeout(displayDebounce);
      screen.removeListener("display-metrics-changed", pushDisplays);
      screen.removeListener("display-added", pushDisplays);
      screen.removeListener("display-removed", pushDisplays);
      if (runtime) {
        await hostRequest(runtime, "POST", `${HOST_ROUTE_PREFIX}/shutdown`).catch(() => {});
      }
      if (win && !win.isDestroyed()) win.destroy();
      win = undefined;
      if (child && child.exitCode === null) child.kill();
      child = undefined;
      runtime = undefined;
    },
  };
}

/** app ready 前调用：注册 bridge 特权 scheme（protocol.handle 在 start 内挂）。 */
export function registerPetOverlayProtocol(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: BRIDGE_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: true,
        corsEnabled: true,
      },
    },
  ]);
}

export function registerPetOverlayIpc(controller: PetOverlayController): void {
  ipcMain.handle(PetOverlayChannels.Status, () => ({ running: controller.isRunning() }));
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface DeskGeometry {
  hull: Rect;
  areas: Rect[];
  workAreas: Rect[];
  panels: Rect[];
  primaryIndex: number;
  topInsetRatio: number;
}
interface BoundsPayload {
  x: number;
  y: number;
  width: number;
  height: number;
  marginL: number;
  marginT: number;
}
