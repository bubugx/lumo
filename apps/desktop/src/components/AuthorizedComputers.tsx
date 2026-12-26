import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { AssistedComputer } from "@lumo/protocol";
import {
  authorizeComputerDesktop,
  listAuthorizedComputers,
  reconnectAuthorizedComputer,
  revokeAuthorizedComputer,
  useAssistedHosts,
} from "../lib/pairing-delegation-runtime";
import { errorText } from "../lib/bridge";
import { PairedDeviceRow } from "./PairedDeviceRow";

export function useAuthorizedComputers(enabled: boolean) {
  const hosts = useAssistedHosts((state) => state.hosts);
  const [items, setItems] = useState<AssistedComputer[]>([]);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      setItems(await listAuthorizedComputers());
      setError("");
    } catch (error) {
      setError(errorText(error));
    }
  }, [enabled]);
  useEffect(() => {
    void refresh();
  }, [hosts, refresh]);
  return { items, error, refresh };
}

const subscribeOffline = () => () => {};
const offline = () => undefined;

export function AuthorizedComputerRow({
  item,
  refresh,
}: {
  item: AssistedComputer;
  refresh: () => Promise<void>;
}) {
  const host = useAssistedHosts((state) => state.hosts.get(item.channel));
  const state = useSyncExternalStore(
    host?.useRemote.subscribe ?? subscribeOffline,
    host?.useRemote.getState ?? offline,
  );
  return (
    <PairedDeviceRow
      name={item.name}
      identifier={item.fingerprint}
      online={state?.approved}
      connecting={state?.status === "connecting"}
      revokePending={item.revokePending}
      desktopAllowed={item.desktopAuthorized}
      setPermission={async (enabled) => {
        try {
          await authorizeComputerDesktop(item.channel, enabled);
        } finally {
          await refresh();
        }
      }}
      disconnect={async () => {
        await host?.remoteSuspend();
      }}
      reconnect={() => reconnectAuthorizedComputer(item.channel)}
      revoke={async () => {
        try {
          await revokeAuthorizedComputer(item.channel);
        } finally {
          await refresh();
        }
      }}
    />
  );
}
