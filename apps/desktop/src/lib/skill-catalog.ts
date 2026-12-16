export function skillCatalog(skills: readonly { name: string; path: string }[]): string {
  if (!skills.length) return "";
  const groups = new Map<string, Map<string, string>>();
  const lines = new Set<string>();
  const entry = (name: string, path: string) =>
    `- ${JSON.stringify(name)} → ${JSON.stringify(path)}`;
  for (const { name, path } of skills) {
    // Only abbreviate paths that can be recovered exactly from the displayed name.
    const sep = path.endsWith("\\SKILL.md") ? "\\" : "/";
    const suffix = `${sep}${name}${sep}SKILL.md`;
    if (!name || /[\\/]/.test(name) || !path.endsWith(suffix) || path.includes("<名称>")) {
      lines.add(entry(name, path));
      continue;
    }
    const template = `${path.slice(0, -suffix.length)}${sep}<名称>${sep}SKILL.md`;
    const group = groups.get(template) ?? new Map<string, string>();
    group.set(name, path);
    groups.set(template, group);
  }
  for (const [template, group] of groups) {
    const names = [...group.keys()].sort();
    lines.add(
      names.length === 1
        ? entry(names[0], group.get(names[0])!)
        : `- ${JSON.stringify(template)} 名称列表 ${JSON.stringify(names)}`,
    );
  }
  return `## 可用 Skills\n根据任务需要读取 SKILL.md 及包内依赖。\n${[...lines].sort().join("\n")}`;
}
