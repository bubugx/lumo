import { describe, expect, it } from "vitest";
import { setLanguagePreference } from "../src/lib/i18n";
import {
  defaultQuickStarts,
  getQuickStartIcon,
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
    expect(loadQuickStarts(JSON.stringify([{ id: "broken" }]))).toEqual(defaultQuickStarts);
    expect(() => validateQuickStarts([{ id: "empty", title: " ", prompt: " " }])).toThrow();
    expect(() => validateQuickStarts([defaultQuickStarts[0], defaultQuickStarts[0]])).toThrow();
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

  it("keeps preset and custom image icons across save and reload", () => {
    const image =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=";
    const items = [
      { ...defaultQuickStarts[3], icon: image },
      { ...defaultQuickStarts[0], icon: "checklist" },
    ];
    const loaded = loadQuickStarts(JSON.stringify(validateQuickStarts(items)));
    expect(loaded).toEqual(items);
    expect(loaded.map(getQuickStartIcon)).toEqual([image, "checklist"]);
  });

  it("translates saved preset copy while preserving customized fields, icons and order", async () => {
    await setLanguagePreference("zh-CN");
    const saved = JSON.stringify([
      { ...defaultQuickStarts[1], title: "我的排查流程", icon: "checklist" },
      { ...defaultQuickStarts[0], prompt: "只核对指定项目" },
      { id: "custom", title: defaultQuickStarts[0].title, prompt: "自定义内容" },
    ]);
    try {
      await setLanguagePreference("en");
      const loaded = loadQuickStarts(saved);
      expect(loaded.map((item) => item.id)).toEqual(["debug", "requirements", "custom"]);
      expect(loaded[0]).toEqual({
        ...defaultQuickStarts[1],
        title: "我的排查流程",
        icon: "checklist",
      });
      expect(loaded[1]).toEqual({ ...defaultQuickStarts[0], prompt: "只核对指定项目" });
      expect(loaded[2]).toEqual({ id: "custom", title: "把想法变成方案", prompt: "自定义内容" });
    } finally {
      await setLanguagePreference("system");
    }
  });

  it("retains earlier prompts and falls back for missing or unsupported icons", () => {
    const old = [
      { id: "debug", title: "改过的标题", prompt: "改过的提示词" },
      { id: "custom", title: "自定义提示", prompt: "分析结果", icon: "https://example.test/p.png" },
      { id: "research", title: "其他提示", prompt: "提供依据", icon: "constructor" },
    ];
    const loaded = loadQuickStarts(JSON.stringify(old));
    expect(loaded.map((item) => item.title)).toEqual(old.map((item) => item.title));
    expect(loaded.every((item) => item.icon === undefined)).toBe(true);
    expect(loaded.map(getQuickStartIcon)).toEqual(["bug", "sparkles", "search"]);
  });
});
