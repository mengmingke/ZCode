import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { app, BrowserWindow, ipcMain, protocol, screen } from "electron";
import { desktopPetScopeSchema, type DesktopPetScope } from "@zcode/shared";
import { pickAppWindow, type AppWindowState } from "./app-window.js";
import type { PetOverlayController, PetOverlayLogger, PetOverlayOptions } from "./contract.js";
import { PetOverlayChannels } from "./contract.js";
import { buildFoxMainConfig } from "./fox-config.js";
import { registerPetHookPlugin } from "./hook-registration.js";

export type { PetOverlayController, PetOverlayLogger, PetOverlayOptions } from "./contract.js";

const BRIDGE_SCHEME = "dsh-pet-bridge";
const HOST_ROUTE_PREFIX = "/dsh-pet-7340";
const READY_TIMEOUT_MS = 20_000;
const READY_POLL_MS = 400;
const POINTER_POLL_MS = 60;
const DEFAULT_SIZE = 300;
/** 显示范围持久化文件（ZCode 侧状态，不写 dsh-pet 配置——host 不认识该字段）。 */
const SCOPE_FILE = "zcode-pet-overlay.json";

function readScopeFile(home: string): DesktopPetScope {
  try {
    const parsed = desktopPetScopeSchema.safeParse(
      JSON.parse(readFileSync(join(home, SCOPE_FILE), "utf8")),
    );
    if (parsed.success) return parsed.data;
  } catch {
    /* 首次运行 / 文件损坏：按默认桌面模式 */
  }
  return { appOnly: false };
}

function writeScopeFile(home: string, scope: DesktopPetScope): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, SCOPE_FILE), `${JSON.stringify(scope, null, 2)}\n`, "utf8");
}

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
  //   r9 模板不再带人设（whisperPrompt）：桌宠没有 AI 对话能力，设置页也已移除该入口。
  //   r10 模板关闭碎碎念（whisperEnabled: false）：同样因为没有模型，自动轮询只会失败；
  //      设置页的碎碎念开关与右键「碎碎念」入口一并移除，重部署会按模板重置该字段。
  const deployRevision = `${version}:r11`;
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === deployRevision) return;

  // fox 作为主角色：webm 落 main-animation/webm，配置落 main-config.jsonc（host 不拉 helper）。
  const webmTarget = join(petRoot, "main-animation", "webm");
  mkdirSync(webmTarget, { recursive: true });
  cpSync(join(foxDir, "webm"), webmTarget, { recursive: true });
  // 必须部署完整模板（含 animations）：只写 pets 会让 host 回退蓝毛默认动画名，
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
  writeFileSync(
    join(petRoot, "main-config.jsonc"),
    JSON.stringify(buildFoxMainConfig(template, previousPet), null, 2),
    "utf8",
  );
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

