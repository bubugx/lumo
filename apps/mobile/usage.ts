import { localize } from "./mobile-copy";
import { useEffect, useState } from "react";
import { AppState, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import Constants from "expo-constants";
import { UsageReporter, type UsageStatus, type UsageQueue } from "@lumo/usage";
import { mobileService as service } from "./service";
const enabledKey = "lumo.telemetry",
  queueKey = "lumo.telemetry.queue";
const appVersion = Constants.expoConfig?.version;
let reporter: UsageReporter | undefined;
let start: Promise<void> | undefined;
let status: UsageStatus = { enabled: true, phase: "idle" };
const listeners = new Set<(s: UsageStatus) => void>();
const publish = (s: UsageStatus) => {
  status = { ...status, ...s };
  listeners.forEach((fn) => fn(status));
};
function init() {
  return (start ??= (async () => {
    const enabled = (await AsyncStorage.getItem(enabledKey)) !== "false";
    let initial: UsageQueue | undefined;
    try {
      initial = JSON.parse((await AsyncStorage.getItem(queueKey)) || "null") || undefined;
    } catch {}
    let installationId = await AsyncStorage.getItem("lumo.installation");
    if (!installationId) {
      installationId = Crypto.randomUUID();
      await AsyncStorage.setItem("lumo.installation", installationId);
    }
    // Serialize writes so a slow earlier save cannot restore a queue after opt-out.
    let persistence = Promise.resolve();
    reporter = new UsageReporter(
      async (metrics, batchId) => {
        if (!service) return;
        const platform =
          Platform.OS === "web"
            ? /iPad|iPhone|iPod/.test(navigator.userAgent) ||
              (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
              ? "ios"
              : /Android/.test(navigator.userAgent)
                ? "android"
                : /Win/.test(navigator.platform)
                  ? "windows"
                  : /Mac/.test(navigator.platform)
                    ? "macos"
                    : "linux"
            : Platform.OS;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        try {
          const response = await fetch(service + "/v1/telemetry", {
            method: "POST",
            signal: controller.signal,
            headers: {
              "Content-Type": "application/json",
              ...(appVersion && { "X-Lumo-App-Version": appVersion }),
            },
            body: JSON.stringify({
              installationId,
              platform,
              batchId,
              metrics,
            }),
          });
          if (!response.ok)
            throw new Error(
              localize(
                "统计同步失败（{1}）",
                "Usage statistics could not sync ({1})",
                response.status,
              ),
            );
        } finally {
          clearTimeout(timeout);
        }
      },
      undefined,
      {
        initial,
        id: Crypto.randomUUID,
        status: publish,
        persist: (queue) => {
          persistence = persistence
            .catch(() => {})
            .then(() =>
              queue
                ? AsyncStorage.setItem(queueKey, JSON.stringify(queue))
                : AsyncStorage.removeItem(queueKey),
            );
          void persistence.catch(() => {});
        },
      },
    );
    reporter.setEnabled(enabled);
    publish({ ...status, enabled });
    AppState.addEventListener("change", (state) => {
      if (state === "active") void reporter?.flush();
    });
    if (Platform.OS === "web") window.addEventListener("online", () => void reporter?.flush());
  })().catch(() => {
    start = undefined;
    publish({
      enabled: false,
      phase: "error",
      error: localize(
        "无法读取统计设置，请稍后重试",
        "Could not read usage settings. Try again shortly.",
      ),
    });
  }));
}
export function useUsageMetrics() {
  const [value, setValue] = useState(status);
  useEffect(() => {
    listeners.add(setValue);
    void init();
    return () => {
      listeners.delete(setValue);
    };
  }, []);
  return {
    ...value,
    setEnabled: async (enabled: boolean) => {
      await init();
      await AsyncStorage.setItem(enabledKey, String(enabled));
      reporter?.setEnabled(enabled);
      publish({
        ...status,
        enabled,
        phase: enabled ? status.phase : "disabled",
      });
    },
    flush: () => reporter?.flush(),
  };
}
