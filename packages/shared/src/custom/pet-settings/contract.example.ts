import type { DesktopPetScope, DesktopPetUpdate } from "./contract.js";

export const changePetSize: DesktopPetUpdate = { id: "main", changes: { size: 420 } };

/** 宠物级：改名 + 开关碎碎念；`whisperPrompt: null` 清除实例级人设（回落条目级）。 */
export const changePetPersona: DesktopPetUpdate = {
  id: "glm-fox",
  changes: { name: "小狐娘", whisperEnabled: true, whisperPrompt: null },
};

/** 全局：物理与字体必须整段提交（host 整段校验）。 */
export const changePetGlobals: DesktopPetUpdate = {
  id: "glm-fox",
  changes: {},
  globals: {
    confineToScreen: true,
    physics: {
      gravity: 900,
      restitution: 0.6,
      groundFriction: 3,
      ceilingBounce: true,
      throwPower: 1.2,
      petCollision: false,
    },
    font: { family: "kaiti", size: 24, followPet: true },
  },
};

/** 显示范围：仅在 ZCode 窗口内显示。 */
export const enableAppOnlyScope: DesktopPetScope = { appOnly: true };
