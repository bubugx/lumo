import { expect, it } from "vitest";
import { clientSearchEntries, searchClientEntries } from "../src/lib/global-search";
import type { Plugin, Resource, ScheduledTask } from "../src/lib/types";

const plugin = (id: string, enabled = true, tool = false): Plugin =>
  ({
    id,
    enabled,
    manifest: {
      name: id,
      description: "图形设计",
      panel: "panel.html",
      contributes: tool ? { tool: { label: "设计画布" } } : { sidebar: { label: "流程" } },
    },
  }) as Plugin;
const entries = clientSearchEntries({
  plugins: [plugin("workflow"), plugin("figma", true, true), plugin("disabled", false)],
  resources: [
    {
      id: "skill-1",
      kind: "skill",
      name: "界面设计",
      path: "/test/project/skills/design.md",
      content: "PRIVATE_RESOURCE_BODY",
      enabled: true,
    } as Resource,
  ],
  schedules: [
    { id: "task-1", name: "每日报告", prompt: "汇总本地运行情况", enabled: false } as ScheduledTask,
  ],
  workspaces: [{ id: "project", name: "测试项目", path: "/test/project" }],
});

it("indexes settings, installed plugins, resource configuration and scheduled tasks with exact destinations", () => {
  expect(searchClientEntries(entries, "skill配置")[0].target).toEqual({
    kind: "settings",
    target: { tab: "skill" },
  });
  expect(searchClientEntries(entries, "插件配置")[0].target).toEqual({
    kind: "settings",
    target: { tab: "plugins" },
  });
  expect(searchClientEntries(entries, "FIGMA")[0].target).toEqual({ kind: "plugin", id: "figma" });
  expect(searchClientEntries(entries, "设计画布")[0].target).toEqual({
    kind: "plugin",
    id: "figma",
  });
  expect(searchClientEntries(entries, "界面设计")[0]).toMatchObject({
    description: "Skill · 测试项目",
    target: { kind: "settings", target: { tab: "skill", itemId: "skill-1" } },
  });
  expect(searchClientEntries(entries, "汇总本地")[0]).toMatchObject({
    category: "schedule",
    target: { kind: "schedule", id: "task-1" },
  });
  expect(searchClientEntries(entries, "disabled")[0].description).toContain("已停用");
  expect(searchClientEntries(entries, "PRIVATE_RESOURCE_BODY")).toEqual([]);
});

it("labels secondary mounts and managed homes with the owning project", () => {
  const results = clientSearchEntries({
    plugins: [],
    libraryRoot: "C:\\data",
    workspaces: [
      {
        id: "p",
        name: "Project",
        path: "/web",
        homePath: "C:\\data\\projects\\p",
        roots: [
          { id: "web", name: "Web", path: "/web" },
          { id: "api", name: "API", path: "/api" },
          { id: "share", name: "Share", path: "\\\\server\\share\\team" },
        ],
      },
    ],
    resources: [
      "/api/AGENTS.md",
      "\\\\?\\UNC\\server\\share\\team\\AGENTS.md",
      "C:\\data\\projects\\p\\rules\\doc.md",
      "C:\\data\\rules\\common.md",
      "/old/project/rules/legacy.md",
    ].map((path, i) => ({
      id: String(i),
      kind: "rule",
      path,
      name: "doc",
      enabled: true,
      content: "",
    })),
  });
  expect(results.filter((e) => e.category === "resource").map((e) => e.description)).toEqual([
    "规则 · Project",
    "规则 · Project",
    "规则 · Project",
    "规则 · 全局",
    "规则 · 未关联项目",
  ]);
});

it("matches multiple terms and ranks exact titles ahead of descriptions without mutating entries", () => {
  const before = entries.map((entry) => entry.id);
  expect(searchClientEntries(entries, "插件")[0].id).toBe("settings:plugins");
  expect(searchClientEntries(entries, "插件 权限").map((entry) => entry.id)).toContain(
    "settings:plugins",
  );
  expect(searchClientEntries(entries, "不存在")).toEqual([]);
  expect(searchClientEntries(entries, "  ")).toBe(entries);
  expect(entries.map((entry) => entry.id)).toEqual(before);
});
