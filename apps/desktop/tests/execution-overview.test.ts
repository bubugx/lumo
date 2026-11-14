import { describe, expect, it, vi } from "vitest";
import { executionOverview } from "../src/lib/execution-overview";
import type { Message } from "../src/lib/types";
vi.mock("../src/lib/store", () => ({
  useHub: { getState: () => ({ update: vi.fn() }) },
}));
import { mirrorTabs, restoreToolTab } from "../src/lib/tool-resources";
import { useToolDock } from "../src/lib/tool-dock";
const message = (id: string, fields: Partial<Message> = {}): Message => ({
  id,
  role: "assistant",
  name: "Agent",
  time: 1,
  blocks: [],
  ...fields,
});
describe("Execution overview", () => {
  it("keeps the latest change per path without adding repeated diff counts", () => {
    const overview = executionOverview({
      messages: [
        message("one", {
          fileChanges: [
            { path: "app.ts", status: "M", additions: 10, deletions: 2 },
          ],
        }),
        message("two", {
          fileChanges: [
            { path: "app.ts", status: "M", additions: 4, deletions: 1 },
            { path: "new.md", status: "A", additions: 3, deletions: 0 },
          ],
        }),
      ],
    });
    expect(overview.files).toHaveLength(2);
    expect(overview.additions).toBe(7);
    expect(overview.deletions).toBe(1);
  });
  it("uses completed file tools for non-Git work and ignores partial or failed changes", () => {
    const block = (status: string) => ({
      id: status,
      type: "tool" as const,
      status,
      text: JSON.stringify({
        type: "fileChange",
        changes: [
          {
            path: status + ".ts",
            kind: { type: "update" },
            diff: "--- a\n+++ b\n-old\n+new\n+line",
          },
        ],
      }),
    });
    const result = executionOverview({
      messages: [
        message("tools", {
          blocks: [block("completed"), block("failed"), block("running")],
        }),
      ],
    });
    expect(result.files).toEqual([
      { path: "completed.ts", status: "M", additions: 2, deletions: 1 },
    ]);
  });
  it("collects only user-sent sources, preserving identity and owner message", () => {
    const a = {
      id: "a",
      name: "first.png",
      path: "/attachments/a/first.png",
      mime: "image/png",
      size: 42,
    };
    const b = { ...a, id: "b", name: "second.png" };
    const result = executionOverview({
      messages: [
        message("user-1", { role: "user", attachments: [a] }),
        message("agent", { attachments: [b] }),
        message("user-2", { role: "user", attachments: [a, b] }),
      ],
    });
    expect(result.sources.map((s) => [s.id, s.messageId])).toEqual([
      ["b", "user-2"],
      ["a", "user-1"],
    ]);
  });
  it("bounds mirrors to existing live-capable resources and restores the same tab", () => {
    useToolDock.setState({ tabs: [], activeId: "" });
    const dock = useToolDock.getState();
    const browser = dock.open("browser", {
      url: "https://example.com",
      sessionId: "one",
    });
    dock.open("terminal", { shell: false, sessionId: "one" });
    dock.open("files", { sessionId: "one" });
    dock.open("plugin", { pluginId: "design", sessionId: "other" });
    dock.activateContext("one");
    const shell = dock.open("terminal", {
      shell: true,
      terminalId: "actual-pty",
      sessionId: "one",
    });
    expect(
      mirrorTabs(useToolDock.getState().tabs, "one", shell.id, [{id:"actual-pty",running:true,sessionId:"one",cwd:"/tmp",title:"shell",startedAt:1}]).map((t) => t.id),
    ).toEqual([shell.id]);
    const count = useToolDock.getState().tabs.length;
    restoreToolTab(browser);
    expect(useToolDock.getState().activeId).toBe(browser.id);
    expect(useToolDock.getState().tabs).toHaveLength(count);
    expect(
      useToolDock.getState().tabs.find((t) => t.id === shell.id)?.terminalId,
    ).toBe("actual-pty");
  });
});
