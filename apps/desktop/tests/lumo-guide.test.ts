import { describe, expect, it } from "vitest";
import { LUMO_MENTION, lumoGuideInstructions, lumoMention } from "../src/lib/lumo-guide";
import { mentionGroup, mentionMatches } from "../src/lib/mention-suggestions";

describe("Lumo capability reference", () => {
  it("is discoverable by name and purpose in its own mention group", () => {
    expect(lumoMention.id).toBe(LUMO_MENTION);
    for (const query of ["lumo", "ＬＵＭＯ", "能力", "指南", "capabilities"])
      expect(mentionMatches(lumoMention, query), query).toBe(true);
    expect(mentionGroup(lumoMention)).toBe("Lumo 能力指南");
  });

  it("only requests read-only consultation when explicitly referenced", () => {
    expect(lumoGuideInstructions([])).toBe("");
    expect(lumoGuideInstructions(["someone-else"])).toBe("");
    const instructions = lumoGuideInstructions([LUMO_MENTION]);
    expect(instructions).toContain("tools_read");
    expect(instructions).toContain("当前可发现的工具");
    expect(instructions).toContain("不代表批准创建、修改、派发或执行任务");
  });
});
