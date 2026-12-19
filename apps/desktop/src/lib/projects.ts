import { projectRoots } from "@lumo/protocol/projects";
import type { Session, Workspace } from "./types";
export { projectRoots, projectDirectoryLabel, projectResourcePaths } from "@lumo/protocol/projects";

export function sessionProjectDirectories(project: Workspace) {
  return projectRoots(project).map((root) => ({
    id: root.id,
    name: root.name,
    path: root.path,
  }));
}

export function projectBrowseDirectories(project: Workspace, session?: Session) {
  const directories =
    (session?.inboxId || session?.deviceTask) && session.projectDirectories
      ? session.projectDirectories
      : sessionProjectDirectories(project);
  return [
    ...directories,
    ...(project.homePath
      ? [{ id: project.id + "-data", name: "项目文件", path: project.homePath }]
      : []),
  ].filter((entry, index, all) => all.findIndex((other) => other.path === entry.path) === index);
}
