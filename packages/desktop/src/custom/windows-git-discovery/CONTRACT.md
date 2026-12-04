# windows-git-discovery

Windows 桌面端启动早期异步探测非默认路径（非 C 盘、未入 `PATH`）的 Git for Windows，写入 `ZCODE_GIT_BINARY` 并去重追加到 `PATH`，使 Host 内的 `IGitService`、`IManagedWorktreeService`、`IGitCheckpointService` 与终端/Agent 均可直接定位 `git.exe`。规格见 `docs/custom/windows-git-discovery.md`。

不变量：

- 仅在 `win32` 平台执行，且绝不覆盖用户已设置的 `ZCODE_GIT_BINARY` 或已在 `PATH` 中可用的 `git`。
- 全程异步 IO（`reg.exe`、`fs/promises.access`、`spawn` 带超时与 `windowsHide: true`），任何异常不抛出、不阻断应用启动。
- 追加 `PATH` 时保留 Windows 既有键名大小写（如 `Path`）并做大小写与尾斜杠无关去重。

与官方代码的交集：`packages/desktop/src/main/index.ts` 在 `app.whenReady()` 的 `ZCODE_CUSTOM_BUILD` 块内 await 一次并在发现新路径时清空首窗 env 预热缓存。
