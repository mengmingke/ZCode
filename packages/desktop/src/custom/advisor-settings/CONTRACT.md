# desktop-advisor-settings

桌面主进程托管顾问（advisor）全局配置文件 `<cliStorageRoot>/advisor.json`，路径与 core 读取侧逐字一致：优先 `ZCODE_STORAGE_DIR`，否则 `<ZCODE_DATA_BASE_DIR|home>/.zcode`，目录名已是 `cli` 时直接使用、否则补一层 `cli`。读：文件缺失返回 `missing`，JSON 非法或 schema 校验失败返回 `invalid`，其它 IO 错误返回 `failed`，成功返回 `ready` 与配置。写：先用 `advisorSettingsUpdateSchema` 校验入参，非法入参不落盘；以磁盘现值为底按**顶层键**合并（`model`/`fastTier`/`deepTier`/`timeoutMs` 整体替换，不做深合并），合并结果再过 `advisorSettingsSchema`，随后 mkdir 并写临时文件再 rename 原子落盘。写入串行化，并发更新按 promise 链排队，最终内容为最后一次写入的结果。不接 watch、不广播：core 每次咨询自行读取文件。规格见 `docs/custom/advisor.md` §3.6。
