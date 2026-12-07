/**
 * 内置 fox 主配置：完整模板（含 animations）+ 保留用户在设置页改过的宠物级字段。
 * 只写 pets 不写 animations 会让 host 回退蓝毛默认动画名 → 素材 404 → 整窗透明（r2 教训）；
 * 重部署整文件覆盖又会把用户调好的尺寸/位置冲掉，所以模板升级时把这几个字段从旧配置带过来。
 * 模板不含人设（whisperPrompt）且关闭碎碎念（whisperEnabled: false）：桌宠没有 AI 对话能力，
 * r9 / r10 起不再部署与开启；这两个字段都不在可调名单里，重部署按模板重置。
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
