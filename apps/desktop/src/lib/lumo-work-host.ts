import { create } from "zustand";
import { call, desktop } from "./bridge";
import type { LumoWork } from "./lumo-work";

export const useLumoReceipts = create<{ byParent: Record<string, LumoWork[]> }>(() => ({
  byParent: {},
}));

// One watcher in the active conversation; message cards only subscribe to its cache.
export function watchLumoWork(parentId: string) {
  if (!desktop || !parentId) return;
  let disposed = false,
    busy = false;
  const refresh = async () => {
    if (disposed || busy) return;
    busy = true;
    try {
      const page = await call<{ items: (Omit<LumoWork, "taskId"> & { revision: number })[] }>(
        "lumo_work_list",
        { parentId },
      );
      if (!disposed) {
        const rows = page.items.map((item) => ({
          ...item,
          taskId: item.kind === "task" ? item.id : undefined,
        }));
        if (JSON.stringify(useLumoReceipts.getState().byParent[parentId]) !== JSON.stringify(rows))
          useLumoReceipts.setState((state) => ({
            byParent: { ...state.byParent, [parentId]: rows },
          }));
      }
    } catch {
      /* Session events remain available during a reconnect; keep the last receipt. */
    } finally {
      busy = false;
    }
  };
  void refresh();
  const timer = setInterval(() => void refresh(), 2000);
  return () => {
    disposed = true;
    clearInterval(timer);
  };
}
