import { z } from "zod";

export const PET_CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
export const PET_DISPLAYS = ["desktop", "web", "both", "none"] as const;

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
const editableFields = {
  size: z.number().min(1),
  display: z.enum(PET_DISPLAYS),
  fixedEnabled: z.boolean(),
  workStatusEnabled: z.boolean(),
};

export const desktopPetSettingsSchema = z.object({
  id: petIdSchema,
  name: z.string(),
  ...editableFields,
  position: z.object(positionFields),
});

export const desktopPetUpdateSchema = z.strictObject({
  id: petIdSchema,
  changes: z
    .strictObject({ ...editableFields, position: z.strictObject(positionFields).partial() })
    .partial(),
});

export type DesktopPetSettings = z.infer<typeof desktopPetSettingsSchema>;
export type DesktopPetUpdate = z.infer<typeof desktopPetUpdateSchema>;
export type DesktopPetSettingsResult =
  | { status: "ready"; pets: DesktopPetSettings[] }
  | { status: "unavailable" | "invalid-config" | "failed" };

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
}

export const DesktopPetSettingsChannels = {
  Read: "zcode:custom:pet-settings:read",
  Update: "zcode:custom:pet-settings:update",
  Launch: "zcode:custom:pet-settings:launch",
  OpenMaidGuide: "zcode:custom:pet-settings:open-maid-guide",
  OpenConfigDir: "zcode:custom:pet-settings:open-config-dir",
} as const;
