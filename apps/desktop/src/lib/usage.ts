import { create } from "zustand";
import { call, desktop, uid } from "./bridge";
import { serviceAddress } from "./service";
import {
  UsageReporter,
  type UsageQueue,
  type UsageStatus,
  type FeatureMetric,
  type PluginMetric,
  type PluginUsage,
} from "@lumo/usage";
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
let usageGeneration = 0;
let pluginSync = Promise.resolve();
function syncPluginUsage(enabled = reporter?.enabled || false) {
  const generation = usageGeneration;
  pluginSync = pluginSync
    .catch(() => {})
    .then(async () => {
      const batch = await call<{ id: string; plugins: PluginUsage[] } | null>(
        "collect_plugin_usage",
        {
          enabled,
          acknowledged: reporter?.pluginSourceBatch,
        },
      );
      if (batch && enabled && reporter?.enabled && generation === usageGeneration)
        reporter.acceptPluginBatch(batch);
    });
  return pluginSync;
}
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
  void syncPluginUsage().catch(() => {});
  window.setInterval(() => void syncPluginUsage().catch(() => {}), 30_000);
  window.addEventListener("online", () => void flushUsageMetrics());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flushUsageMetrics();
  });
}
export function setUsageMetricsEnabled(enabled: boolean) {
  usageGeneration++;
  localStorage.setItem("lumo.telemetry", String(enabled));
  initUsageMetrics();
  reporter?.setEnabled(enabled);
  if (desktop) void syncPluginUsage(enabled).catch(() => {});
}
export async function flushUsageMetrics() {
  if (desktop) await syncPluginUsage().catch(() => {});
  await reporter?.flush();
}
export function recordAgentOutcome(status: string, agentId?: string) {
  reporter?.record(status, agentId);
}
export function recordFeatureUsage(metric: FeatureMetric) {
  reporter?.recordFeature(metric);
}
export function recordPluginUsage(id: string, metric: PluginMetric) {
  reporter?.recordPlugin(id, metric);
}
