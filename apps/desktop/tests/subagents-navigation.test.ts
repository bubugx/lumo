import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../src/lib/types";

const hub = vi.hoisted(() => ({
  activeSession: "a",
  page: "workbench",
  tool: null as string | null,
  sessions: [] as Session[],
  update: vi.fn(),
}));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => hub } }));
import { openSubagents, mirrorTabs } from "../src/lib/tool-resources";
import { useToolDock } from "../src/lib/tool-dock";

function session(id: string, dispatched = true): Session {
  return {
    id,
    name: id,
    workspaceId: "",
    agentId: "codex",
    profileId: "",
    mode: "single",
    roleIds: [],
    nativeIds: {},
    status: "completed",
    created: 1,
    messages: [
      {
        id: "reply",
        role: "assistant",
        name: "Codex",
        time: 1,
        status: "completed",
        blocks: dispatched
          ? [
              {
                id: "spawn",
                type: "tool",
                text: JSON.stringify({
                  type: "collabAgentToolCall",
                  tool: "spawnAgent",
                  receiverThreadIds: ["child"],
                  agentsStates: { child: { status: "completed" } },
                }),
              },
            ]
          : [],
      },
    ],
  };
}
beforeEach(() => {
  Object.assign(hub, {
    activeSession: "a",
    page: "workbench",
    tool: null,
    sessions: [session("a"), session("b")],
  });
  hub.update.mockReset().mockImplementation((patch) => Object.assign(hub, patch));
  useToolDock.setState({ context: "a", selected: {}, tabs: [], activeId: "" });
});
it("opens the current conversation's subagents in one reusable tool tab without replacing existing tools", () => {
  const files = useToolDock.getState().open("files");
  openSubagents("a");
  const tab = useToolDock.getState().tabs.find((t) => t.kind === "subagents")!;
  expect(tab).toMatchObject({ title: "子智能体", sessionId: "a", subagentId: "child" });
  expect(useToolDock.getState().activeId).toBe(tab.id);
  expect(hub).toMatchObject({ tool: "files", page: "workbench" });
  hub.tool = null;
  openSubagents("a");
  expect(useToolDock.getState().tabs.map((t) => t.id)).toEqual([files.id, tab.id]);
  expect(useToolDock.getState().activeId).toBe(tab.id);
  expect(hub.tool).toBe("files");
});
it("initially selects a running child and restores the previously selected child on reopen", () => {
  const agents = [
    { id: "finished", state: "completed" },
    { id: "live", state: "running" },
  ] as const;
  openSubagents("a", agents);
  const tab = useToolDock.getState().tabs[0];
  expect(tab.subagentId).toBe("live");
  useToolDock.getState().patch(tab.id, { subagentId: "finished" });
  hub.tool = null;
  openSubagents("a", agents);
  expect(useToolDock.getState().tabs).toEqual([
    expect.objectContaining({ id: tab.id, subagentId: "finished" }),
  ]);
});
it("does not create a tab for ordinary or inactive conversations", () => {
  hub.sessions = [session("a", false), session("b")];
  openSubagents("a");
  openSubagents("b");
  openSubagents("missing");
  expect(useToolDock.getState().tabs).toEqual([]);
  expect(hub.update).not.toHaveBeenCalled();
});
it("keeps different conversations' subagent tabs isolated and restores the original tab", () => {
  openSubagents("a");
  const first = useToolDock.getState().activeId;
  hub.activeSession = "b";
  useToolDock.getState().activateContext("b");
  openSubagents("b");
  expect(useToolDock.getState().activeId).not.toBe(first);
  hub.activeSession = "a";
  useToolDock.getState().activateContext("a");
  openSubagents("a");
  expect(useToolDock.getState().activeId).toBe(first);
  expect(useToolDock.getState().tabs.filter((t) => t.kind === "subagents")).toHaveLength(2);
});
it("keeps the subagent viewer out of floating tool previews when the tool panel is collapsed", () => {
  openSubagents("a");
  const dock = useToolDock.getState();
  expect(mirrorTabs(dock.tabs, "a", dock.activeId, [])).toEqual([]);
});
