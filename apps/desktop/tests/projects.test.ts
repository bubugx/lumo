import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { projectRoots, projectResourcePaths } from "@lumo/protocol/projects";
import { renameProject, saveProject } from "../src/lib/project-persistence";
import { useHub } from "../src/lib/store";
import { useProjectEditor, closeProjectEditor } from "../src/lib/project-editor";
import { projectBrowseDirectories } from "../src/lib/projects";

const before = useHub.getState();
beforeEach(() =>
  useHub.setState({ ...before, workspaces: [], sessions: [], save: vi.fn(async () => {}) }, true),
);
afterEach(() => {
  closeProjectEditor();
  useHub.setState(before, true);
});

test.each([
  ["/workspace/产品研究", "产品研究"],
  ["/workspace/research/", "research"],
  ["C:\\workspace\\research\\", "research"],
  ["/", "/"],
])("an unnamed project uses the directory name from %s", async (path, name) => {
  const saved = await saveProject({
    name: "  ",
    roots: [{ id: "directory", name: "目录显示名称", path }],
  });
  expect(saved.name).toBe(name);
});

test("an explicit name wins over the directory name and empty projects need a name", async () => {
  const saved = await saveProject({
    name: "  产品计划  ",
    roots: [{ id: "directory", name: "research", path: "/workspace/research" }],
  });
  expect(saved.name).toBe("产品计划");
  await expect(saveProject({ name: "  ", roots: [] })).rejects.toThrow(
    "请填写项目名称或添加关联目录",
  );
  expect(useHub.getState().workspaces).toEqual([saved]);
});

test("project identity and conversations survive rename, mount changes and removing every mount", async () => {
  const empty = await saveProject({ name: "产品研究", roots: [] });
  expect(projectRoots(empty)).toEqual([]);
  const session = useHub.getState().newSession("single", empty.id)!;
  const roots = [
    { id: "web", name: "Web", path: "/web" },
    { id: "api", name: "API", path: "/api" },
  ];
  const mounted = await saveProject({ id: empty.id, expectedRevision: 1, name: "商城", roots });
  expect(mounted).toMatchObject({ id: empty.id, name: "商城", path: "/web", revision: 2 });
  expect(projectRoots(mounted)).toHaveLength(2);
  expect(useHub.getState().newSession("single", mounted.id)).toMatchObject({
    projectRevision: 2,
    directory: "/web",
    projectDirectories: roots,
  });
  const removed = await saveProject({
    id: mounted.id,
    expectedRevision: 2,
    name: "商城规划",
    roots: [],
  });
  expect(removed.id).toBe(empty.id);
  expect(projectRoots(removed)).toEqual([]);
  expect(useHub.getState().sessions.find((entry) => entry.id === session.id)?.workspaceId).toBe(
    empty.id,
  );
  await expect(
    saveProject({ id: removed.id, expectedRevision: 1, name: "旧编辑", roots }),
  ).rejects.toThrow("已更新");
});

test("legacy projects keep their directory and explicit empty roots never fall back to path", () => {
  const legacy = { id: "legacy", name: "旧项目", path: "/legacy", filePath: "/legacy/app.ts" };
  expect(projectRoots(legacy)).toEqual([{ ...legacy }]);
  expect(projectRoots({ ...legacy, roots: [] })).toEqual([]);
  expect(projectResourcePaths({ ...legacy, roots: [], homePath: "/data/legacy" })).toEqual([
    "/data/legacy",
  ]);
});

test("editing a legacy project retains its content location when all mounts are removed", async () => {
  useHub.setState({ workspaces: [{ id: "legacy", name: "旧项目", path: "/legacy" }] });
  const saved = await saveProject({ id: "legacy", expectedRevision: 0, name: "新名称", roots: [] });
  expect(saved.legacyPath).toBe("/legacy");
  expect(projectResourcePaths(saved)).not.toContain("/legacy");
  const renamed = await saveProject({ id: saved.id, expectedRevision: 1, name: "研究", roots: [] });
  expect(renamed.legacyPath).toBe("/legacy");
});

test("renaming a legacy project preserves its directories and session identity", async () => {
  const legacy = { id: "legacy", name: "旧项目", path: "/legacy", filePath: "/legacy/app.ts" };
  useHub.setState({ workspaces: [legacy] });
  const session = useHub.getState().newSession("single", legacy.id)!;
  const renamed = await renameProject(legacy.id, "  新项目名称  ", 0);
  expect(renamed).toEqual({ ...legacy, name: "新项目名称", revision: 1 });
  expect(useHub.getState().workspaces).toEqual([renamed]);
  expect(useHub.getState().sessions.find((entry) => entry.id === session.id)?.workspaceId).toBe(
    legacy.id,
  );
  await expect(renameProject(legacy.id, "旧编辑", 0)).rejects.toThrow("已更新");
});

test("cancelled project creation leaves no project and does not change the active conversation", async () => {
  const session = useHub.getState().newSession()!;
  const pending = useHub.getState().addWorkspace();
  expect(useProjectEditor.getState().request).toBeDefined();
  closeProjectEditor();
  expect(await pending).toBeUndefined();
  expect(useHub.getState().workspaces).toEqual([]);
  expect(useHub.getState().activeSession).toBe(session.id);
});

test("failed project persistence rolls back only its own project and preserves concurrent work", async () => {
  let reject!: (reason: Error) => void;
  const wait = new Promise<void>((_, fail) => {
    reject = fail;
  });
  vi.mocked(useHub.getState().save).mockReturnValueOnce(wait);
  const saving = saveProject({ name: "创建失败", roots: [] });
  useHub.getState().update({
    workspaces: [
      ...useHub.getState().workspaces,
      { id: "other", name: "并发项目", path: "/other" },
    ],
  });
  reject(Error("disk full"));
  await expect(saving).rejects.toThrow("disk full");
  expect(useHub.getState().workspaces.map((project) => project.id)).toEqual(["other"]);
});

test("a saved project is returned to the task picker without moving the conversation", async () => {
  const session = useHub.getState().newSession()!;
  const pending = useHub.getState().addWorkspace();
  const project = await saveProject({ name: "任务整体", roots: [] });
  closeProjectEditor(project);
  expect(await pending).toEqual(project);
  expect(useHub.getState().activeSession).toBe(session.id);
  expect(useHub.getState().sessions.find((entry) => entry.id === session.id)?.workspaceId).toBe("");
});

test("directory browsing follows current projects while task conversations retain their execution snapshot", () => {
  const roots = [{ id: "new", name: "API", path: "/new-api" }];
  const project = {
    id: "project",
    name: "商城",
    path: "/new-api",
    roots,
    homePath: "/data/project",
  };
  const session = useHub.getState().newSession()!;
  session.projectDirectories = [{ id: "old", name: "Web", path: "/old-web" }];
  expect(projectBrowseDirectories(project, session).map((root) => root.path)).toEqual([
    "/new-api",
    "/data/project",
  ]);
  session.inboxId = "task";
  expect(projectBrowseDirectories(project, session).map((root) => root.path)).toEqual([
    "/old-web",
    "/data/project",
  ]);
});
