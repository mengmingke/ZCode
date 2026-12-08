# 安装包版本号后缀 `.xm.N`

## 背景与触发场景

- 2026-12-08：用户指出打包的安装包与已装版本的版本号都是官方版本号（当时 4.2.0），无法区分自定义发版，要求自定义发版号 = 官方版本号 + `.xm.{N}`（如 `4.2.0.xm.1`）。
- 顺带澄清（非缺陷）：当时已装 app 显示 4.0.0 是因为同步后的 4.2.0 安装包尚未安装——安装会替换正在运行的 app，用户尚未执行。

## 事实依据（官方 v4.2.0 `82a618d4`）

- 版本单一来源链：根 `package.json` 的 `version` → `collectBuildMetadata()`（`packages/desktop/scripts/build-metadata.mjs`）→ `out/metadata/build-meta.json` → `electron-builder.config.js` 的 `extraMetadata.version`、`tsup`/`vite` 的 `__ZCODE_VERSION__` define → exe 版本资源（ProductVersion/FileVersion）、`app.asar` 内 package.json、安装包文件名 `${productName}-${version}-win-${arch}`、About 显示（`app.getVersion()`）。
- electron-builder（`app-builder-lib` 的 `appInfo.js`）兼容性：`getVersionInWeirdWindowsForm` 只 parseInt 前三段并只校验 major/minor/patch，`4.2.0.xm.1` 的后缀段不参与校验（FileVersion 数字部分为 `4.2.0.0`）；`semver.prerelease` 对非 semver 串返回 null，配合 `detectUpdateChannel: false` 无副作用。
- 更新比较链路（`shouldDiscardStalePendingReleaseNotes` 等）用 `semver.coerce`，`4.2.0.xm.1` 退化为按 `4.2.0` 比较；自动更新已被 `[custom] no-auto-update` 抑制。

## 产品规则

1. 根 `package.json` 的 `version` 保持官方值不动；上游同步后只 bump `CUSTOM_RELEASE_NUMBER`，不改根版本。
2. `N` 在 `packages/desktop/scripts/custom-product-name.mjs` 的 `CUSTOM_RELEASE_NUMBER` 维护：同一官方基线内每次自定义发版 +1，换官方基线后重置为 1。
3. 后缀只在 `collectBuildMetadata()` 一处拼接；`minCompatibleVersion` 保持官方值（semver 安全，供更新兼容性比较）。

## 已知限制

- **版本比较不认识 N**：自动更新链路的比较函数（`autoUpdater.ts` 的 `isVersionGreaterThan`、`shouldDiscardStalePendingReleaseNotes`）用 `semver.coerce`，`4.2.0.xm.1` 与 `4.2.0.xm.2` 都被压成 `4.2.0`——**N 的递增不参与大小比较**。自定义构建已禁用自动更新（`docs/custom/no-auto-update.md`），当前无功能影响；升级判断永远以官方段为准，不要指望 bump N 能触发任何"更新到新版本"的逻辑。
- Windows exe 的 FileVersion 数字部分只含 `4.2.0.0`（后缀不进数字资源）；ProductVersion 字符串、安装包文件名、`app.asar` 内 package.json 与 About 显示都带完整后缀。

## 验收

- `node --import tsx --test custom/tests/version-suffix.test.mjs`。
- 打包后：exe 属性 ProductVersion/FileVersion = `4.2.0.xm.1`；`app.asar` 内 package.json 的 `version` 同值；安装包文件名带后缀（`贼Code-4.2.0.xm.1-win-x64.exe`）。
