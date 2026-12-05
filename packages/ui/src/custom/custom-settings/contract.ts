import type { LiquidGlassThemeRowProps } from "@/custom/liquid-glass-theme/index.js";

/**
 * 「设置 → 自定义」分区：顶部横向分段胶囊二级菜单（外观 / 顾问 / 桌宠），一次只显示所选功能。
 * 顾问分块内含配置表单与顾问用量面板。
 * workspace 作用域由设置页的当前工作区提供，供顾问读取主会话模型选择接口的活 catalog。
 */
export interface CustomSettingsSectionProps extends LiquidGlassThemeRowProps {
  /** 活 catalog 读取目标；为空时顾问模型下拉只保留存档值。 */
  workspacePath?: string | null;
  workspaceIdentity?: string | null;
}
