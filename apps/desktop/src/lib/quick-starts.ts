import { create } from "zustand";
import { subscribeLocale, t } from "./i18n";

export interface QuickStart {
  id: string;
  title: string;
  prompt: string;
}
export const quickStartLimit = 12;
export const defaultQuickStarts: QuickStart[] = [
  {
    id: "requirements",
    get title() {
      return t("把想法变成方案", "Turn an idea into a plan");
    },
    get prompt() {
      return t(
        "我想实现一个需求：\n\n请先帮我梳理目标、使用场景与验收标准，指出需要澄清的问题，再给出可执行的方案。",
        "I want to build a feature:\n\nHelp me define the goal, use cases, and acceptance criteria. Flag any open questions, then propose an implementation plan.",
      );
    },
  },
  {
    id: "debug",
    get title() {
      return t("一起排查问题", "Debug a problem");
    },
    get prompt() {
      return t(
        "我遇到了一个问题：\n\n请根据现象、错误信息与相关上下文定位原因，给出修复方案，并说明如何验证。缺少信息时先向我确认。",
        "I ran into a problem:\n\nUse the symptoms, errors, and context to find the cause. Propose a fix and explain how to verify it. Ask me for any information you need.",
      );
    },
  },
  {
    id: "project",
    get title() {
      return t("快速理解项目", "Get to know a project");
    },
    get prompt() {
      return t(
        "请帮我了解当前项目的用途、结构、启动方式与核心流程，指出主要入口和关键模块。请先确认可用的项目文件，再引用具体位置说明。",
        "Explain what this project does, how it is organized, how to run it, and how its main workflows work. Inspect the available files first, then cite the key entry points and modules.",
      );
    },
  },
  {
    id: "research",
    get title() {
      return t("整理资料与结论", "Summarize research");
    },
    get prompt() {
      return t(
        "我需要整理这些资料：\n\n请提炼关键事实、归纳不同观点，并整理成清晰的结论与后续行动。注明依据；没有充分信息的地方请标出来。",
        "I need to organize these materials:\n\nExtract key facts and summarize the different viewpoints. Write clear conclusions and next steps, cite your sources, and point out any gaps in the evidence.",
      );
    },
  },
];
const key = "lumo.quick-starts.v1";
export function validateQuickStarts(value: unknown): QuickStart[] {
  if (!Array.isArray(value) || value.length > quickStartLimit)
    throw new Error(
      t(
        "最多保存 {0} 条快速开始提示",
        "You can save up to {0} quick-start prompts.",
        quickStartLimit,
      ),
    );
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
        t(
          "请为每条提示填写标题（最多 40 字）与提示词（最多 8000 字）",
          "Give each prompt a title of up to 40 characters and a body of up to 8,000 characters.",
        ),
      );
    ids.add(item.id);
    return {
      id: item.id,
      title: item.title.trim(),
      prompt: item.prompt.trim(),
    };
  });
}
function readCustomQuickStarts(raw: string | null): QuickStart[] | undefined {
  try {
    if (raw !== null) return validateQuickStarts(JSON.parse(raw));
  } catch {
    return undefined;
  }
}
export function loadQuickStarts(raw: string | null): QuickStart[] {
  return readCustomQuickStarts(raw) ?? defaultQuickStarts.map((p) => ({ ...p }));
}
function initial() {
  try {
    return readCustomQuickStarts(localStorage.getItem(key));
  } catch {
    return undefined;
  }
}
let customItems = initial();
export const useQuickStarts = create<{
  items: QuickStart[];
  save: (items: QuickStart[]) => void;
}>((set) => ({
  items: customItems ?? loadQuickStarts(null),
  save(items) {
    const next = validateQuickStarts(items);
    localStorage.setItem(key, JSON.stringify(next));
    customItems = next;
    set({ items: next });
  },
}));

subscribeLocale(() => {
  if (customItems === undefined) useQuickStarts.setState({ items: loadQuickStarts(null) });
});
