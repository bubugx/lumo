import { useEffect, useMemo, useState } from "react";
import { useLumoMotion } from "@lumo/ui/lumo-presence";
import { AppState } from "react-native";
import { isLumoAppearanceImage, type LumoAppearanceView, type LumoWork } from "@lumo/protocol/lumo";
import { connection, type ConnectionState } from "./connection";
import { lumoActivity, mobileLumoWork } from "./lumo-state";

export function useLumo(state: ConnectionState) {
  const parent = state.snapshot.sessions.find((s) => s.kind === "lumo");
  const deviceId = state.activeDeviceId;
  const scope = JSON.stringify([deviceId, parent?.id]);
  const [receipt, setReceipt] = useState<{ scope: string; items: LumoWork[] }>();
  const [issue, setIssue] = useState<{ scope: string; message: string }>();
  const [retry, setRetry] = useState(0);
  const [appearances, setAppearances] = useState(() => new Map<string, LumoAppearanceView>());
  const connected = state.status === "connected" && state.authorization !== "revoked";
  const supported = !!state.snapshot.capabilities?.includes("lumo");
  const version = state.snapshot.lumoAppearanceVersion;
  const cached = deviceId ? appearances.get(deviceId) : undefined;
  const appearance =
    state.authorization !== "revoked" && cached?.version === version ? cached : undefined;
  useEffect(() => {
    if (!connected || !deviceId || !version || appearance) return;
    let disposed = false;
    void connection
      .requestToDevice<LumoAppearanceView>(deviceId, "lumo_appearance_get", { version })
      .then((result) => {
        if (disposed || result?.version !== version || !isLumoAppearanceImage(result.image)) return;
        setAppearances((previous) => {
          const next = new Map(previous);
          for (const id of next.keys()) {
            if (
              !connection.state.devices?.some(
                (device) => device.id === id && device.authorized !== false,
              )
            )
              next.delete(id);
          }
          next.set(deviceId, result);
          return next;
        });
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [appearance, connected, deviceId, state.connectionEpoch, version]);
  useEffect(() => {
    if (!connected || !supported || !parent || !state.activeDeviceId) return;
    let disposed = false,
      busy = false;
    const deviceId = state.activeDeviceId;
    const refresh = async () => {
      if (disposed || busy || (AppState.currentState && AppState.currentState !== "active")) return;
      busy = true;
      try {
        const page = await connection.requestToDevice<{ items: LumoWork[] }>(
          deviceId,
          "lumo_work_list",
          { parentId: parent.id },
        );
        if (!disposed) {
          setReceipt((previous) =>
            previous?.scope === scope &&
            JSON.stringify(previous.items) === JSON.stringify(page.items)
              ? previous
              : { scope, items: page.items },
          );
          setIssue(undefined);
        }
      } catch (error) {
        if (!disposed) setIssue({ scope, message: (error as Error).message });
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    const foreground = AppState.addEventListener("change", (next) => {
      if (next === "active") void refresh();
    });
    return () => {
      disposed = true;
      clearInterval(timer);
      foreground.remove();
    };
  }, [scope, state.connectionEpoch, connected, supported, retry]);
  const work = useMemo(
    () =>
      mobileLumoWork(
        parent?.id || "",
        state.snapshot.sessions,
        receipt?.scope === scope ? receipt.items : [],
      ),
    [parent?.id, state.snapshot.sessions, receipt, scope],
  );
  const motion = useLumoMotion(scope, parent, work);
  return {
    parent,
    appearance,
    work,
    supported,
    activity: lumoActivity(parent, work),
    motion,
    error: issue?.scope === scope ? issue.message : "",
    refresh: () => setRetry((value) => value + 1),
  };
}
