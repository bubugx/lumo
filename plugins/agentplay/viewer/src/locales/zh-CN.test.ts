import { describe, it, expect } from "vitest";
import { translate, installChineseLocale } from "./zh-CN";
describe("Chinese plugin presentation", () => {
  it("translates core capabilities, labels, and dynamic headings", () => {
    for (const [source, expected] of [
      ["Sessions", "会话"],
      ["Insights", "统计洞察"],
      ["Run health", "运行健康度"],
      ["Autotune", "自动调优"],
      ["Pending Approval", "待审批"],
      ["Codex session in api", "Codex · api 会话"],
      ["12 calls", "12 次调用"],
    ])
      expect(translate(source)).toBe(expected);
  });
  it("keeps model identifiers, code and file paths intact", () => {
    for (const text of [
      "gpt-6-luna",
      "src/session.ts",
      "mcp__server__read",
      "Claude Code",
      "npm test",
    ])
      expect(translate(text)).toBe(text);
  });
  it("localizes dynamic DOM text and accessible attributes without replacing nodes", async () => {
    const root = document.createElement("div");
    root.innerHTML = '<button aria-label="Playback speed">Sessions</button><code>Read</code>';
    document.body.append(root);
    const stop = installChineseLocale(root);
    const button = root.firstElementChild;
    expect(button?.textContent).toBe("会话");
    expect(button?.getAttribute("aria-label")).toBe("播放速度");
    expect(root.querySelector("code")?.textContent).toBe("Read");
    button!.textContent = "Insights";
    await new Promise((r) => setTimeout(r, 0));
    expect(button?.textContent).toBe("统计洞察");
    expect(root.firstElementChild).toBe(button);
    stop();
    root.remove();
  });
});
