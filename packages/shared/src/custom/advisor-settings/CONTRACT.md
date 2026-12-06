# advisor-settings-protocol

顾问（advisor）的全局配置契约。桌面主进程读写 `<cliStorageRoot>/advisor.json`，core 每次咨询时读。配置缺失或损坏不自动启用。默认预设、档位和超时见 `docs/custom/advisor.md` §3。

- 只保留快判、深审、承诺型把关的每轮次数。读取旧文件时忽略顶层和 `deepTier` / `commitmentTier` 的 `perSessionBudget`，其他未知字段与现有字段的非法值仍拒绝。缺少承诺型预算对象时补默认值，读取不写回磁盘。
- 更新只接受现用字段；省略的顶层键保留原值，保存时不再输出退役字段。模型从活 catalog 选择，且必须不同于主模型。
