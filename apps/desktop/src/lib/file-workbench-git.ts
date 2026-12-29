import { call, errorText } from "./bridge";
import { useEffect, useState } from "react";

export type GitSection = "index" | "tree" | "untracked";
export type GitDiff = {
  repositoryId: string;
  previous?: string;
} & ({ section: GitSection; conflict?: boolean } | { target: string });

export type GitFile = {
  path: string;
  previous: string | null;
  index: string;
  tree: string;
  conflict: boolean;
};
export type GitRepository = {
  id: string;
  root: string;
  name: string;
  branch: string | null;
  head: string | null;
  version: string;
  files: GitFile[];
};
export type GitCheckout = {
  id: string;
  root: string;
  name: string;
  branch: string;
  worktree: string | null;
  hasOtherWorktrees: boolean;
};
export type GitWorktree = {
  path: string;
  name: string;
  branch: string | null;
  head: string | null;
  current: boolean;
};

export function workbenchGit<T>(
  cwd: string,
  action:
    "status" | "context" | "branches" | "worktrees" | "write" | "diff" | "graph" | "commitDiff",
  args: Record<string, unknown> = {},
  sessionId?: string,
) {
  return call<T>("file_workbench_git", { cwd, sessionId, action, args });
}

export function useGitRead<T>(
  cwd: string,
  action: "graph" | "commitDiff" | "diff" | undefined,
  args: Record<string, unknown> = {},
  revision?: number,
) {
  const key = JSON.stringify(args);
  const identity = JSON.stringify([cwd, action, key]);
  const [result, setResult] = useState<{ identity: string; value?: T; error?: string }>();
  useEffect(() => {
    if (!action || !cwd) return;
    let active = true;
    void workbenchGit<T>(cwd, action, JSON.parse(key)).then(
      (value) => active && setResult({ identity, value }),
      (error) =>
        active &&
        setResult((previous) => ({
          ...((previous?.identity === identity && previous) || { identity }),
          error: errorText(error),
        })),
    );
    return () => {
      active = false;
    };
  }, [action, cwd, identity, key, revision]);
  return result?.identity === identity ? result : undefined;
}
