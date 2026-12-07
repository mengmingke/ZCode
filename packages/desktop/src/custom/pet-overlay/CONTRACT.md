# pet-overlay

意图：把桌宠从「插件外挂」升级为「内置」——装完贼Code 即用 GLM 小狐娘，overlay 透明窗复用 ZCode 自身 Electron，dsh-pet host 以纯 Node 子进程运行，不引入第二个 GUI Electron、不联网下载。

不变量：

- host 子进程句柄、端口/令牌、overlay 窗口句柄、点击穿透状态镜像由本模块独占；其它层经契约命令交互，不另存状态。
- host 以 `ELECTRON_RUN_AS_NODE=1 + DSH_PET_NO_DESKTOP=1` 启动，永不拉自带 helper / 下载 Electron。
- 数据目录隔离于 `userData/pet-home`，不与外部插件版 dsh-pet（`~/.dsh`）冲突。
- 首启部署 fox 素材按 manifest 版本标记幂等。
- renderer 与穿透/几何判定复用包内 dsh-pet CJS 模块（createRequire），不移植重写。
- 不动 ZCode 进程级 GPU/DPI 开关；`scale=1`。
- 显示位置（`appOnly`，设置页「显示位置：应用内 / 桌面」）由本模块独占：持久化在 `<pet-home>/zcode-pet-overlay.json`，切换即解绑旧应用窗口并重建窗口；应用内模式下窗口是 ZCode 应用窗口的附属窗、取消全局置顶、几何取该窗口内容区，并随其移动 / 缩放 / 最小化 / 隐藏同步。
- 应用内模式依附的窗口由 `resolveAppWindows` 给候选、本模块 `pickAppWindow`（`app-window.ts`）挑选：排除已销毁窗口与自己的 overlay 窗，优先可见、未最小化、非模态者。建窗时只解析一次，同时用于父窗口与事件绑定。

交集 hook 点：

- `registerPetOverlayProtocol()` 在 app ready 前注册 `dsh-pet-bridge` 特权 scheme（主进程入口接缝）。
- `createPetOverlay().start()` 在 app ready 后调用；`stop()` 在 app 退出时调用（主进程生命周期接缝）。
- `registerPetOverlayIpc()` 与 pet-settings 同在 `desktopMainIpcPlatform.ts` 经 `ZCODE_CUSTOM_BUILD` 门控注册。
