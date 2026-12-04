# 蓝毛小女仆（备选角色）安装指引

GLM 小狐娘为内置默认角色。蓝毛小女仆（`dsh-pet` 默认角色 `main`）为**备选**，其动画素材约 53MB，不随贼Code 安装包发布，需自行安装后方可在「设置 → 自定义 → 桌宠」中选择。

## 方式一：独立插件版（推荐，素材与配置都在 `~/.dsh`）

1. 安装独立插件 `glm-fox-pet`（含 `dsh-pet@0.3.8` 依赖）：
   ```bash
   cd <glm-fox-pet 目录>
   npm install
   ```
2. 蓝毛小女仆素材已在依赖内：`node_modules/dsh-pet/assets/webm/`（108 个 `.webm`）。
   独立插件版默认就用包内 `assets/webm`，**无需额外复制**——`npm run pet` 启动后即有蓝毛小女仆。
3. 在贼Code「设置 → 自定义 → 桌宠」的角色下拉中选择「蓝毛小女仆」。选择排他：选中后小狐娘隐藏。

## 方式二：内置版手动安装素材到内置数据目录

内置版桌宠 host 的数据目录在 `<userData>/pet-home/dsh-pet/`（`<userData>` 为贼Code 用户数据目录，Windows 通常是 `%APPDATA%/贼Code` 或官方 app 名对应目录）。

1. 从任意 `dsh-pet@0.3.8` 安装取得 `assets/webm/` 全部 `.webm`。
2. 复制到内置数据目录的主素材链：
   ```
   <userData>/pet-home/dsh-pet/main-animation/webm/
   ```
   （内置 fox 已占用主角色位；蓝毛素材同名覆盖会替换 fox 动画，建议改用方式一避免冲突。）
3. 重启贼Code，在角色下拉中选择蓝毛小女仆。

## 配置路径速查

| 形态 | 配置目录 | 主素材目录 |
| --- | --- | --- |
| 独立插件版 | `~/.dsh/dsh-pet/` | `~/.dsh/dsh-pet/main-animation/webm/`（缺省回落包内 `assets/webm`） |
| 内置版 | `<userData>/pet-home/dsh-pet/` | `<userData>/pet-home/dsh-pet/main-animation/webm/` |

## 说明

- 未安装蓝毛素材时，角色下拉中蓝毛小女仆不可用；界面提供本指引入口与「打开配置目录」按钮。
- 余额功能在两种形态下均停用。
