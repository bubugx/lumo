import { describe, expect, it } from "vitest";
import {
  defaultQuickStarts,
  loadQuickStarts,
  validateQuickStarts,
} from "../src/lib/quick-starts";

describe("quick start persistence", () => {
  it("keeps user edits, order and intentional empty lists across reloads", () => {
    const items = [
      { id: "custom", title: " 检查变更 ", prompt: " 请审阅当前变更。 " },
      defaultQuickStarts[0],
    ];
    const saved = validateQuickStarts(items);
    expect(loadQuickStarts(JSON.stringify(saved))).toEqual([
      { id: "custom", title: "检查变更", prompt: "请审阅当前变更。" },
      defaultQuickStarts[0],
    ]);
    expect(loadQuickStarts("[]")).toEqual([]);
  });
  it("falls back on damaged storage and rejects invalid edits before saving", () => {
    expect(loadQuickStarts("{broken")).toEqual(defaultQuickStarts);
    expect(loadQuickStarts(JSON.stringify([{ id: "broken" }]))).toEqual(
      defaultQuickStarts,
    );
    expect(() =>
      validateQuickStarts([{ id: "empty", title: " ", prompt: " " }]),
    ).toThrow();
    expect(() =>
      validateQuickStarts([defaultQuickStarts[0], defaultQuickStarts[0]]),
    ).toThrow();
    expect(() =>
      validateQuickStarts(
        Array.from({ length: 13 }, (_, i) => ({
          id: String(i),
          title: "title",
          prompt: "prompt",
        })),
      ),
    ).toThrow();
    const defaults = loadQuickStarts(null);
    defaults[0].title = "changed";
    expect(defaultQuickStarts[0].title).toBe("把想法变成方案");
  });
});
