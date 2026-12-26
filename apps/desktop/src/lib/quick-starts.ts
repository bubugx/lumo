import { isLumoAppearanceImage as isQuickStartImage } from "@lumo/protocol/lumo";
import {
  Bug,
  Code2,
  Compass,
  FileText,
  Lightbulb,
  ListChecks,
  Search,
  Sparkles,
} from "lucide-react";
import { create } from "zustand";
import { subscribeLocale, t } from "./i18n";

export interface QuickStart {
  id: string;
  title: string;
  prompt: string;
  icon?: string;
}
export const quickStartIcons = {
  document: { glyph: FileText, label: () => t("文档", "Document") },
  bug: { glyph: Bug, label: () => t("排查", "Debug") },
  code: { glyph: Code2, label: () => t("代码", "Code") },
  search: { glyph: Search, label: () => t("搜索", "Search") },
  sparkles: { glyph: Sparkles, label: () => t("灵感", "Sparkles") },
  compass: { glyph: Compass, label: () => t("探索", "Compass") },
  checklist: { glyph: ListChecks, label: () => t("清单", "Checklist") },
  lightbulb: { glyph: Lightbulb, label: () => t("想法", "Lightbulb") },
};

export function isQuickStartPreset(value: unknown): value is keyof typeof quickStartIcons {
  return typeof value === "string" && Object.hasOwn(quickStartIcons, value);
}

export { isQuickStartImage };

export const quickStartLimit = 12;
const quickStartPresets = [
  {
    id: "requirements",
    icon: "document",
    title: ["把想法变成方案", "Turn an idea into a plan"],
    prompt: [
      "我想实现一个需求：\n\n请先帮我梳理目标、使用场景与验收标准，指出需要澄清的问题，再给出可执行的方案。",
      "I want to build a feature:\n\nHelp me define the goal, use cases, and acceptance criteria. Flag any open questions, then propose an implementation plan.",
    ],
  },
  {
    id: "debug",
    icon: "bug",
    title: ["一起排查问题", "Debug a problem"],
    prompt: [
      "我遇到了一个问题：\n\n请根据现象、错误信息与相关上下文定位原因，给出修复方案，并说明如何验证。缺少信息时先向我确认。",
      "I ran into a problem:\n\nUse the symptoms, errors, and context to find the cause. Propose a fix and explain how to verify it. Ask me for any information you need.",
    ],
  },
  {
    id: "project",
    icon: "code",
    title: ["快速理解项目", "Get to know a project"],
    prompt: [
      "请帮我了解当前项目的用途、结构、启动方式与核心流程，指出主要入口和关键模块。请先确认可用的项目文件，再引用具体位置说明。",
      "Explain what this project does, how it is organized, how to run it, and how its main workflows work. Inspect the available files first, then cite the key entry points and modules.",
    ],
  },
  {
    id: "research",
    icon: "search",
    title: ["整理资料与结论", "Summarize research"],
    prompt: [
      "我需要整理这些资料：\n\n请提炼关键事实、归纳不同观点，并整理成清晰的结论与后续行动。注明依据；没有充分信息的地方请标出来。",
      "I need to organize these materials:\n\nExtract key facts and summarize the different viewpoints. Write clear conclusions and next steps, cite your sources, and point out any gaps in the evidence.",
    ],
  },
];

export const defaultQuickStarts: QuickStart[] = quickStartPresets.map(
  ({ id, icon, title, prompt }) => ({
    id,
    icon,
    get title() {
      return t(title[0], title[1]);
    },
    get prompt() {
      return t(prompt[0], prompt[1]);
    },
  }),
);

export function getQuickStartIcon(item: QuickStart) {
  return (
    item.icon ?? defaultQuickStarts.find((preset) => preset.id === item.id)?.icon ?? "sparkles"
  );
}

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
    const icon =
      isQuickStartPreset(item.icon) || isQuickStartImage(item.icon) ? item.icon : undefined;
    return {
      id: item.id,
      title: item.title.trim(),
      prompt: item.prompt.trim(),
      ...(icon === undefined ? {} : { icon }),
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
  return localizedQuickStarts(readCustomQuickStarts(raw));
}
function localizedQuickStarts(items: QuickStart[] | undefined): QuickStart[] {
  if (!items) return defaultQuickStarts.map((item) => ({ ...item }));
  return items.map((item) => {
    const preset = quickStartPresets.find(({ id }) => id === item.id);
    if (!preset) return item;
    // Saved presets can retain their text while the user changes an icon or their order.
    return {
      ...item,
      title: preset.title.includes(item.title) ? t(preset.title[0], preset.title[1]) : item.title,
      prompt: preset.prompt.includes(item.prompt)
        ? t(preset.prompt[0], preset.prompt[1])
        : item.prompt,
    };
  });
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
  items: localizedQuickStarts(customItems),
  save(items) {
    const next = validateQuickStarts(items);
    localStorage.setItem(key, JSON.stringify(next));
    customItems = next;
    set({ items: localizedQuickStarts(next) });
  },
}));

subscribeLocale(() => {
  useQuickStarts.setState({ items: localizedQuickStarts(customItems) });
});
