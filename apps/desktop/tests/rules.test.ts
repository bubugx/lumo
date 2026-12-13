import { describe, it, expect } from "vitest";
import { ruleApplies, ruleParts, serializeRule } from "../src/lib/rules";
describe("rule application policy", () => {
  it("preserves legacy always rules and unrelated metadata", () => {
    expect(ruleApplies("legacy rule", "")).toBe(true);
    const doc = serializeRule("不要省略测试", "manual", [], "", { description: "旧描述" });
    expect(ruleParts(doc)).toMatchObject({ mode: "manual", metadata: { description: "旧描述" } });
    expect(ruleParts(doc).body.trim()).toBe("不要省略测试");
  });
  it("manual rules only apply when referenced", () => {
    const doc = serializeRule("manual", "manual", [], "");
    expect(ruleApplies(doc, "修复代码")).toBe(false);
    expect(ruleApplies(doc, "修复代码", true)).toBe(true);
  });
  it("scenario rules match chosen task scenes or custom keywords", () => {
    const doc = serializeRule("ui rule", "scenario", ["ui"], "可访问性, accessibility");
    expect(ruleApplies(doc, "按 Figma 设计稿实现界面")).toBe(true);
    expect(ruleApplies(doc, "编写数据库迁移")).toBe(false);
    expect(ruleApplies(doc, "检查可访问性")).toBe(true);
    expect(ruleApplies(doc, "Review accessibility")).toBe(true);
    expect(ruleApplies(doc, "数据库迁移", true)).toBe(true);
  });
});
