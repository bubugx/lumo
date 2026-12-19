import { describe, expect, it } from "vitest";
import { LUMO_MENTION, lumoGuideInstructions, lumoMention } from "../src/lib/lumo-guide";
import { mentionGroup, mentionMatches } from "../src/lib/mention-suggestions";

describe("Lumo concierge reference", () => {
  it("is discoverable by name and purpose in its own mention group", () => {
    expect(lumoMention.id).toBe(LUMO_MENTION);
    for (const query of ["lumo", "ＬＵＭＯ", "能力", "指南", "capabilities"])
      expect(mentionMatches(lumoMention, query), query).toBe(true);
    expect(mentionGroup(lumoMention)).toBe("Lumo 统一管家");
  });

  it("handles the current goal through the shared tools only when referenced", () => {
    expect(lumoGuideInstructions([])).toBe("");
    expect(lumoGuideInstructions(["someone-else"])).toBe("");
    const instructions = lumoGuideInstructions([LUMO_MENTION]);
    expect(instructions).toContain("tools_read");
    expect(instructions).toContain("当前可发现的工具");
    expect(instructions).toContain("concierge");
    expect(instructions).toContain("用户只要求分析或设计时");
    expect(instructions).toContain("真实执行结果");
    expect(instructions).toContain("仍受当前授权约束");
  });
});
