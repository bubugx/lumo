import { create } from "zustand";
import { call, desktop, uid } from "./bridge";
import { serviceAddress } from "./service";
import { UsageReporter, type UsageQueue, type UsageStatus, type FeatureMetric } from "@lumo/usage";
export { UsageReporter } from "@lumo/usage";
export type { UsageMetrics } from "@lumo/usage";
export const useUsageStatus = create<UsageStatus>(() => ({
  enabled: false,
  phase: "disabled",
}));
export const usageMetricsEnabled = () => {
  try {
    return localStorage.getItem("lumo.telemetry") !== "false";
  } catch {
    return false;
  }
};
let reporter: UsageReporter | undefined;
export function initUsageMetrics() {
  if (!desktop || reporter) return;
  let initial: UsageQueue | undefined;
  try {
    initial = JSON.parse(localStorage.getItem("lumo.telemetry.queue") || "null") || undefined;
  } catch {}
  reporter = new UsageReporter(
    async (metrics, batchId) => {
      let installationId = localStorage.getItem("lumo.installation");
      if (!installationId) {
        installationId = uid();
        localStorage.setItem("lumo.installation", installationId);
      }
      await call("report_metrics", {
        server: serviceAddress(),
        installationId,
        batchId,
        platform: /Mac/.test(navigator.platform)
          ? "macos"
          : /Win/.test(navigator.platform)
            ? "windows"
            : "linux",
        metrics,
      });
    },
    undefined,
    {
      initial,
      id: uid,
      persist: (queue) => {
        if (queue) localStorage.setItem("lumo.telemetry.queue", JSON.stringify(queue));
        else localStorage.removeItem("lumo.telemetry.queue");
      },
      status: (status) => useUsageStatus.setState(status),
    },
  );
  reporter.setEnabled(usageMetricsEnabled());
  window.addEventListener("online", () => void reporter?.flush());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void reporter?.flush();
  });
}
export function setUsageMetricsEnabled(enabled: boolean) {
  localStorage.setItem("lumo.telemetry", String(enabled));
  initUsageMetrics();
  reporter?.setEnabled(enabled);
}
export function flushUsageMetrics() {
  return reporter?.flush();
}
export function recordAgentOutcome(status: string) {
  reporter?.record(status);
}
export function recordFeatureUsage(metric: FeatureMetric) {
  reporter?.recordFeature(metric);
}
