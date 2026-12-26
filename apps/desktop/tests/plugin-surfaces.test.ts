import { expect, test, vi } from "vitest";
import type { Plugin } from "../src/lib/types";
import { setLanguagePreference } from "../src/lib/i18n";
import { pluginContributions, resolvePluginSurface } from "../src/lib/plugin-surfaces";
import { toolTabTitle } from "../src/lib/tool-dock";

const plugin = (id: string): Plugin => ({
  id,
  path: `/plugins/${id}`,
  enabled: true,
  script: "",
  panelHtml: "",
  manifest: {
    id,
    name: "Plugin",
    description: "Plugin surface fixture",
    apiVersion: 1,
    version: "1.0.0",
    permissions: [],
    panel: "panel.html",
    contributes: {
      sidebar: { id: "side", label: "Side" },
      tool: { id: "tool", label: "Tool" },
    },
  },
});

test("third-party surfaces are driven by manifests and preserve both declared entries", () => {
  const p = plugin("third.party");
  expect(pluginContributions(p)).toBe(p.manifest.contributes);
  expect(resolvePluginSurface(p, "sidebar")).toBe("sidebar");
  expect(resolvePluginSurface(p, "tool")).toBe("tool");
});

test("legacy plugin routes migrate without rewriting reviewed manifests", () => {
  const knowledge = plugin("lumo.knowledge-studio");
  expect(resolvePluginSurface(knowledge, "tool")).toBe("sidebar");
  expect(knowledge.manifest.contributes?.tool).toBeDefined();
  expect(resolvePluginSurface(plugin("lumo.figma"), "sidebar")).toBe("tool");
});

test("disabled and background plugins expose no interactive surface", () => {
  const p = plugin("third.party");
  expect(resolvePluginSurface({ ...p, enabled: false }, "tool")).toBeNull();
  expect(
    resolvePluginSurface({ ...p, manifest: { ...p.manifest, panel: undefined } }, "tool"),
  ).toBeNull();
});

test("single-surface historical manifests retain a reachable navigation entry", () => {
  const knowledge = plugin("lumo.knowledge-studio");
  delete knowledge.manifest.contributes!.sidebar;
  expect(resolvePluginSurface(knowledge, "tool")).toBe("sidebar");
  expect(pluginContributions(knowledge)?.sidebar?.label).toBe("Tool");
  expect(knowledge.manifest.contributes?.sidebar).toBeUndefined();

  const figma = plugin("lumo.figma");
  delete figma.manifest.contributes!.tool;
  expect(resolvePluginSurface(figma, "sidebar")).toBe("tool");
  expect(pluginContributions(figma)?.tool?.label).toBe("Side");
  expect(figma.manifest.contributes?.tool).toBeUndefined();
});

test("open official tool tabs follow language changes without rewriting their title", async () => {
  const official = {
    id: "git",
    kind: "plugin",
    pluginId: "lumo.git-workspace",
    title: "代码托管",
  } as const;
  const other = { ...official, pluginId: "third.party" };
  vi.stubGlobal("localStorage", { setItem: vi.fn() });
  try {
    await setLanguagePreference("en");
    expect(toolTabTitle(official)).toBe("Git Workspace");
    expect(toolTabTitle(other)).toBe("代码托管");
    await setLanguagePreference("zh-CN");
    expect(toolTabTitle(official)).toBe("代码托管");
    expect(official.title).toBe("代码托管");
  } finally {
    await setLanguagePreference("system");
    vi.unstubAllGlobals();
  }
});
