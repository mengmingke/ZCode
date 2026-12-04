# Windows 非默认路径 Git 自动探测

## 背景与触发场景

- 官方 `packages/services/src/git/config.ts` 在 Windows 下探测 `git.exe` 仅检查 `ZCODE_GIT_BINARY`、`PATH` 中的 `git`、`%ProgramW6432%\Git`（`C:\Program Files\Git`）及 `%ProgramFiles(x86)%\Git`。
- 当用户的 Git for Windows 安装在非 C 盘目录（如 `D:\Program Files\Git`）且未将 `Git\cmd` 写入 Windows 系统/用户 `PATH` 时，从桌面/开始菜单启动的打包版应用（不继承 Git Bash 的 `PATH`）首次探测失败并将 `null` 永久缓存在 host 进程中，导致 `isGitAvailable: false`——底部分支栏、顶部变更胶囊、Git 面板与受管 Worktree 全部不可用。

## 产品规则

1. **适用范围**：仅在 `ZCODE_CUSTOM_BUILD` 为 `true` 且 `process.platform === "win32"` 时在主进程启动阶段执行（早于任何窗口与 host 进程创建）。
2. **不覆盖有效配置**：
   - 若已显式配置 `ZCODE_GIT_BINARY`，直接跳过。
   - 若当前 `PATH` 中已可执行 `git --version`，直接跳过，保持原生解析路径。
3. **探测顺序（全异步 IO）**：
   - 依次查询 Windows 注册表 `HKLM\SOFTWARE\GitForWindows`、`HKCU\SOFTWARE\GitForWindows`、`HKLM\SOFTWARE\WOW6432Node\GitForWindows` 的 `InstallPath`，对命中目录尝试 `<InstallPath>\cmd\git.exe` 与 `<InstallPath>\bin\git.exe`。
   - 兜底检查常见非默认目录：`%LOCALAPPDATA%\Programs\Git`、`%USERPROFILE%\scoop\apps\git\current`、`D:\Program Files\Git`、`D:\Git`、`E:\Program Files\Git`、`E:\Git` 的 `cmd\git.exe` / `bin\git.exe`。
   - 候选路径需先确认文件存在且 `git.exe --version` 退出码为 0 才采信。
4. **环境注入与传播**：
   - 命中后写入 `process.env.ZCODE_GIT_BINARY = <git.exe 路径>`，供 `IGitService`、`IManagedWorktreeService`、`IGitCheckpointService` 共用的 `GitCommandProvider` 优先采用。
   - 同步将 `<git.exe 所在目录>` 去重追加到 `process.env.Path`/`PATH`，并在 `packages/desktop/src/main/index.ts` 中清空首窗预热缓存 `initialRuntimeProcessEnvPreparation = null`，让随后拉起的 host 与终端/Agent 子进程同样继承该 `PATH`。
5. **失败降级**：任何注册表查询或子进程探测异常均静默记日志，绝不阻断桌面端启动。

## 状态所有者与事件顺序

```text
main app.whenReady() (ZCODE_CUSTOM_BUILD && win32)
  └─▶ await ensureWindowsGitBinaryEnv()
        ├─ ZCODE_GIT_BINARY 已设 / PATH 可执行 git ──▶ 跳过
        └─ 否则 async reg.exe query GitForWindows\InstallPath + 常见非 C 盘候选
              └─▶ 验证 git.exe --version OK
                    ├─▶ process.env.ZCODE_GIT_BINARY = <git.exe>
                    ├─▶ 追加 dirname(<git.exe>) 到 process.env.Path/PATH
                    └─▶ 重置 initialRuntimeProcessEnvPreparation = null
                          └─▶ 后续 spawnHostProcess 继承完整 Git 环境
```

## 接口与接缝

- 模块落位：`packages/desktop/src/custom/windows-git-discovery/`（层 `adapters`，`requires: []`，独立 `packages/desktop/tsconfig.windows-git-discovery.json`）。
- 接缝：
  - `packages/desktop/src/main/index.ts`：import 1 行 + `app.whenReady()` 既有 `ZCODE_CUSTOM_BUILD` 块内调用 `ensureWindowsGitBinaryEnv`。
  - `packages/desktop/tsconfig.main.json`：`references` 追加 1 行。

## 验收场景

| 编号 | 场景 | 预期 | 状态 |
| --- | --- | --- | --- |
| W1 | 回归检查 `node --import tsx --test custom/tests/windows-git-discovery.test.mjs` | 注册表输出解析（含空格路径）、`PATH` 去重与大小写保持、Mock 探测顺序、真实无 Git 的精简 `PATH` 在本机 Windows 注册表成功发现 `D:\Program Files\Git\cmd\git.exe`、接缝校验全部通过 | 已通过，2026-12-04 |
| W2 | `pnpm typecheck`、`pnpm lint`、`ARCHITECTURE_BASE=origin/main pnpm architecture:check -- --changed` | 0 错误、0 新增告警、0 架构违规 | 已通过，2026-12-04 |
| W3 | 重新打包 Windows x64 安装包（`ZCODE_ENV=production pnpm bundle:desktop -- --os win --arch x64`） | 产出含 `windows-git-discovery` 与 `composer-git-branch` 的最新安装包 | 已通过，2026-12-04 |
