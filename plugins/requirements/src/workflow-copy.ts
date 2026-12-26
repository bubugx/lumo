import { uiText } from "@lumo/ui/locale";

const builtinStages: Readonly<Record<string, readonly [string, string]>> = {
  draft: ["草稿", "Draft"],
  ready: ["待开发", "Ready for development"],
  developing: ["开发中", "In development"],
  testing: ["测试中", "Testing"],
  done: ["已完成", "Completed"],
};

export const requirementStages = Object.entries(builtinStages).map(([id, [label]]) => ({
  id,
  label,
  ...(id === "done" ? { terminal: true } : {}),
}));

export function requirementStatus(id: string, label?: string) {
  const builtin = Object.hasOwn(builtinStages, id) ? builtinStages[id] : undefined;
  if (!builtin) return label || id;
  const [chinese, english] = builtin;
  return label && label !== chinese ? label : uiText(chinese, english);
}
