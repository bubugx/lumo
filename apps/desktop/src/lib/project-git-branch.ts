import { call } from "./bridge";

export type BranchInfo = { branch: string | null; branches: string[] };
export type BranchScope = { projectId: string; projectPath: string; sessionId?: string };
type Entry = {
  info?: BranchInfo | null;
  branchAt: number;
  branchesAt: number;
  revision: number;
  head?: Promise<BranchInfo | null>;
  list?: Promise<BranchInfo | null>;
};
const cache = new Map<string, Entry>();
const key = (scope: BranchScope) => JSON.stringify([scope.projectId, scope.projectPath]);
function entry(scope: BranchScope): Entry {
  const id = key(scope);
  let value = cache.get(id);
  if (!value) {
    value = { branchAt: 0, branchesAt: 0, revision: 0 };
    cache.set(id, value);
  } else {
    cache.delete(id);
    cache.set(id, value);
  }
  if (cache.size > 128)
    for (const [id, candidate] of cache) {
      if (candidate === value || candidate.head || candidate.list) continue;
      cache.delete(id);
      if (cache.size <= 128) break;
    }
  return value;
}

export const cachedProjectBranch = (scope: BranchScope) => entry(scope).info;
export const cachedProjectBranches = (scope: BranchScope) => {
  const value = entry(scope);
  return value.branchesAt ? (value.info?.branches ?? []) : undefined;
};

export function invalidateProjectBranch(scope: BranchScope) {
  const value = entry(scope);
  value.revision++;
  value.branchAt = value.branchesAt = 0;
  value.head = value.list = undefined;
}

export function rememberProjectBranch(scope: BranchScope, info: BranchInfo | null) {
  const value = entry(scope);
  value.revision++;
  value.info = info ? { ...info, branches: value.info?.branches ?? info.branches } : null;
  value.branchAt = Date.now();
  value.branchesAt = 0;
  value.head = value.list = undefined;
}

/** Reuse project reads across conversation mounts while keeping writes and paths isolated. */
export function readProjectBranch(scope: BranchScope, list = false, force = false) {
  const value = entry(scope);
  const at = list ? value.branchesAt : value.branchAt;
  const ttl = value.info === null ? 5_000 : list ? 60_000 : 15_000;
  if (!force && at && Date.now() - at < ttl) return Promise.resolve(value.info ?? null);
  const pending = list ? value.list : value.list || value.head;
  if (pending) return pending;
  const revision = value.revision;
  const request = call<BranchInfo | null>("project_git_branch", {
    projectId: scope.projectId,
    sessionId: scope.sessionId,
    list,
  })
    .then((info) => {
      if (value.revision !== revision) return value.info ?? null;
      value.info = info
        ? { ...info, branches: list ? info.branches : (value.info?.branches ?? info.branches) }
        : null;
      value.branchAt = Date.now();
      if (list || info === null) value.branchesAt = value.branchAt;
      return value.info;
    })
    .finally(() => {
      if (value.head === request) value.head = undefined;
      if (value.list === request) value.list = undefined;
    });
  if (list) value.list = request;
  else value.head = request;
  return request;
}
