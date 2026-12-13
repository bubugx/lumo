import { beforeEach, expect, test, vi } from "vitest";
const hub = vi.hoisted(() => ({ state: {} as any }));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => hub.state } }));
import { initialFileView, openArtifact, useFileRequest } from "../src/lib/file-preview";
import { usePluginArtifact } from "../src/lib/plugin-artifact";
import { designQualityInstructions } from "../src/lib/design-quality";
test("text files start in code while binary documents preview and explicit diffs retain their mode", () => {
  for (const path of ["index.html", "README.md", "app.ts", "package.json"])
    expect(initialFileView(path)).toBe("code");
  for (const path of ["image.png", "report.pdf", "slides.pptx"])
    expect(initialFileView(path)).toBe("preview");
  expect(initialFileView("index.html", true)).toBe("diff");
});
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
test("design guidance uses scoped role instructions and lists only available design skills", () => {
  expect(designQualityInstructions({ id: "qa-lead", name: "质量负责人" }, [])).toBe("");
  expect(
    designQualityInstructions({ id: "design-engineer", name: "界面实现工程师" }, []),
  ).toContain("交付实现和运行证据");
  const prompt = designQualityInstructions({ id: "visual-reviewer", name: "界面质量工程师" }, [
    { kind: "skill", name: "web-design-engineer", path: "/enabled/SKILL.md" },
    { kind: "skill", name: "Unslop", path: "/enabled/unslop/SKILL.md" },
    { kind: "skill", name: "unslop-experiment", path: "/enabled/unslop-experiment/SKILL.md" },
    { kind: "rule", name: "design-system", path: "/rule.md" },
  ]);
  expect(prompt).toContain("/enabled/SKILL.md");
  expect(prompt).toContain("/enabled/unslop/SKILL.md");
  expect(prompt).not.toContain("/enabled/unslop-experiment/SKILL.md");
  expect(prompt).not.toContain("/rule.md");
  expect(prompt).toContain("design_preview");
  expect(prompt).toContain("对比前后截图");
});
