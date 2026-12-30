import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, errorText } from "./bridge";
import { getLocale } from "./i18n";

const updateErrors: Readonly<Record<string, string>> = {
  "请在 Lumo 桌面应用中检查更新。": "Open the Lumo desktop app to check for updates.",
  "只能从 Lumo 主窗口操作应用更新": "Open the main Lumo window to manage updates.",
  "此版本未配置签名更新，请向发布者获取新版安装包":
    "Signed updates are unavailable in this version. Get the latest installer from the publisher.",
  应用更新服务配置无效: "The update service configuration is invalid.",
  "更新服务必须使用 HTTPS": "The update service must use HTTPS.",
  更新元数据损坏: "The update metadata is invalid.",
  更新包地址无效: "The update download URL is invalid.",
  "缓存更新包签名校验失败，请重新下载":
    "The cached update failed signature verification. Download it again.",
  "更新包大小异常，请重新下载": "The update file has an unexpected size. Download it again.",
  更新操作正在进行: "An update is already in progress.",
  "检查更新失败，请检查网络后重试":
    "Could not check for updates. Check your connection and try again.",
  "更新包必须使用 HTTPS 地址": "The update download URL must use HTTPS.",
  更新下载重定向地址无效: "The update download redirected to an invalid URL.",
  "下载更新失败，请检查网络后重试":
    "Could not download the update. Check your connection and try again.",
  "更新包暂时无法下载，请稍后重试": "The update is temporarily unavailable. Try again later.",
  更新包大小异常: "The update file has an unexpected size.",
  "更新下载中断，可重新下载": "The update download was interrupted. You can download it again.",
  "更新包超过 512 MiB 限额": "The update file exceeds the 512 MiB limit.",
  "保存更新包失败，请检查磁盘空间": "Could not save the update. Check the available disk space.",
  "更新包下载不完整，请重试": "The update did not download completely. Try again.",
  "更新包签名或版本校验失败，已阻止安装，请重新下载或联系发布者":
    "Installation was blocked because the signature or version could not be verified. Download the update again or contact the publisher.",
  请先检查更新: "Check for updates first.",
  请先完成更新下载和校验: "Download and verify the update before installing it.",
};

const updateErrorDetails = [
  ["清理更新缓存失败：", "Could not clear the update cache: "],
  ["读取更新缓存失败：", "Could not read the update cache: "],
  [
    "安装更新失败，当前版本已保留：",
    "The update did not install. Your current version is still available: ",
  ],
] as const;

export function clientUpdateError(message: string | undefined) {
  if (!message || getLocale() !== "en") return message;
  if (Object.hasOwn(updateErrors, message)) return updateErrors[message];
  const detail = updateErrorDetails.find(([prefix]) => message.startsWith(prefix));
  return detail ? detail[1] + message.slice(detail[0].length) : message;
}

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
const channelKey = "lumo.updates.includeBeta";
function readIncludeBeta() {
  try {
    return localStorage.getItem(channelKey) === "true";
  } catch {
    return false;
  }
}
type Updates = {
  status: UpdateStatus;
  opened: boolean;
  includeBeta: boolean;
  close: () => void;
  open: () => void;
  check: (manual?: boolean, includeBeta?: boolean) => Promise<void>;
  download: () => Promise<void>;
  install: () => Promise<{ activeSessionIds: string[] } | undefined>;
  discard: () => Promise<void>;
};
export const useClientUpdates = create<Updates>((set, get) => ({
  status: { phase: "idle", currentVersion: "0.1.0", downloaded: 0 },
  opened: false,
  includeBeta: readIncludeBeta(),
  open: () => set({ opened: true }),
  close: () => {
    if (get().status.phase !== "installing") set({ opened: false });
  },
  async check(manual = false, includeBeta = get().includeBeta) {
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
    if (includeBeta !== get().includeBeta) {
      try {
        localStorage.setItem(channelKey, String(includeBeta));
      } catch {
        // The preference still applies to this window when storage is unavailable.
      }
    }
    set({
      includeBeta,
      status: {
        phase: "checking",
        currentVersion: get().status.currentVersion,
        downloaded: 0,
        checkedAt: get().status.checkedAt,
      },
    });
    try {
      const status = await call<UpdateStatus>("client_update_check", { includeBeta });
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
