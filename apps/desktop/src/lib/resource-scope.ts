import type { Resource, Workspace } from "./types";
import { projectResourcePaths } from "./projects";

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

/** Managed project homes remain private even though they live under the global data root. */
export function resourceScope(
  resource: Pick<Resource, "path">,
  libraryRoot: string,
  workspaces: Workspace[],
): ResourceScope {
  const path = normalized(resource.path);
  const contains = (root: string) => !!root && path.startsWith(normalized(root) + "/");
  const candidates = workspaces
    .flatMap((workspace) =>
      projectResourcePaths(workspace)
        .filter(contains)
        .map((root) => ({ workspace, root })),
    )
    .sort((a, b) => normalized(b.root).length - normalized(a.root).length);
  const home = candidates.find(({ workspace, root }) => root === workspace.homePath);
  if (!home && contains(libraryRoot))
    return {
      kind: "global",
      root: libraryRoot,
      relativePath: path.slice(normalized(libraryRoot).length + 1),
    };
  const match = home || candidates[0];
  return match
    ? {
        kind: "project",
        root: match.root,
        workspace: match.workspace,
        relativePath: path.slice(normalized(match.root).length + 1),
      }
    : { kind: "unassigned", relativePath: resource.path };
}
