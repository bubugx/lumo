import { describe, it, expect } from "vitest";
import { installViewerLocale } from "./presentation";
import { translate } from "./zh-CN";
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
    const stop = installViewerLocale(root, true);
    const button = root.firstElementChild;
    expect(root.lang).toBe("zh-CN");
    expect(button?.textContent).toBe("会话");
    expect(button?.getAttribute("aria-label")).toBe("播放速度");
    expect(root.querySelector("code")?.textContent).toBe("Read");
    button!.textContent = "Insights";
    await new Promise((r) => setTimeout(r, 0));
    expect(button?.textContent).toBe("统计洞察");
    expect(root.firstElementChild).toBe(button);
    root.lang = "en";
    window.dispatchEvent(new Event("lumo:language-change"));
    expect(button?.textContent).toBe("Insights");
    expect(button?.getAttribute("aria-label")).toBe("Playback speed");
    stop();
    root.remove();
  });
});

describe("hosted viewer language", () => {
  it("uses an English host on first paint and switches live without replacing the editor", async () => {
    const root = document.createElement("div");
    root.lang = "en";
    root.setAttribute("data-lumo-plugin", "");
    root.innerHTML = `
      <button aria-label="Playback speed">Sessions</button>
      <textarea>Copy</textarea>
      <span>上下文</span>
      <span data-agentplay-engine-copy>上下文</span>
      <code>Read</code>
    `;
    document.body.append(root);
    const stop = installViewerLocale(root);
    const button = root.querySelector("button")!;
    const editor = root.querySelector("textarea")!;
    const data = [...root.querySelectorAll("span")];
    const setLocale = (locale: "en" | "zh-CN") => {
      root.lang = locale;
      window.dispatchEvent(new Event("lumo:language-change"));
    };

    try {
      expect(button.textContent).toBe("Sessions");
      expect(document.title).toBe("AgentPlay · Execution Analytics");
      expect(data[0].textContent).toBe("上下文");
      expect(data[1].textContent).toBe("Context");
      editor.value = "A draft entered before switching";
      editor.focus();

      setLocale("zh-CN");
      expect(button.textContent).toBe("会话");
      expect(button.getAttribute("aria-label")).toBe("播放速度");
      expect(data[1].textContent).toBe("上下文");
      button.firstChild!.textContent = "Insights";
      button.setAttribute("aria-label", "Close");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(button.textContent).toBe("统计洞察");
      expect(button.getAttribute("aria-label")).toBe("关闭");

      setLocale("en");
      expect(button.textContent).toBe("Insights");
      expect(button.getAttribute("aria-label")).toBe("Close");
      expect(root.firstElementChild).toBe(button);
      expect(document.activeElement).toBe(editor);
      expect(editor.value).toBe("A draft entered before switching");
      expect(root.querySelector("code")?.textContent).toBe("Read");

      setLocale("zh-CN");
      expect(button.textContent).toBe("统计洞察");
      button.lastChild!.textContent = "Autotune";
      button.removeAttribute("aria-label");
      setLocale("en");
      expect(button.textContent).toBe("Autotune");
      expect(button.hasAttribute("aria-label")).toBe(false);
    } finally {
      stop();
      root.remove();
    }
  });
});
