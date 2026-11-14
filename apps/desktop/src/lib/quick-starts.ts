import { create } from "zustand";

export interface QuickStart {
  id: string;
  title: string;
  prompt: string;
}
export const quickStartLimit = 12;
export const defaultQuickStarts: QuickStart[] = [
  {
    id: "requirements",
    title: "把想法变成方案",
    prompt:
      "我想实现一个需求：\n\n请先帮我梳理目标、使用场景与验收标准，指出需要澄清的问题，再给出可执行的方案。",
  },
  {
    id: "debug",
    title: "一起排查问题",
    prompt:
      "我遇到了一个问题：\n\n请根据现象、错误信息与相关上下文定位原因，给出修复方案，并说明如何验证。缺少信息时先向我确认。",
  },
  {
    id: "project",
    title: "快速理解项目",
    prompt:
      "请帮我了解当前项目的用途、结构、启动方式与核心流程，指出主要入口和关键模块。请先确认可用的项目文件，再引用具体位置说明。",
  },
  {
    id: "research",
    title: "整理资料与结论",
    prompt:
      "我需要整理这些资料：\n\n请提炼关键事实、归纳不同观点，并整理成清晰的结论与后续行动。注明依据；没有充分信息的地方请标出来。",
  },
];
const key = "lumo.quick-starts.v1";
export function validateQuickStarts(value: unknown): QuickStart[] {
  if (!Array.isArray(value) || value.length > quickStartLimit)
    throw new Error(`最多保存 ${quickStartLimit} 条快速开始提示`);
  const ids = new Set<string>();
  return value.map((item) => {
    if (
      !item ||
      typeof item.id !== "string" ||
      !item.id ||
      ids.has(item.id) ||
      typeof item.title !== "string" ||
      !item.title.trim() ||
      item.title.trim().length > 40 ||
      typeof item.prompt !== "string" ||
      !item.prompt.trim() ||
      item.prompt.trim().length > 8000
    )
      throw new Error(
        "请为每条提示填写标题（最多 40 字）与提示词（最多 8000 字）",
      );
    ids.add(item.id);
    return {
      id: item.id,
      title: item.title.trim(),
      prompt: item.prompt.trim(),
    };
  });
}
export function loadQuickStarts(raw: string | null): QuickStart[] {
  try {
    return raw === null
      ? defaultQuickStarts.map((p) => ({ ...p }))
      : validateQuickStarts(JSON.parse(raw));
  } catch {
    return defaultQuickStarts.map((p) => ({ ...p }));
  }
}
function initial() {
  try {
    return loadQuickStarts(localStorage.getItem(key));
  } catch {
    return loadQuickStarts(null);
  }
}
export const useQuickStarts = create<{
  items: QuickStart[];
  save: (items: QuickStart[]) => void;
}>((set) => ({
  items: initial(),
  save(items) {
    const next = validateQuickStarts(items);
    localStorage.setItem(key, JSON.stringify(next));
    set({ items: next });
  },
}));
