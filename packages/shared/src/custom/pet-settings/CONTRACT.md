# pet-settings-protocol

桌面平台的桌宠读写与启动契约。只接收主配置内的宠物 ID 和明确列出的可编辑字段，只回传表单所需字段。运行文件和令牌由桌面主进程管理。启动（launch）无入参，发现与拉起都在主进程。规格见 `docs/custom/custom-settings.md`。
