import { parse, stringify } from "yaml";
export const ruleScenes = {
  coding: "代码编写",
  architecture: "架构设计",
  ui: "界面设计",
  product: "产品规划",
} as const;
export type RuleMode = "always" | "manual" | "scenario";
export type RuleScene = keyof typeof ruleScenes;
export function ruleParts(content: string) {
  const match = content
    .replace(/\r\n/g, "\n")
    .match(/^\uFEFF?---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  let metadata: Record<string, unknown> = {};
  if (match) {
    try {
      const value = parse(match[1]);
      if (value && typeof value === "object" && !Array.isArray(value)) metadata = value;
    } catch {
      /* Legacy documents stay readable. */
    }
  }
  const mode = metadata.lumoRuleMode;
  return {
    metadata,
    body: match ? match[2].replace(/^\n/, "") : content,
    mode: (["always", "manual", "scenario"].includes(String(mode)) ? mode : "always") as RuleMode,
    scenes: (Array.isArray(metadata.lumoRuleScenes) ? metadata.lumoRuleScenes : []).filter(
      (s): s is RuleScene => typeof s === "string" && s in ruleScenes,
    ),
    keywords: typeof metadata.lumoRuleKeywords === "string" ? metadata.lumoRuleKeywords : "",
  };
}
export function serializeRule(
  content: string,
  mode: RuleMode,
  scenes: RuleScene[],
  keywords: string,
  metadata: Record<string, unknown> = {},
) {
  return `---\n${stringify({ ...metadata, lumoRuleMode: mode, lumoRuleScenes: scenes, lumoRuleKeywords: keywords.trim() })}---\n\n${content}\n`;
}
const sceneMatchers: Record<RuleScene, RegExp> = {
  coding:
    /代码|编写|编程|开发|实现|修复|测试|重构|函数|接口|\b(code|coding|implement|fix|debug|test|refactor|api)\b/i,
  architecture: /架构|系统设计|模块设计|技术方案|\b(architecture|architectural|system design)\b/i,
  ui: /界面|页面|交互|视觉|样式|设计稿|\b(ui|ux|css|figma|layout|frontend)\b/i,
  product: /产品|需求|规划|路线图|用户故事|\b(product|roadmap|requirements|planning)\b/i,
};
export function ruleApplies(content: string, prompt: string, explicit = false) {
  if (explicit) return true;
  const rule = ruleParts(content);
  if (rule.mode === "always") return true;
  if (rule.mode === "manual") return false;
  return (
    rule.scenes.some((scene) => sceneMatchers[scene].test(prompt)) ||
    rule.keywords
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .some((k) => prompt.toLocaleLowerCase().includes(k.toLocaleLowerCase()))
  );
}
