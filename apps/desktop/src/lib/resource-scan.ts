import { resourceInScope } from "./mention-suggestions";
import type { Resource } from "./types";

/** Share only in-flight reads. Explicit refreshes always see filesystem changes. */
export function createResourceScanner(read: (cwd: string) => Promise<Resource[]>) {
  const pending = new Map<string, Promise<Resource[]>>();
  return (cwd: string) => {
    let job = pending.get(cwd);
    if (!job) {
      job = read(cwd).finally(() => pending.delete(cwd));
      pending.set(cwd, job);
    }
    return job;
  };
}

export function mergeScannedResources(
  current: Resource[],
  roots: string[],
  found: Resource[],
  preservedRoots: string[] = [],
): Resource[] {
  const existing = new Map(current.map((resource) => [resource.id, resource]));
  const result = [
    ...current.filter(
      (resource) =>
        !resourceInScope(resource, ...roots) || resourceInScope(resource, ...preservedRoots),
    ),
    ...found.map((resource) => {
      const previous = existing.get(resource.id);
      const next = {
        ...resource,
        kind: (resource.kind as string) === "map" ? ("rule" as const) : resource.kind,
        enabled: previous?.enabled ?? true,
      };
      // Resources contain flat metadata plus content strings. Compare without
      // serializing potentially large documents just to detect an unchanged scan.
      return previous &&
        Object.keys(previous).length === Object.keys(next).length &&
        Object.keys(next).every(
          (key) => previous[key as keyof Resource] === next[key as keyof Resource],
        )
        ? previous
        : next;
    }),
  ];
  return current.length === result.length &&
    result.every((resource, index) => resource === current[index])
    ? current
    : result;
}
