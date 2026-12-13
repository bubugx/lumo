import { beforeEach, expect, it, vi } from "vitest";
import { openSearchTarget } from "../src/lib/search-navigation";
import { useToolDock } from "../src/lib/tool-dock";
const hub = vi.hoisted(() => ({
  activeSession: "current",
  activeWorkspace: "old",
  sessions: [{ id: "next", workspaceId: "new" }],
  plugins: [
    {
      id: "tool",
      enabled: true,
      manifest: { panel: "panel", contributes: { tool: { label: "画布" } } },
    },
    {
      id: "page",
      enabled: true,
      manifest: { panel: "panel", contributes: { sidebar: { label: "知识" } } },
    },
    { id: "disabled", enabled: false, manifest: { panel: "panel", contributes: { sidebar: {} } } },
  ],
  update: vi.fn(),
  scan: vi.fn(),
  newSession: vi.fn(),
}));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => hub } }));
beforeEach(() => {
  vi.clearAllMocks();
  useToolDock.setState({ context: "current", tabs: [], activeId: "", selected: {} });
});
it("opens native tool plugins in the active dock without duplicating a tab", () => {
  openSearchTarget({ kind: "plugin", id: "tool" });
  openSearchTarget({ kind: "plugin", id: "tool" });
  expect(useToolDock.getState().tabs).toHaveLength(1);
  expect(useToolDock.getState().tabs[0]).toMatchObject({
    kind: "plugin",
    pluginId: "tool",
    sessionId: "current",
  });
  expect(hub.update).toHaveBeenLastCalledWith({
    page: "workbench",
    pluginId: "tool",
    pluginSurface: "tool",
    tool: "files",
  });
  openSearchTarget({ kind: "plugin", id: "page" });
  expect(hub.update).toHaveBeenLastCalledWith({
    page: "plugin",
    pluginId: "page",
    pluginSurface: "sidebar",
    tool: null,
  });
  openSearchTarget({ kind: "plugin", id: "disabled" });
  expect(hub.update).toHaveBeenLastCalledWith({
    page: "settings",
    settingsTarget: { tab: "plugins", itemId: "disabled" },
  });
});
it("routes results to exact configuration, task and conversation without starting an execution", () => {
  openSearchTarget({ kind: "settings", target: { tab: "skill", itemId: "skill" } });
  expect(hub.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ settingsTarget: { tab: "skill", itemId: "skill" } }),
  );
  openSearchTarget({ kind: "schedule", id: "schedule" });
  expect(hub.update).toHaveBeenLastCalledWith({ page: "schedules", scheduleTargetId: "schedule" });
  openSearchTarget({ kind: "session", id: "next" });
  expect(hub.update).toHaveBeenLastCalledWith({
    page: "workbench",
    activeSession: "next",
    activeWorkspace: "new",
  });
  expect(hub.scan).toHaveBeenCalledOnce();
  expect(hub.newSession).not.toHaveBeenCalled();
  openSearchTarget({ kind: "tool", tool: "files" });
  expect(hub.update).toHaveBeenLastCalledWith({
    page: "workbench",
    tool: "files",
    pluginId: "",
    pluginSurface: "",
  });
  expect(useToolDock.getState().tabs).toHaveLength(0);
});
