import { z } from "zod";

export const PET_CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
export const PET_DISPLAYS = ["desktop", "web", "both", "none"] as const;
/** 气泡字体预设 id 白名单——与 dsh-pet host 的 FONT_FAMILY_SET 保持一致。 */
export const PET_FONT_FAMILIES = [
  "candy",
  "yahei",
  "youyuan",
  "kaiti",
  "simsun",
  "comic",
  "system",
] as const;
/** 气泡字号合法区间（px，含端点）——与 dsh-pet host 的 FONT_SIZE_MIN / FONT_SIZE_MAX 同一口径。 */
export const PET_FONT_SIZE_MIN = 4;
export const PET_FONT_SIZE_MAX = 200;

const petIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[^/\\:\p{Cc}]+$/u);
const positionFields = {
  corner: z.enum(PET_CORNERS),
  marginX: z.number(),
  marginY: z.number(),
};
/** 表单可编辑的宠物级字段（读回值与写入值共用同一套约束）。 */
const editableFields = {
  size: z.number().min(1),
  display: z.enum(PET_DISPLAYS),
  fixedEnabled: z.boolean(),
  workStatusEnabled: z.boolean(),
  whisperEnabled: z.boolean(),
  /** 实例级人设；`null` = 清除（回落条目级人设），表单用空串表示。 */
  whisperPrompt: z.string().nullable(),
  name: z.string().trim().min(1).max(64),
};

/** 读回值：host 合并后一定带 name / whisperEnabled；whisperPrompt 只在实例级写了人设时出现。 */
export const desktopPetSettingsSchema = z.object({
  id: petIdSchema,
  name: z.string(),
  size: z.number().min(1),
  display: z.enum(PET_DISPLAYS),
  fixedEnabled: z.boolean(),
  workStatusEnabled: z.boolean(),
  whisperEnabled: z.boolean().default(false),
  whisperPrompt: z.string().optional(),
  position: z.object(positionFields),
});

/**
 * 拖拽抛掷物理：host 对整段做校验（任一子键缺失/非法即整段非法），所以表单始终整段提交。
 * gravity ≥ 0（0 = 无重力）、restitution ∈ [0,1]、groundFriction ≥ 0、throwPower > 0。
 */
export const desktopPetPhysicsSchema = z.object({
  gravity: z.number().min(0),
  restitution: z.number().min(0).max(1),
  groundFriction: z.number().min(0),
  ceilingBounce: z.boolean(),
  throwPower: z.number().positive(),
  petCollision: z.boolean(),
});

/** 气泡字体：同样整段校验。size 只影响气泡与悬浮提示。 */
export const desktopPetFontSchema = z.object({
  family: z.enum(PET_FONT_FAMILIES),
  size: z.number().min(PET_FONT_SIZE_MIN).max(PET_FONT_SIZE_MAX),
  followPet: z.boolean(),
});

/** 全局字段（写在 host 用户层 main-config.jsonc 顶层，对所有宠物生效）。 */
export const desktopPetGlobalsSchema = z.object({
  notificationsEnabled: z.boolean(),
  confineToScreen: z.boolean(),
  physics: desktopPetPhysicsSchema,
  font: desktopPetFontSchema,
});

export type DesktopPetGlobals = z.infer<typeof desktopPetGlobalsSchema>;

/** host 内置默认值：读不到 / 字段缺失时表单据此兜底，避免提交半段对象被 host 判非法。 */
export const DESKTOP_PET_GLOBALS_DEFAULTS: DesktopPetGlobals = {
  notificationsEnabled: true,
  confineToScreen: false,
  physics: {
    gravity: 1400,
    restitution: 0.78,
    groundFriction: 2.5,
    ceilingBounce: true,
    throwPower: 1,
    petCollision: false,
  },
  font: { family: "candy", size: 21, followPet: true },
};

export const desktopPetUpdateSchema = z.strictObject({
  id: petIdSchema,
  changes: z
    .strictObject({ ...editableFields, position: z.strictObject(positionFields).partial() })
    .partial(),
  /** 全局字段：只提交本次改动的项；physics / font 一旦出现就是完整对象。 */
  globals: desktopPetGlobalsSchema.partial().optional(),
});

/**
 * 显示范围：`appOnly` = true 时桌宠只在 ZCode 窗口内显示（不压在其他软件与桌面上）。
 * 状态所有者是 pet-overlay（窗口模块），本协议只定义线形。
 */
export const desktopPetScopeSchema = z.strictObject({ appOnly: z.boolean() });

export type DesktopPetSettings = z.infer<typeof desktopPetSettingsSchema>;
export type DesktopPetUpdate = z.infer<typeof desktopPetUpdateSchema>;
export type DesktopPetScope = z.infer<typeof desktopPetScopeSchema>;
export type DesktopPetSettingsResult =
  | { status: "ready"; pets: DesktopPetSettings[]; globals: DesktopPetGlobals }
  | { status: "unavailable" | "invalid-config" | "failed" };
export type DesktopPetScopeResult =
  | { status: "ready"; scope: DesktopPetScope }
  | { status: "unavailable" | "failed" };

/** 启动本机桌宠的结果：ready 表示独立模式已起来并可读；failed 表示找不到或起不来。 */
export type DesktopPetLaunchResult = { status: "ready" | "failed" };

export interface DesktopPetSettingsPort {
  read(): Promise<DesktopPetSettingsResult>;
  update(input: DesktopPetUpdate): Promise<DesktopPetSettingsResult>;
  launch(): Promise<DesktopPetLaunchResult>;
  /** 打开蓝毛小女仆备选安装指引（随包发布的文档）。 */
  openMaidGuide(): Promise<{ success: boolean; error?: string }>;
  /** 在文件管理器中打开桌宠配置目录，便于用户安装备选素材。 */
  openConfigDir(): Promise<{ success: boolean; error?: string }>;
  /** 读桌宠显示范围（内置 overlay 未起时返回 unavailable）。 */
  readScope(): Promise<DesktopPetScopeResult>;
  /** 切换桌宠显示范围；立即重建 overlay 窗。 */
  updateScope(input: DesktopPetScope): Promise<DesktopPetScopeResult>;
}

export const DesktopPetSettingsChannels = {
  Read: "zcode:custom:pet-settings:read",
  Update: "zcode:custom:pet-settings:update",
  Launch: "zcode:custom:pet-settings:launch",
  OpenMaidGuide: "zcode:custom:pet-settings:open-maid-guide",
  OpenConfigDir: "zcode:custom:pet-settings:open-config-dir",
  ScopeRead: "zcode:custom:pet-settings:scope-read",
  ScopeUpdate: "zcode:custom:pet-settings:scope-update",
} as const;
