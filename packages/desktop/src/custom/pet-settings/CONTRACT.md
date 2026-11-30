# desktop-pet-settings

本机桌面 Main 代理 dsh-pet 0.3.8 配置。IPC 只支持指定的读、写、启动操作。写入串行执行，每次读取当前主配置后再合并更改。启动从运行文件 pluginRoot 或 CLI plugins.dirs 发现 standalone.js，以 ELECTRON_RUN_AS_NODE detached 拉起并轮询就绪；已运行则直接成功，并发去重。规格见 `docs/custom/custom-settings.md`。
