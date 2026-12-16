import { expect, test } from "vitest";
import { visibleAssistantText } from "@lumo/protocol/message-text";

test("host controls are absent from assistant prose without discarding surrounding results", () => {
  expect(
    visibleAssistantText(
      '完成复核。\n<lumo-team>{"state":"waiting","reason":"需授权","tasks":[]}</lumo-team>\n下一步说明。',
    ),
  ).toBe("完成复核。\n\n下一步说明。");
  expect(visibleAssistantText("交付已完成。\n<lumo-goal>complete</lumo-goal>")).toBe(
    "交付已完成。",
  );
  expect(visibleAssistantText("<lumo-team>{bad JSON}</lumo-team>结果")).toBe("结果");
  expect(
    visibleAssistantText("已检查组件。\n<lumo-title>分析短路数据页日期筛选范围</lumo-title>\n正文"),
  ).toBe("已检查组件。\n\n正文");
});

test("streaming control prefixes and bodies never flash raw metadata", () => {
  for (const tag of [
    '<lumo-team>{"tasks":[]}</lumo-team>',
    "<lumo-goal>continue</lumo-goal>",
    "<lumo-title>日期筛选范围</lumo-title>",
  ]) {
    for (let length = 6; length <= tag.length; length++)
      expect(visibleAssistantText("结果\n" + tag.slice(0, length))).toBe("结果");
  }
});

test("literal code samples and unrelated custom elements remain visible", () => {
  for (const source of [
    "`<lumo-goal>complete</lumo-goal>`",
    "```xml\n<lumo-team>{}</lumo-team>\n```",
    "~~~html\n<lumo-goal>blocked</lumo-goal>\n~~~",
    "```xml\n<lumo-team>",
    "<lumo-widget>用户组件</lumo-widget>",
  ])
    expect(visibleAssistantText(source)).toBe(source);
  expect(visibleAssistantText("`sample`\n<lumo-goal>blocked</lumo-goal>")).toBe("`sample`");
  expect(visibleAssistantText("`<lumo-title>示例</lumo-title>`")).toBe(
    "`<lumo-title>示例</lumo-title>`",
  );
});

test("hides automatic task protocol while keeping quoted examples", () => {
  expect(visibleAssistantText("成果已保存。\n<lumo-task>review</lumo-task>")).toBe("成果已保存。");
  expect(visibleAssistantText("`<lumo-task>continue</lumo-task>`")).toBe(
    "`<lumo-task>continue</lumo-task>`",
  );
});
