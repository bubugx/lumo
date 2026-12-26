import { invoke } from "@tauri-apps/api/core";
import { isLumoDesktop } from "./desktop-surface";
import { monitorEventLoop } from "./event-loop-monitor";
export type ClientLogs = {
  filename: string;
  text: string;
  start: number;
  end: number;
  entries: number;
  bytes: number;
  truncated: boolean;
};
const recent: {
  timestamp: number;
  event: string;
  operation: string;
  durationMs: number;
  version: string;
  platform: string;
}[] = [];
export function diagnostic(event: string, operation = "frontend", duration = 0) {
  const safe = {
    event,
    operation: /^[a-z_]{1,64}$/.test(operation) ? operation : "native",
    duration: Math.min(4294967295, Math.max(0, Math.round(duration))),
  };
  if (isLumoDesktop()) void invoke("client_log", { event: safe }).catch(() => {});
  else {
    recent.push({
      timestamp: Date.now(),
      event: safe.event,
      operation: safe.operation,
      durationMs: safe.duration,
      version: "0.1.0",
      platform: "web",
    });
    if (recent.length > 2000) recent.shift();
  }
}
export async function collectLogs(start: number, end: number): Promise<ClientLogs> {
  if (isLumoDesktop()) return invoke("collect_client_logs", { start, end });
  const rows = recent.filter((r) => r.timestamp >= start && r.timestamp <= end);
  const text = rows.map((r) => JSON.stringify(r) + "\n").join("");
  return {
    filename: `lumo-preview-${start}-${end}.jsonl`,
    text,
    start,
    end,
    entries: rows.length,
    bytes: new TextEncoder().encode(text).length,
    truncated: false,
  };
}
let stopEventLoopMonitor: (() => void) | undefined;
export function initDiagnostics() {
  const params = new URLSearchParams(location.search);
  const surface = params.has("skydive")
    ? "frontend_skydive"
    : params.has("pet")
      ? "frontend_pet"
      : "frontend_main";
  diagnostic("app_start", surface);
  if (surface === "frontend_main") {
    stopEventLoopMonitor?.();
    stopEventLoopMonitor = monitorEventLoop((delay) =>
      diagnostic("native_ok", "frontend_main_thread_lag", delay),
    );
  }
  const navigation = performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  if (surface === "frontend_main" && navigation?.type === "reload")
    diagnostic("app_start", "frontend_main_reload");
  window.addEventListener("pagehide", () => diagnostic("native_ok", surface + "_unload"));
  window.addEventListener("error", () => diagnostic("frontend_error"));
  window.addEventListener("unhandledrejection", () => diagnostic("unhandled_rejection"));
}
