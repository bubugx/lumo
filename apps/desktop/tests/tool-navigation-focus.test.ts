import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openWorkspaceBrowser } from "../src/lib/browser-navigation";
import { openArtifact, useFileRequest } from "../src/lib/file-preview";
import { useToolDock } from "../src/lib/tool-dock";

const hub = vi.hoisted(() => ({
  activeSession: "current",
  page: "settings",
  update: vi.fn(),
}));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => hub } }));

beforeEach(() => {
  hub.page = "settings";
  hub.update.mockReset();
  useToolDock.setState({ context: "current", tabs: [], activeId: "" });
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
