// 内置桌宠的免打包 dev 宿主：用仓库自带的 Electron 直接加载真实的 pet-overlay 模块（esbuild 现场打包
// TS 源码），运行时目录走 petRuntimeDir() 的开发态回落 packages/desktop/bundled-tools/<key>/pet-runtime。
// 改了渲染端 / host / fox 素材后：pnpm prepare:pet-runtime → 重跑本脚本即可看效果，不用打安装包，
// 也不用退出正在运行的 ZCode（独立 userData，不与已装实例抢单实例锁）。
// 运行：node custom/tools/pet-overlay-dev.mjs [--cdp <port>] [--exit-after <ms>] [--app-only]   → Ctrl+C 结束
//   --cdp         开远程调试端口，可直连渲染页做测量/截图
//   --exit-after  到点自动收尾退出（脚本化冒烟用）
//   --app-only    模拟一个 ZCode 应用窗口并开启「仅在 ZCode 窗口内显示」（验证附属窗 / 跟随 / 显隐同步用）
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const toolPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(toolPath), "../..");
const desktopRoot = path.join(repoRoot, "packages", "desktop");
const devRoot = path.join(repoRoot, "node_modules", ".cache", "zcode-pet-dev");

function flagValue(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

// ---- 启动器（系统 Node）：打包模块 → 拉起 Electron 跑本文件的 run() ----
if (!process.versions.electron) {
  const require = createRequire(path.join(desktopRoot, "package.json"));
  mkdirSync(devRoot, { recursive: true });
  const bundle = path.join(devRoot, "pet-overlay.mjs");
  await require("esbuild").build({
    entryPoints: [path.join(desktopRoot, "src", "custom", "pet-overlay", "index.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["electron"],
    outfile: bundle,
    logLevel: "warning",
  });
  const cdp = flagValue("--cdp");
  const child = spawn(
    require("electron"),
    // --cdp 由启动器翻译成 Chromium 开关（端口必须在进程启动前指定），其余参数原样转交 run()。
    [...(cdp ? [`--remote-debugging-port=${cdp}`] : []), toolPath, ...process.argv.slice(2)],
    {
      stdio: "inherit",
      env: { ...process.env, ZCODE_PET_DEV_BUNDLE: bundle, ZCODE_PET_DEV_ROOT: devRoot },
    },
  );
  // overlay 窗没有关闭按钮，只能 Ctrl+C；连同 host 子进程一起收掉，别留孤儿。
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      if (process.platform === "win32")
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      else child.kill("SIGTERM");
    });
  }
  process.exitCode = await new Promise((done) => child.on("exit", (code) => done(code ?? 0)));
} else {
  // 不能在模块顶层 await run()：Electron 要等入口模块求值完才发 ready，顶层等 whenReady 会自己死锁。
  run().catch((error) => {
    console.error("[pet-overlay-dev] 启动失败", error);
    process.exit(1);
  });
}

// dev 数据目录每次都重置部署标记：素材/配置以 bundled-tools 里的最新产物为准（已装实例靠
// deployRevision 递增才会重部署，dev 不该等它）；设置页可调字段（名字/位置/尺寸）仍经 previousPet 保留。
function resetDevHome(petHome) {
  const petRoot = path.join(petHome, "dsh-pet");
  rmSync(path.join(petRoot, ".fox-deployed"), { force: true });
  // 显示范围每次重置：dev 宿主要能稳定复现「桌面模式」与「应用内模式」两种起点。
  rmSync(path.join(petHome, "zcode-pet-overlay.json"), { force: true });
  const config = path.join(petRoot, "main-config.jsonc");
  if (existsSync(config)) return;
  // 首次运行放到左下角并改名，避免和已装实例（右下角）叠成两只。
  mkdirSync(petRoot, { recursive: true });
  writeFileSync(
    config,
    JSON.stringify({
      pets: [
        {
          id: "glm-fox",
          name: "GLM小狐娘(dev)",
          position: { corner: "bottom-left", marginX: 360, marginY: 100 },
        },
      ],
    }),
    "utf8",
  );
}

async function run() {
  const { app } = await import("electron");
  const devHome = process.env.ZCODE_PET_DEV_ROOT;
  // 与已装 ZCode 彻底隔离：独立 userData（pet-home 落在里面）、独立 ZCODE_HOME（builtin-hook 注册不写 ~/.zcode）。
  app.setName("zcode-pet-dev");
  app.setPath("userData", path.join(devHome, "user-data"));
  app.setAppPath(desktopRoot);
  process.env.ZCODE_HOME = path.join(devHome, "zcode-home");
  resetDevHome(path.join(devHome, "user-data", "pet-home"));

  const overlay = await import(pathToFileURL(process.env.ZCODE_PET_DEV_BUNDLE).href);
  overlay.registerPetOverlayProtocol();
  await app.whenReady();
  // --app-only：起一个普通窗口冒充 ZCode 应用窗口，overlay 据它取附属窗关系与窗口内几何。
  let fakeAppWindow;
  if (process.argv.includes("--app-only")) {
    const { BrowserWindow } = await import("electron");
    fakeAppWindow = new BrowserWindow({
      width: 900,
      height: 600,
      x: 160,
      y: 140,
      title: "ZCode 应用窗口（dev 模拟）",
      backgroundColor: "#1f2430",
    });
    await fakeAppWindow.loadURL(
      "data:text/html,<body style='margin:0;background:%231f2430;color:%23fff;font:16px sans-serif'><p style='padding:24px'>dev 模拟的 ZCode 应用窗口：桌宠应只在这个窗口内活动</p>",
    );
  }
  const controller = overlay.createPetOverlay(
    {
      info: console.info,
      warn: console.warn,
      error: console.error,
    },
    { resolveAppWindows: () => (fakeAppWindow ? [fakeAppWindow] : []) },
  );
  overlay.registerPetOverlayIpc(controller);
  await controller.start();
  if (fakeAppWindow) controller.updateScope({ appOnly: true });
  console.info(
    "[pet-overlay-dev] scope",
    controller.readScope(),
    "running",
    controller.isRunning(),
  );
  // 窗口状态自检：应用内模式应满足「有 parent + 非全局置顶 + 可见」，桌面模式相反。
  const { BrowserWindow } = await import("electron");
  for (const win of BrowserWindow.getAllWindows()) {
    if (win === fakeAppWindow || win.isDestroyed()) continue;
    console.info("[pet-overlay-dev] overlay window", {
      id: win.id,
      parentId: win.getParentWindow()?.id ?? null,
      alwaysOnTop: win.isAlwaysOnTop(),
      visible: win.isVisible(),
      bounds: win.getContentBounds(),
      appContentBounds: fakeAppWindow?.getContentBounds() ?? null,
    });
  }

  let quitting = false;
  const quit = () => {
    if (quitting) return;
    quitting = true;
    // 先走 controller.stop()：它会请 host 自己退出，直接退出会留下 host 孤儿进程。
    void controller.stop().then(() => app.exit(0));
  };
  app.on("before-quit", (event) => {
    event.preventDefault();
    quit();
  });
  const exitAfter = flagValue("--exit-after");
  if (exitAfter) setTimeout(quit, Number(exitAfter));
}
