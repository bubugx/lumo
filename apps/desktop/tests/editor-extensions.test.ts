import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  editorAction,
  canApplyExtensionState,
  editorExtensionsEnabled,
  extensionEditorFile,
  extensionPreparationMessage,
  registerExtensionHost,
  setEditorExtensionsEnabled,
} from "../src/lib/editor-extensions";

const { call } = vi.hoisted(() => ({ call: vi.fn().mockResolvedValue({}) }));
vi.mock("../src/lib/bridge", () => ({ call }));

beforeEach(() => {
  call.mockClear();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

describe("isolated editor integration", () => {
  it("recovers a malformed preference so the enabled editor can be remembered again", () => {
    localStorage.setItem("lumo.editor-extensions.enabled", "{invalid");
    expect(editorExtensionsEnabled("/project")).toBe(false);
    setEditorExtensionsEnabled("/project", true);
    expect(editorExtensionsEnabled("/project")).toBe(true);
  });
  it("ignores delayed startup snapshots after readiness or termination while allowing recovery from a hung host", () => {
    expect(canApplyExtensionState("ready", "starting")).toBe(false);
    expect(canApplyExtensionState("unresponsive", "starting")).toBe(false);
    expect(canApplyExtensionState("stopped", "ready")).toBe(false);
    expect(canApplyExtensionState("paused", "starting")).toBe(false);
    expect(canApplyExtensionState("starting", "ready")).toBe(true);
    expect(canApplyExtensionState("unresponsive", "ready")).toBe(true);
    expect(canApplyExtensionState("ready", "stopped")).toBe(true);
  });
  it("shows startup stages after a completed or cached download instead of asking to download again", () => {
    expect(
      extensionPreparationMessage(undefined, {
        phase: "ready",
        bytes: 204 * 1024 * 1024,
      }),
    ).toContain("环境已准备好");
    expect(extensionPreparationMessage("launch")).toContain("直接复用");
    expect(extensionPreparationMessage("page")).toContain("加载编辑器界面");
    expect(extensionPreparationMessage("extensions")).toContain("连接扩展宿主");
    expect(extensionPreparationMessage("prepare")).toBe("正在检查本地编辑器环境");
    expect(
      extensionPreparationMessage("prepare", {
        phase: "extract",
        bytes: 100,
        files: 1420,
      }),
    ).toContain("1,420");
  });
  it("routes file operations to the current host after a restart without stale cleanup detaching it", async () => {
    const old = registerExtensionHost("viewer", "host-1");
    const current = registerExtensionHost("viewer", "host-2");
    old();
    await editorAction("viewer", "open", { path: "src/App.vue" });
    expect(call).toHaveBeenLastCalledWith("editor_extensions_action", {
      id: "host-2",
      action: "open",
      args: { path: "src/App.vue" },
    });
    current();
    await editorAction("host-3", "save");
    expect(call).toHaveBeenLastCalledWith("editor_extensions_action", {
      id: "host-3",
      action: "save",
      args: {},
    });
  });

  it("remembers editor support across projects and keeps diff and media in the file viewer", () => {
    setEditorExtensionsEnabled("/project-a", true);
    setEditorExtensionsEnabled("/project-b", true);
    expect(editorExtensionsEnabled("/new-project")).toBe(true);
    setEditorExtensionsEnabled("/project-a", false);
    expect(editorExtensionsEnabled("/project-a")).toBe(false);
    expect(editorExtensionsEnabled("/project-b")).toBe(false);
    for (const path of ["src/App.vue", "src/main.cpp", "src/lib.rs", ".gitignore"])
      expect(extensionEditorFile(path)).toBe(true);
    expect(extensionEditorFile("src/App.vue", true)).toBe(false);
    for (const path of ["image.PNG", "document.pdf", "video.mp4", "extension.vsix"])
      expect(extensionEditorFile(path)).toBe(false);
  });
});
