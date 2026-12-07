import type { DesktopPetScope, DesktopPetUpdate } from "./contract.js";

export const changePetSize: DesktopPetUpdate = { id: "main", changes: { size: 420 } };

/** 宠物级：改名（人设 `whisperPrompt` 与碎碎念开关 `whisperEnabled` 已不再暴露：桌宠没有 AI 对话能力）。 */
export const changePetName: DesktopPetUpdate = {
  id: "glm-fox",
  changes: { name: "小狐娘" },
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
