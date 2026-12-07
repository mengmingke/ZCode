# desktop-pet-settings

本机桌面 Main 代理 dsh-pet 0.3.8 配置。IPC 只支持指定的读、写、启动操作。写入串行执行，每次读取当前主配置后再合并更改。启动从运行文件 pluginRoot 或 CLI plugins.dirs 发现 standalone.js，以 ELECTRON_RUN_AS_NODE detached 拉起并轮询就绪；已运行则直接成功，并发去重。规格见 `docs/custom/custom-settings.md`。

2026-12-06 扩充：全局字段随宠物级更改合并进同一次 `PUT /config`（主条目）或写回主层（外部角色）；显示位置命令（设置页「显示位置：应用内 / 桌面」，线形 `appOnly`）转发给 `pet-overlay` 控制器（`bindPetOverlayScope` 注入），本模块不保存 `appOnly` 副本。

2026-12-06 裁剪：人设（`whisperPrompt`）与碎碎念开关（`whisperEnabled`）不再读写——协议已移除这两个字段，配置里已有的按未公开字段原样保留。
