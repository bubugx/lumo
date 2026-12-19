import { create } from "zustand";
import type { Workspace } from "./types";

type Request = { id?: string; kind?: "file" | "directory"; resolve: (project?: Workspace) => void };
export const useProjectEditor = create<{ request?: Request }>(() => ({}));

export function openProjectEditor(id?: string, kind?: Request["kind"]) {
  const current = useProjectEditor.getState().request;
  if (current) return Promise.resolve(undefined);
  return new Promise<Workspace | undefined>((resolve) => {
    useProjectEditor.setState({ request: { id, kind, resolve } });
  });
}

export function closeProjectEditor(project?: Workspace) {
  const request = useProjectEditor.getState().request;
  useProjectEditor.setState({ request: undefined });
  request?.resolve(project);
}
