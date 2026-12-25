import type { ProjectRoot } from "@lumo/protocol/projects";
import { call, desktop, uid } from "./bridge";
import { useHub } from "./store";
import type { Workspace } from "./types";

export async function saveProject(input: {
  id?: string;
  name: string;
  roots: ProjectRoot[];
  expectedRevision?: number;
}): Promise<Workspace> {
  const directory = input.roots[0]?.path;
  const name =
    input.name.trim() || directory?.split(/[\\/]/).filter(Boolean).pop() || directory || "";
  if (!name) throw Error("请填写项目名称或添加关联目录");
  if (name.length > 120) throw Error("项目名称需为 1–120 个字符");
  if (input.roots.length > 10) throw Error("一个项目最多关联 10 个目录");
  const id = input.id || uid();
  const before = useHub.getState().workspaces.find((project) => project.id === id);
  if (input.id && (!before || (before.revision || 0) !== input.expectedRevision))
    throw Error("项目已更新，请重新打开后编辑");
  const normalized = desktop
    ? await call<Workspace>("prepare_project", { id, name, roots: input.roots })
    : {
        id,
        name,
        roots: input.roots,
        path: input.roots[0]?.path || "",
        filePath: input.roots[0]?.filePath,
      };
  const saved: Workspace = {
    ...before,
    ...normalized,
    ...(!before?.roots && before?.path ? { legacyPath: before.path } : {}),
    revision: (before?.revision || 0) + 1,
  };
  return persistProject(saved, before);
}

export async function renameProject(id: string, name: string, expectedRevision: number) {
  const title = name.trim();
  if (!title || title.length > 120) throw Error("项目名称需为 1–120 个字符");
  const before = useHub.getState().workspaces.find((project) => project.id === id);
  if (!before || before.hidden || (before.revision || 0) !== expectedRevision)
    throw Error("项目已更新，请重新打开后编辑");
  if (title === before.name) return before;
  return persistProject({ ...before, name: title, revision: expectedRevision + 1 }, before);
}

async function persistProject(saved: Workspace, before: Workspace | undefined) {
  const { id } = saved;
  const state = useHub.getState();
  if (state.workspaces.find((project) => project.id === id) !== before)
    throw Error("项目已更新，请重新打开后编辑");
  state.update({
    workspaces: before
      ? state.workspaces.map((project) => (project.id === id ? saved : project))
      : [...state.workspaces, saved],
  });
  try {
    await useHub.getState().save();
  } catch (error) {
    const latest = useHub.getState();
    if (latest.workspaces.find((project) => project.id === id) === saved)
      latest.update({
        workspaces: before
          ? latest.workspaces.map((project) => (project.id === id ? before : project))
          : latest.workspaces.filter((project) => project.id !== id),
      });
    throw error;
  }
  return saved;
}
