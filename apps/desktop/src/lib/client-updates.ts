import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, errorText } from "./bridge";

export type UpdateStatus = {
  phase:
    | "idle"
    | "checking"
    | "latest"
    | "available"
    | "downloading"
    | "verifying"
    | "ready"
    | "installing"
    | "error";
  currentVersion: string;
  version?: string;
  notes?: string;
  downloaded: number;
  total?: number;
  error?: string;
  checkedAt?: number;
  installBlocked?: { message: string };
};
export const updateBusy = (phase: UpdateStatus["phase"]) =>
  ["checking", "downloading", "verifying", "installing"].includes(phase);
type Updates = {
  status: UpdateStatus;
  opened: boolean;
  close: () => void;
  open: () => void;
  check: (manual?: boolean) => Promise<void>;
  download: () => Promise<void>;
  install: () => Promise<{ activeSessionIds: string[] } | undefined>;
  discard: () => Promise<void>;
};
export const useClientUpdates = create<Updates>((set, get) => ({
  status: { phase: "idle", currentVersion: "0.1.0", downloaded: 0 },
  opened: false,
  open: () => set({ opened: true }),
  close: () => {
    if (get().status.phase !== "installing") set({ opened: false });
  },
  async check(manual = false) {
    if (manual) set({ opened: true });
    if (!desktop) {
      set({
        status: {
          ...get().status,
          phase: "error",
          error: "请在 Lumo 桌面应用中检查更新。",
        },
      });
      return;
    }
    if (updateBusy(get().status.phase)) return;
    set({ status: { ...get().status, phase: "checking", error: undefined } });
    try {
      const status = await call<UpdateStatus>("client_update_check");
      set({
        status,
        opened: manual || ["available", "ready"].includes(status.phase),
      });
    } catch (error) {
      set({
        status: { ...get().status, phase: "error", error: errorText(error) },
      });
    }
  },
  async download() {
    if (updateBusy(get().status.phase)) return;
    set({
      opened: true,
      status: {
        ...get().status,
        phase: "downloading",
        downloaded: 0,
        total: undefined,
        error: undefined,
      },
    });
    try {
      set({ status: await call<UpdateStatus>("client_update_download") });
    } catch (error) {
      set({
        status: { ...get().status, phase: "error", error: errorText(error) },
      });
    }
  },
  async install() {
    const { status } = get();
    if (status.phase !== "ready" || status.installBlocked) return;
    set({ status: { ...status, phase: "installing", error: undefined } });
    try {
      const deferred = await call<{ activeSessionIds: string[] }>("client_update_install");
      if (deferred) set({ status: { ...status, error: undefined } });
      return deferred;
    } catch (error) {
      set({
        status: { ...get().status, phase: "ready", error: errorText(error) },
      });
    }
  },
  async discard() {
    if (updateBusy(get().status.phase)) return;
    try {
      set({ status: await call<UpdateStatus>("client_update_discard") });
    } catch (error) {
      set({ status: { ...get().status, error: errorText(error) } });
    }
  },
}));
let initialized = false;
export async function initClientUpdates() {
  if (!desktop || initialized) return;
  initialized = true;
  try {
    await listen<UpdateStatus>(
      "client-update",
      ({ payload }) => useClientUpdates.setState({ status: payload }),
      { target: "main" },
    );
    await useClientUpdates.getState().check();
  } catch {
    initialized = false;
  }
}
