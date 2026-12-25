import type { Resource, Workspace } from "./types";
import { projectResourcePaths } from "./projects";

export type ResourceScope = {
  kind: "global" | "project" | "unassigned";
  root?: string;
  workspace?: Workspace;
  relativePath: string;
};

function normalized(path: string) {
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)) {
    path = path
      .replaceAll("\\", "/")
      .replace(/^\/\/\?\/UNC\//i, "//")
      .replace(/^\/\/\?\/(?=[a-z]:\/)/i, "");
  }
  return path.replace(/\/+$/, "");
}

// Prefer the exact spellings returned by the host. Registered Windows roots
// that differ only by case can refer to distinct case-sensitive directories.
function rootMatcher(roots: string[]) {
  const known = new Map<string, string | null>();
  for (const root of roots) {
    if (!root) continue;
    const prefix = normalized(root);
    const key = prefix.toLowerCase();
    known.set(key, known.has(key) && known.get(key) !== prefix ? null : prefix);
  }
  return (path: string, root: string) => {
    if (!root || /(?:^|\/)\.\.(?:\/|$)/.test(path)) return false;
    const prefix = normalized(root);
    if (path.startsWith(prefix + "/")) return true;
    if (!/^(?:[a-z]:|\/\/)/i.test(prefix) || path[prefix.length] !== "/") return false;
    const parent = path.slice(0, prefix.length);
    return known.get(parent.toLowerCase()) === prefix;
  };
}

export function resourceUnderRoots(path: string, roots: string[]) {
  const contains = rootMatcher(roots);
  const file = normalized(path);
  return roots.some((root) => contains(file, root));
}

/** Match the same project roots as the scanner. Project homes under the library
 * belong only to their owner, even when a global library is available. */
export function workspaceResourceFilter(
  workspaces: Workspace[],
  libraryRoot: string,
  workspaceId?: string,
  directory?: string,
) {
  const project = workspaces.find((w) => w.id === workspaceId);
  const roots = project ? projectResourcePaths(project) : directory ? [directory] : [];
  const contains = rootMatcher([
    ...workspaces.flatMap(projectResourcePaths),
    libraryRoot,
    ...roots,
  ]);
  const homes = workspaces
    .flatMap((w) => (w.homePath ? [{ id: w.id, root: w.homePath }] : []))
    .sort((a, b) => normalized(b.root).length - normalized(a.root).length);
  return (resource: Pick<Resource, "path">) => {
    const path = normalized(resource.path);
    const home = homes.find((home) => contains(path, home.root));
    if (home) return home.id === workspaceId;
    return contains(path, libraryRoot) || roots.some((root) => contains(path, root));
  };
}

/** Managed project homes remain private even though they live under the global data root. */
export function resourceScope(
  resource: Pick<Resource, "path">,
  libraryRoot: string,
  workspaces: Workspace[],
): ResourceScope {
  const path = normalized(resource.path);
  const matches = rootMatcher([...workspaces.flatMap(projectResourcePaths), libraryRoot]);
  const contains = (root: string) => matches(path, root);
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
