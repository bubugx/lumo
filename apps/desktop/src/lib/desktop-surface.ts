import { isTauri } from "@tauri-apps/api/core";

type TauriWindow = Window & {
  __TAURI_INTERNALS__?: {
    metadata?: { currentWebview: { label: string }; currentWindow: { label: string } };
  };
};

export function isLumoDesktop() {
  if (!isTauri()) return false;

  // Tauri also injects its marker into the separate WebViews used to browse websites.
  const metadata = (globalThis.window as TauriWindow | undefined)?.__TAURI_INTERNALS__?.metadata;
  if (!metadata) return false;
  const label = metadata.currentWebview?.label;
  return (
    metadata.currentWindow?.label === label &&
    (label === "main" || label === "pet" || label === "voice" || label === "skydive")
  );
}
