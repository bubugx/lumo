import { beforeEach, expect, test, vi } from "vitest";
const hub = vi.hoisted(() => ({ state: {} as any }));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => hub.state } }));
import { openArtifact, useFileRequest } from "../src/lib/file-preview";
import { usePluginArtifact } from "../src/lib/plugin-artifact";
import { designQualityInstructions } from "../src/lib/design-quality";
beforeEach(() => {
  hub.state = {
    activeSession: "s",
    plugins: [
      {
        id: "lumo.figma",
        enabled: true,
        manifest: {
          panel: "panel.html",
          contributes: { tool: { id: "design" } },
        },
      },
    ],
    update: vi.fn(),
    notify: vi.fn(),
  };
  usePluginArtifact.setState({
    pluginId: "",
    sessionId: "",
    path: "",
    revision: 0,
  });
});
test("design deliveries route to enabled plugin with one explicit session file grant", () => {
  openArtifact("artifacts/设计.design");
  expect(usePluginArtifact.getState()).toMatchObject({
    pluginId: "lumo.figma",
    sessionId: "s",
    path: "artifacts/设计.design",
    revision: 1,
  });
  expect(hub.state.update).toHaveBeenCalledWith({
    tool: "files",
    page: "workbench",
    pluginId: "lumo.figma",
    pluginSurface: "tool",
  });
  openArtifact("other.fig", false, "other");
  expect(usePluginArtifact.getState().revision).toBe(1);
});
test("missing or disabled plugin explains installation rather than opening binary as text", () => {
  hub.state.plugins[0].enabled = false;
  openArtifact("a.fig");
  expect(hub.state.notify).toHaveBeenCalled();
  expect(hub.state.update).not.toHaveBeenCalled();
  hub.state.plugins = [];
  openArtifact("a.sketch");
  expect(usePluginArtifact.getState().revision).toBe(0);
});
test("ordinary documents and explicit diffs retain file viewer behavior", () => {
  openArtifact("brief.pdf");
  expect(useFileRequest.getState()).toMatchObject({
    path: "brief.pdf",
    diff: false,
  });
  openArtifact("a.design", true);
  expect(useFileRequest.getState()).toMatchObject({
    path: "a.design",
    diff: true,
  });
  expect(usePluginArtifact.getState().revision).toBe(0);
});
test("designer guidance uses actual available skill paths and leaves other identities unchanged", () => {
  expect(designQualityInstructions("engineer", [])).toBe("");
  expect(designQualityInstructions("design-engineer", [])).toContain(
    "未发现已启用的外部",
  );
  const prompt = designQualityInstructions("visual-reviewer", [
    { kind: "skill", name: "web-design-engineer", path: "/enabled/SKILL.md" },
    { kind: "rule", name: "design-system", path: "/rule.md" },
  ]);
  expect(prompt).toContain("/enabled/SKILL.md");
  expect(prompt).not.toContain("/rule.md");
  expect(prompt).toContain("design_preview");
});
