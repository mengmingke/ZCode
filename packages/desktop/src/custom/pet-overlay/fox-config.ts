/**
 * 内置 fox 主配置：完整模板（含 animations / whisperPrompt）+ 保留用户在设置页改过的宠物级字段。
 * 只写 pets 不写 animations 会让 host 回退蓝毛默认动画名 → 素材 404 → 整窗透明（r2 教训）；
 * 重部署整文件覆盖又会把用户调好的尺寸/位置冲掉，所以模板升级时把这几个字段从旧配置带过来。
 */
const USER_TUNABLE = [
  "name",
  "size",
  "position",
  "display",
  "fixedEnabled",
  "workStatusEnabled",
] as const;

type Pet = Record<string, unknown>;
type Template = Record<string, unknown> & { pets?: Pet[] };

export function buildFoxMainConfig(template: Template, previousPet?: Pet): Record<string, unknown> {
  const foxPet: Pet = { ...template.pets?.[0], id: "glm-fox", display: "desktop" };
  if (previousPet) {
    for (const key of USER_TUNABLE) {
      if (key in previousPet) foxPet[key] = previousPet[key];
    }
  }
  return { ...template, pets: [foxPet] };
}
