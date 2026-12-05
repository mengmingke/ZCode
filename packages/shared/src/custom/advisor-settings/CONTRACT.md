# advisor-settings-protocol

顾问（advisor）的全局配置契约。配置文件落在 `<cliStorageRoot>/advisor.json`，由桌面主进程读写、core 每次咨询时读；文件缺失或损坏一律降级为默认关闭。顾问模型从活 catalog 选，可跨厂（2026-12-05 放开 v1 的 GLM 系限制），且必须 ≠ 主模型。规格见 `docs/custom/advisor.md`。
