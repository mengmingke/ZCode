import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * 把包内工作状态 hook 注册为 CLI 内联插件（plugins.dirs 默认启用，无需用户信任）。
 * 幂等：已登记不重写；顺带清理指向已不存在旧安装路径的同名条目（应用升级/搬家）。
 * 配置损坏时不覆盖（避免丢用户设置），返回 false。
 * 纯 node:fs/path，供 node 回归测试直接导入（index.ts 顶层有 electron 具名导入）。
 */
export function registerPetHookPlugin(configPath: string, hookDir: string): boolean {
  if (!existsSync(join(hookDir, "hooks", "hooks.json"))) return false;
  let raw: string | undefined;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch {
    // CLI 配置尚不存在（全新机器）→ 建最小结构。
  }
  let config: Record<string, unknown> = {};
  if (raw !== undefined) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
      config = parsed as Record<string, unknown>;
    } catch {
      return false;
    }
  }
  const pluginsRaw = config.plugins;
  const plugins =
    pluginsRaw && typeof pluginsRaw === "object" && !Array.isArray(pluginsRaw)
      ? (pluginsRaw as Record<string, unknown>)
      : {};
  const dirs = Array.isArray(plugins.dirs)
    ? plugins.dirs.filter((d): d is string => typeof d === "string")
    : [];
  const marker = "pet-runtime/hook-plugin";
  const kept = dirs.filter(
    (d) => d === hookDir || !d.replace(/\\/g, "/").endsWith(marker) || existsSync(d),
  );
  const next = kept.includes(hookDir) ? kept : [...kept, hookDir];
  if (next.length === dirs.length && next.every((d, i) => d === dirs[i])) return false;
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(
    configPath,
    `${JSON.stringify({ ...config, plugins: { ...plugins, dirs: next } }, null, 2)}\n`,
    "utf8",
  );
  return true;
}