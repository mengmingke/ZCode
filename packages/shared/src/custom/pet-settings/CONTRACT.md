# pet-settings-protocol

桌面平台的桌宠读写与启动契约。只接收主配置内的宠物 ID 和明确列出的可编辑字段，只回传表单所需字段。运行文件和令牌由桌面主进程管理。启动（launch）无入参，发现与拉起都在主进程。规格见 `docs/custom/custom-settings.md`。

2026-12-06 扩充：宠物级可编辑字段增加 `name`；新增全局字段 `globals`（`notificationsEnabled` / `confineToScreen` / `physics` / `font`，`physics` 与 `font` 始终整段提交，host 整段校验）；`read()` 的 ready 结果带 `globals`。新增显示范围命令 `readScope` / `updateScope`（`{ appOnly }`）：状态所有者是 `pet-overlay`，本协议只定义线形，桌面主进程转发。

2026-12-06 裁剪：人设（`whisperPrompt`）与碎碎念开关（`whisperEnabled`）从可编辑字段与读回值中移除——桌宠没有 AI 对话能力，设置页不再提供入口；host 配置里已有的这两个字段按未公开字段原样保留。
