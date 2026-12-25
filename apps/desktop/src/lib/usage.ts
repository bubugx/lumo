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

function installationId() {
  const existing = localStorage.getItem("lumo.installation");
  if (existing) return existing;
  const id = uid();
  localStorage.setItem("lumo.installation", id);
  return id;
}

export async function reportSponsorClick(
  entryId: number | undefined,
  action: "setup" | "website" | "docs",
) {
  if (!desktop || !entryId || !usageMetricsEnabled()) return;
  try {
    await call("report_sponsor_click", {
      server: serviceAddress(),
      entryId,
      action,
      visitorId: installationId(),
      eventId: uid(),
    });
  } catch {
    // Reporting is best effort so it cannot interfere with the sponsor action.
  }
}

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
      await call("report_metrics", {
        server: serviceAddress(),
        installationId: installationId(),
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
