# advisor-settings-protocol

顾问（advisor）的全局配置契约。配置文件落在 `<cliStorageRoot>/advisor.json`，由桌面主进程读写、core 每次咨询时读；文件缺失或损坏一律降级为默认关闭。v1 只支持 GLM 系顾问模型且必须 ≠ 主模型。规格见 `docs/custom/advisor.md`。
