import type { Resource, Workspace } from "./types";

export type ResourceScope = {
  kind: "global" | "project" | "unassigned";
  root?: string;
  workspace?: Workspace;
  relativePath: string;
};

function normalized(path: string) {
  return path
    .replaceAll("\\", "/")
    .replace(/^\/\/\?\//, "")
    .replace(/\/+$/, "");
}

/** Global storage wins even when it is inside a registered project directory. */
export function resourceScope(
  resource: Pick<Resource, "path">,
  libraryRoot: string,
  workspaces: Workspace[],
): ResourceScope {
  const path = normalized(resource.path);
  const contains = (root: string) => !!root && path.startsWith(normalized(root) + "/");
  if (contains(libraryRoot))
    return {
      kind: "global",
      root: libraryRoot,
      relativePath: path.slice(normalized(libraryRoot).length + 1),
    };
  const workspace = workspaces
    .filter((workspace) => contains(workspace.path))
    .sort((a, b) => normalized(b.path).length - normalized(a.path).length)[0];
  return workspace
    ? {
        kind: "project",
        root: workspace.path,
        workspace,
        relativePath: path.slice(normalized(workspace.path).length + 1),
      }
    : { kind: "unassigned", relativePath: resource.path };
}
