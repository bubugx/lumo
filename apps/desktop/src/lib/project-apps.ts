import { create } from "zustand";
import { call, desktop, errorText } from "./bridge";
import { useHub } from "./store";
export interface ProjectApp {
  id: string;
  name: string;
  kind: "terminal" | "editor";
}
let pending: Promise<void> | undefined;
export const useProjectApps = create<{
  apps: ProjectApp[];
  loading: boolean;
  error: string;
  refresh: () => Promise<void>;
}>((set) => ({
  apps: [],
  loading: false,
  error: "",
  refresh() {
    if (pending) return pending;
    if (!desktop) {
      set({ apps: [], loading: false, error: "" });
      return Promise.resolve();
    }
    set({ loading: true, error: "" });
    pending = call<ProjectApp[]>("detect_project_apps")
      .then((apps) => {
        set({ apps });
      })
      .catch((e) => set({ apps: [], error: errorText(e) }))
      .finally(() => {
        set({ loading: false });
        pending = undefined;
      });
    return pending;
  },
}));
export async function openProject(path: string, target: string) {
  try {
    await call("open_project", { path, target });
  } catch (e) {
    useHub.getState().notify(errorText(e));
  }
}