export function createPetOverlay(
  logger: PetOverlayLogger,
  options: PetOverlayOptions = {},
): PetOverlayController {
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
      input?: {
        dragging: boolean;
        rects: Array<{ x: number; y: number; width: number; height: number }>;
      },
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
  // 显示范围（ZCode 侧状态，持久化在 pet-home）：false = 桌面全局置顶；true = 仅在 ZCode 窗口内。
  let appOnly = readScopeFile(home).appOnly;
  let appWindow: BrowserWindow | undefined;
  let appSyncTimer: NodeJS.Timeout | undefined;
  let screenListenersBound = false;
  /** 渲染端最近一次上报的窗口位置：应用内模式下主窗口移动时据此按原点差平移。 */
  let lastRequested: BoundsPayload | undefined;
  let lastAppOrigin: { x: number; y: number } | undefined;

  // 穿透状态镜像（renderer 通道与兜底轮询共用，避免失步）
  let windowIgnore = true;
  let inputBusy = false;
  let inputRegions: {
    dragging: boolean;
    rects: Array<{ x: number; y: number; width: number; height: number }>;
  } = { dragging: false, rects: [] };
  let winMargins: { l: number; t: number } | undefined;
  let offBodyMs = 0;
  let lastBoundsKey = "";

  const describeWindow = (target: BrowserWindow): AppWindowState =>
    target.isDestroyed()
      ? { id: target.id, destroyed: true, visible: false, minimized: false, modal: false }
      : {
          id: target.id,
          destroyed: false,
          visible: target.isVisible(),
          minimized: target.isMinimized(),
          modal: target.isModal(),
        };

  /**
   * 解析「应用内」模式要依附的 ZCode 窗口。候选由 main 提供，本模块必须排除自己的 overlay 窗：
   * `getAllWindows()` 实测最新创建的窗口在前，建窗后再解析一次会拿到 overlay 自己，
   * 表现为父窗口正确但宠物永远不显示（见 app-window.ts）。
   */
  const resolveAppTarget = (): BrowserWindow | undefined => {
    const candidates = options.resolveAppWindows?.() ?? [];
    const ownId = win && !win.isDestroyed() ? win.id : undefined;
    return pickAppWindow(candidates, describeWindow, ownId);
  };

  /** 应用内模式的「屏幕」= ZCode 主窗口内容区；不可用时返回 undefined（回落显示器几何）。 */
  const appContentRect = (): Rect | undefined => {
    if (!appOnly) return undefined;
    // 几何跟随「已挂载的那个应用窗口」：它同时是 overlay 的父窗口，二者必须一致。
    const target = appWindow && !appWindow.isDestroyed() ? appWindow : resolveAppTarget();
    if (!target || target.isDestroyed()) return undefined;
    const bounds = target.getContentBounds();
    if (bounds.width <= 0 || bounds.height <= 0) return undefined;
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  };

  const appWindowVisible = (): boolean => {
    const target = appWindow;
    return !!target && !target.isDestroyed() && target.isVisible() && !target.isMinimized();
  };

  const geometry = (): DeskGeometry => {
    const appRect = appContentRect();
    if (appRect) {
      // 应用内模式：把主窗口内容区当成唯一一块屏——漫游 / 抛掷 / 角落定位都按它算，宠物出不了窗口。
      return {
        hull: appRect,
        areas: [appRect],
        workAreas: [appRect],
        panels: [appRect],
        primaryIndex: 0,
        topInsetRatio: 0,
      };
    }
    return buildDeskGeometry(
      screen.getAllDisplays() as unknown as Array<{ id: number; workArea: Rect; bounds: Rect }>,
      screen.getPrimaryDisplay().id,
      process.platform,
    );
  };

  const setIgnore = (ignore: boolean): void => {
    windowIgnore = ignore;
    if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(ignore, { forward: true });
  };

  const registerIpc = (): void => {
    ipcMain.on("pet:set-bounds", (event, p: BoundsPayload) => {
      if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
      winMargins = { l: p.marginL, t: p.marginT };
      lastRequested = p;
      const appRect = appContentRect();
      lastAppOrigin = appRect ? { x: appRect.x, y: appRect.y } : undefined;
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
    ipcMain.on("pet:open-site", () => {
      // 内置形态不提供「打开网站」：渲染端菜单项与 Ctrl/Cmd+左键快捷键已由 prepare-pet-runtime 的
      // patchTrimBuiltinMenu 裁掉，这里再兜一层——上游升级后补丁定位不到也不会从桌宠里弹出外链。
    });
    // 单宠场景：跨窗碰撞 broker 无对象，空实现即可。
    ipcMain.on("pet:report-flight", () => {});
    ipcMain.on("pet:collide-result", () => {});
  };

  const startPointerFallback = (): void => {
    pointerTimer = setInterval(() => {
      if (appOnly) {
        // 应用窗口出现 / 更换 / 关闭：重建 overlay 窗以套用附属窗关系与窗口内几何。
        const nextId = resolveAppTarget()?.id;
        const currentId = appWindow && !appWindow.isDestroyed() ? appWindow.id : undefined;
        if (nextId !== currentId) {
          rebuildWindow();
          return;
        }
      }
      if (!win || win.isDestroyed()) return;
      const bounds = win.getBounds();
      const point = screen.getCursorScreenPoint();
      const zone = pointerZone(bounds, point, winMargins);
      offBodyMs = zone === "margin" && !inputBusy ? offBodyMs + POINTER_POLL_MS : 0;
      const next = decideWindowIgnore(
        bounds,
        point,
        windowIgnore,
        inputBusy,
        offBodyMs,
        inputRegions,
        winMargins,
      );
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

  const bindAppWindowEvents = (target: BrowserWindow, handler: () => void): void => {
    target.on("move", handler);
    target.on("resize", handler);
    target.on("maximize", handler);
    target.on("unmaximize", handler);
    target.on("minimize", handler);
    target.on("restore", handler);
    target.on("show", handler);
    target.on("hide", handler);
    target.on("enter-full-screen", handler);
    target.on("leave-full-screen", handler);
    target.on("closed", handler);
  };

  const unbindAppWindowEvents = (target: BrowserWindow, handler: () => void): void => {
    target.removeListener("move", handler);
    target.removeListener("resize", handler);
    target.removeListener("maximize", handler);
    target.removeListener("unmaximize", handler);
    target.removeListener("minimize", handler);
    target.removeListener("restore", handler);
    target.removeListener("show", handler);
    target.removeListener("hide", handler);
    target.removeListener("enter-full-screen", handler);
    target.removeListener("leave-full-screen", handler);
    target.removeListener("closed", handler);
  };

  /** 主窗口移动 / 缩放 / 显隐后同步 overlay：先按原点差平移，再推新几何让渲染端重新夹取。 */
  const syncWithAppWindow = (): void => {
    if (!win || win.isDestroyed()) return;
    if (!appWindowVisible()) {
      if (win.isVisible()) win.hide();
      return;
    }
    if (!win.isVisible()) win.showInactive();
    const rect = appContentRect();
    if (rect && lastRequested && lastAppOrigin) {
      const dx = rect.x - lastAppOrigin.x;
      const dy = rect.y - lastAppOrigin.y;
      if (dx !== 0 || dy !== 0) {
        // 不等渲染端 relayout：先按内容区原点差平移，窗口移动时宠物不落后于 ZCode 窗口。
        lastBoundsKey = "";
        win.setContentBounds(
          {
            x: lastRequested.x + dx,
            y: lastRequested.y + dy,
            width: lastRequested.width,
            height: lastRequested.height,
          },
          false,
        );
      }
    }
    win.webContents.send("pet:displays", geometry());
  };

  const scheduleAppSync = (): void => {
    clearTimeout(appSyncTimer);
    appSyncTimer = setTimeout(syncWithAppWindow, 16);
    appSyncTimer.unref?.();
  };

  /** 挂载应用内模式的依附窗口；只接收建窗时解析到的那个窗口，不再重新解析。 */
  const attachAppWindow = (target: BrowserWindow | undefined): void => {
    if (appWindow && !appWindow.isDestroyed()) unbindAppWindowEvents(appWindow, scheduleAppSync);
    appWindow = appOnly ? target : undefined;
    if (appWindow && !appWindow.isDestroyed()) bindAppWindowEvents(appWindow, scheduleAppSync);
  };

  const destroyWindow = (): void => {
    if (win && !win.isDestroyed()) win.destroy();
    win = undefined;
    lastRequested = undefined;
    lastAppOrigin = undefined;
    lastBoundsKey = "";
    winMargins = undefined;
    inputBusy = false;
    inputRegions = { dragging: false, rects: [] };
    windowIgnore = true;
    offBodyMs = 0;
  };

  /** 重建 overlay 窗（显示范围切换 / 应用窗口更换时）：host 不动，只换窗口与几何。 */
  const rebuildWindow = (): void => {
    // 先解绑旧窗口：建窗可能因「应用内模式暂无应用窗口」提前返回，不能留下旧绑定。
    attachAppWindow(undefined);
    destroyWindow();
    if (!runtime || stopping) return;
    createWindow();
  };

  const showIfAllowed = (): void => {
    if (!win || win.isDestroyed() || win.isVisible()) return;
    // 应用内模式：主窗口不可见 / 最小化时 overlay 不显示。
    if (appOnly && !appWindowVisible()) return;
    win.showInactive();
  };

  const createWindow = (): void => {
    const appTarget = appOnly ? resolveAppTarget() : undefined;
    const inApp = !!appTarget && !appTarget.isDestroyed();
    if (appOnly && !inApp) {
      // 应用内模式但当前没有可用的 ZCode 窗口：不建窗，等窗口出现后由轮询重建。
      logger.info("[pet-overlay] 应用内模式暂无可用应用窗口，等待其出现");
      return;
    }
    const geo = geometry();
    const primary = geo.areas[geo.primaryIndex] ??
      geo.areas[0] ?? { x: 0, y: 0, width: 1280, height: 720 };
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
      // 应用内模式：作为 ZCode 主窗口的附属窗并取消全局置顶——其它软件与桌面不再被压住。
      parent: inApp ? appTarget : undefined,
      alwaysOnTop: !inApp,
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
    if (!inApp) {
      win.setAlwaysOnTop(true, process.platform === "darwin" ? "floating" : "screen-saver");
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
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
    win.once("ready-to-show", () => showIfAllowed());
    // paintWhenInitiallyHidden:false 可能永不触发 ready-to-show，兜底显示。
    win.webContents.once("did-finish-load", () => {
      setTimeout(() => showIfAllowed(), 400);
    });
    win.on("closed", () => {
      win = undefined;
    });
    attachAppWindow(appTarget);
    if (!screenListenersBound) {
      screenListenersBound = true;
      screen.on("display-metrics-changed", pushDisplays);
      screen.on("display-added", pushDisplays);
      screen.on("display-removed", pushDisplays);
    }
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
    readScope: () => ({ appOnly }),
    updateScope(input: DesktopPetScope): DesktopPetScope {
      const next = desktopPetScopeSchema.parse(input);
      const changed = next.appOnly !== appOnly;
      appOnly = next.appOnly;
      writeScopeFile(home, next);
      if (changed) {
        // 窗口层级（附属窗 / 全局置顶）与几何都变，重建最省事：host 不动，只换窗口。
        rebuildWindow();
        logger.info("[pet-overlay] 显示范围已切换", { appOnly });
      }
      return next;
    },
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
        startPointerFallback();
        createWindow();
        logger.info("[pet-overlay] 内置桌宠已启动", { port: runtime.port });
      } catch (error) {
        logger.error("[pet-overlay] 启动失败", error instanceof Error ? error.message : error);
      }
    },
    async stop() {
      stopping = true;
      clearInterval(pointerTimer);
      pointerTimer = undefined;
      clearTimeout(displayDebounce);
      clearTimeout(appSyncTimer);
      if (appWindow && !appWindow.isDestroyed()) unbindAppWindowEvents(appWindow, scheduleAppSync);
      appWindow = undefined;
      if (screenListenersBound) {
        screenListenersBound = false;
        screen.removeListener("display-metrics-changed", pushDisplays);
        screen.removeListener("display-added", pushDisplays);
        screen.removeListener("display-removed", pushDisplays);
      }
      if (runtime) {
        await hostRequest(runtime, "POST", `${HOST_ROUTE_PREFIX}/shutdown`).catch(() => {});
      }
      destroyWindow();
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
