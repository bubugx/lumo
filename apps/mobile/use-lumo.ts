import { useEffect, useState } from "react";
import { useLumoMotion } from "@lumo/ui/lumo-presence";
import { AppState } from "react-native";
import type { LumoWork } from "@lumo/protocol/lumo";
import { connection, type ConnectionState } from "./connection";
import { lumoActivity, mobileLumoWork } from "./lumo-state";

export function useLumo(state: ConnectionState) {
  const parent = state.snapshot.sessions.find((s) => s.kind === "lumo");
  const scope = JSON.stringify([state.activeDeviceId, parent?.id]);
  const [receipt, setReceipt] = useState<{ scope: string; items: LumoWork[] }>();
  const [issue, setIssue] = useState<{ scope: string; message: string }>();
  const [retry, setRetry] = useState(0);
  const connected = state.status === "connected" && state.authorization !== "revoked";
  const supported = !!state.snapshot.capabilities?.includes("lumo");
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
  const work = mobileLumoWork(
    parent?.id || "",
    state.snapshot.sessions,
    receipt?.scope === scope ? receipt.items : [],
  );
  const motion = useLumoMotion(scope, parent, work);
  return {
    parent,
    work,
    supported,
    activity: lumoActivity(parent, work),
    motion,
    error: issue?.scope === scope ? issue.message : "",
    refresh: () => setRetry((value) => value + 1),
  };
}
