import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../src/lib/types";

const hub = vi.hoisted(() => ({
  activeSession: "a",
  activeWorkspace: "project-a",
  page: "workbench",
  tool: null as string | null,
  sessions: [] as Session[],
  update: vi.fn(),
}));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => hub } }));

import { openConversationTask, restoreToolTab } from "../src/lib/tool-resources";
import { useToolDock } from "../src/lib/tool-dock";

beforeEach(() => {
  Object.assign(hub, {
    activeSession: "a",
    activeWorkspace: "project-a",
    page: "workbench",
    tool: null,
    sessions: [
      { id: "a", workspaceId: "project-a" },
      { id: "b", workspaceId: "project-b" },
      { id: "archived", archivedAt: 1 },
    ],
  });
  hub.update.mockReset().mockImplementation((patch) => Object.assign(hub, patch));
  useToolDock.setState({ context: "a", selected: {}, tabs: [], activeId: "" });
});

describe("conversation task details", () => {
  it("opens beside the conversation and reuses the task tab while preserving other tools", () => {
    const files = useToolDock.getState().open("files");
    openConversationTask("a", { id: "task-a", title: "关联任务" });
    const task = useToolDock.getState().tabs[1];
    expect(task).toMatchObject({
      kind: "task",
      taskId: "task-a",
      sessionId: "a",
      title: "关联任务",
    });
    expect(hub).toMatchObject({ page: "workbench", activeSession: "a", tool: "files" });
    expect(useToolDock.getState().activeId).toBe(task.id);
    hub.tool = null;
    openConversationTask("a", { id: "task-a", title: "更新后的任务名称" });
    expect(useToolDock.getState().tabs.map((tab) => tab.id)).toEqual([files.id, task.id]);
    expect(useToolDock.getState().tabs[1].title).toBe("更新后的任务名称");
    expect(hub.tool).toBe("files");
  });

  it("keeps each session's task and selection when switching conversations", () => {
    openConversationTask("a", { id: "task-a", title: "任务 A" });
    const first = useToolDock.getState().activeId;
    openConversationTask("b", { id: "task-b", title: "任务 B" });
    expect(hub).toMatchObject({
      page: "workbench",
      activeSession: "b",
      activeWorkspace: "project-b",
    });
    expect(useToolDock.getState().activeId).not.toBe(first);
    openConversationTask("a", { id: "task-a", title: "任务 A" });
    expect(useToolDock.getState().activeId).toBe(first);
    expect(useToolDock.getState().tabs).toHaveLength(2);
  });

  it("restores the task tool without treating it as a file or navigating to task management", () => {
    openConversationTask("a", { id: "task-a", title: "任务 A" });
    const task = useToolDock.getState().tabs[0];
    hub.page = "inbox";
    hub.tool = null;
    restoreToolTab(task);
    expect(hub).toMatchObject({ page: "workbench", tool: "files", activeSession: "a" });
    expect(useToolDock.getState().activeId).toBe(task.id);
    expect(useToolDock.getState().tabs).toEqual([task]);
  });

  it("does not open details for a removed or archived conversation", () => {
    openConversationTask("missing", { id: "task-a", title: "任务 A" });
    openConversationTask("archived", { id: "task-a", title: "任务 A" });
    expect(useToolDock.getState().tabs).toEqual([]);
    expect(hub.update).not.toHaveBeenCalled();
  });
});
