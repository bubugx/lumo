import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openWorkspaceBrowser, useTaskBrowser } from "../src/lib/browser-navigation";
import { restoreToolTab } from "../src/lib/tool-resources";
import { openArtifact, useFileRequest } from "../src/lib/file-preview";
import { teamChatToolContext, useToolDock } from "../src/lib/tool-dock";
import {
  registerTaskArtifactPreview,
  useTaskArtifactPreview,
} from "../src/lib/task-artifact-preview";

const hub = vi.hoisted(() => ({
  activeSession: "current",
  page: "settings",
  update: vi.fn(),
}));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => hub } }));

beforeEach(() => {
  hub.page = "settings";
  hub.update.mockReset();
  useToolDock.setState({
    context: "current",
    selected: {},
    tabs: [],
    activeId: "",
    openTeamPanels: {},
  });
  useTaskBrowser.setState({ sessionId: undefined });
});
afterEach(() => vi.unstubAllGlobals());

it("opens agent browser tabs behind the editor without taking focus", () => {
  const selected = useToolDock.getState().open("files");
  openWorkspaceBrowser("https://example.test/first", "run", "current", "agent");
  openWorkspaceBrowser("https://example.test/second", "run", "current", "agent");
  const dock = useToolDock.getState();
  expect(dock.activeId).toBe(selected.id);
  expect(dock.tabs).toHaveLength(2);
  expect(dock.tabs[1]).toMatchObject({ browserId: "run", url: "https://example.test/second" });
  expect(hub.update).not.toHaveBeenCalled();
});

it("isolates group tools by team and computer while preserving the conversation's selected tool", () => {
  hub.page = "workbench";
  const dock = useToolDock.getState();
  const consoleTab = dock.open("plugin", { pluginId: "lumo.team-console" });
  const local = teamChatToolContext(JSON.stringify([null, "team"]));
  const remote = teamChatToolContext(JSON.stringify(["host", "team"]));

  dock.activateContext(local);
  expect(useToolDock.getState().activeId).toBe("");
  const browser = dock.open("browser", { url: "https://example.test/team" });
  restoreToolTab(browser);
  dock.setTeamPanelOpen(local, false);
  openWorkspaceBrowser("https://example.test/background", undefined, "current", "agent");
  expect(useToolDock.getState().activeId).toBe(browser.id);
  expect(hub.update).not.toHaveBeenCalled();

  dock.activateContext(remote);
  expect(useToolDock.getState().activeId).toBe("");
  restoreToolTab(browser);
  expect(useToolDock.getState().openTeamPanels).toEqual({});

  dock.activateContext("current");
  expect(useToolDock.getState().activeId).toBe(consoleTab.id);
  dock.activateContext(local);
  expect(useToolDock.getState().activeId).toBe(browser.id);
  restoreToolTab(browser);
  expect(useToolDock.getState().openTeamPanels).toEqual({ [local]: true });
  expect(hub.update).not.toHaveBeenCalled();
});

it("queues agent artifacts behind the editor and follows explicit user navigation", () => {
  openArtifact("report.docx", false, "current", "agent");
  expect(useFileRequest.getState()).toMatchObject({ path: "report.docx", sessionId: "current" });
  expect(hub.update).not.toHaveBeenCalled();
  openArtifact("report.docx");
  expect(hub.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: "workbench", tool: "files" }),
  );
  openWorkspaceBrowser("https://example.test");
  expect(useToolDock.getState().activeId).toBe(useToolDock.getState().tabs[0].id);
  expect(hub.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: "workbench", tool: "browser" }),
  );
});

it("keeps tool requests in the background while the workbench role editor is open", () => {
  hub.page = "workbench";
  vi.stubGlobal("document", {
    querySelector: (selector: string) => (selector === ".modal-shade" ? {} : null),
  });
  const selected = useToolDock.getState().open("files");
  openWorkspaceBrowser("https://example.test", "run", "current", "agent");
  openArtifact("report.docx", false, "current", "agent");
  expect(useToolDock.getState().activeId).toBe(selected.id);
  expect(useFileRequest.getState().foreground).toBe(false);
  expect(hub.update).not.toHaveBeenCalled();
});

it("opens a task description link beside task management without changing conversations", () => {
  hub.page = "inbox";
  const editor = useToolDock.getState().open("files");
  openWorkspaceBrowser("https://example.test/task", undefined, "task-session");
  const dock = useToolDock.getState();
  const browser = dock.tabs.find((tab) => tab.id === dock.activeId);
  expect(browser).toMatchObject({
    kind: "browser",
    sessionId: "task-session",
    url: "https://example.test/task",
  });
  expect(useTaskBrowser.getState().sessionId).toBe("task-session");
  expect(hub.activeSession).toBe("current");
  expect(hub.update).toHaveBeenLastCalledWith({
    page: "inbox",
    tool: "browser",
    pluginId: "",
    pluginSurface: "",
  });
  openWorkspaceBrowser("https://example.test/task", undefined, "task-session");
  expect(useToolDock.getState().tabs).toHaveLength(2);
  expect(useToolDock.getState().activeId).toBe(browser?.id);
  useToolDock.getState().activateContext("current");
  expect(useToolDock.getState().activeId).toBe(editor.id);
});

it("opens links for tasks with no execution session in place", () => {
  hub.page = "inbox";
  openWorkspaceBrowser("https://example.test/proposal");
  expect(useTaskBrowser.getState().sessionId).toBe("current");
  expect(useToolDock.getState().tabs[0]).toMatchObject({ sessionId: "current" });
  expect(hub.update).toHaveBeenLastCalledWith(expect.objectContaining({ page: "inbox" }));
});

it("restores a collapsed task browser in place and keeps agent requests in the background", () => {
  hub.page = "inbox";
  openWorkspaceBrowser("https://example.test/task", undefined, "task-session");
  const browser = useToolDock.getState().tabs[0];
  restoreToolTab(browser);
  expect(hub.update).toHaveBeenLastCalledWith(expect.objectContaining({ page: "inbox" }));
  hub.update.mockClear();
  openWorkspaceBrowser("https://example.test/live", "agent-tab", "current", "agent");
  expect(useTaskBrowser.getState().sessionId).toBe("task-session");
  expect(useToolDock.getState().activeId).toBe(browser.id);
  expect(hub.update).not.toHaveBeenCalled();
});

it("opens only the inspected task's file in place and releases its route on close", () => {
  hub.page = "inbox";
  const release = registerTaskArtifactPreview("task-session");
  try {
    openArtifact("deliveries/report.md", true, "task-session", "user", "task-run");
    expect(useTaskArtifactPreview.getState().request).toEqual({
      sessionId: "task-session",
      path: "deliveries/report.md",
      diff: true,
      runId: "task-run",
    });
    expect(hub.activeSession).toBe("current");
    expect(hub.update).not.toHaveBeenCalled();
    openArtifact("other.txt", false, "unrelated", "user");
    expect(useTaskArtifactPreview.getState().request?.path).toBe("deliveries/report.md");
  } finally {
    release();
  }
  expect(useTaskArtifactPreview.getState().request).toBeUndefined();
});

it("does not open an automatic agent file over the user's task review", () => {
  hub.page = "inbox";
  const release = registerTaskArtifactPreview("task-session");
  try {
    openArtifact("live.md", false, "task-session", "agent");
    expect(useTaskArtifactPreview.getState().request).toBeUndefined();
    expect(hub.update).not.toHaveBeenCalled();
    expect(useFileRequest.getState()).toMatchObject({ path: "live.md", foreground: false });
  } finally {
    release();
  }
});
