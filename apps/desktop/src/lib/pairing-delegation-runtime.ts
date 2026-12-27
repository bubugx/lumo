import { create } from "zustand";
import { PairingDelegationHost } from "./pairing-delegation";
import { createRemote, isMobileRemoteChannel } from "./remote";
import { useRemotePairings, type RemotePairing } from "./remote-pairings";
import { serviceAddress } from "./service";
import { call } from "./bridge";
import { useRemoteAccess } from "./remote-access";
import { allowsDesktopControl, remoteScope } from "@lumo/protocol/remote-types";

export const useAssistedHosts = create(() => ({ hosts: new Map<string, RemotePairing>() }));
const assistedHost = (channel: string) => useAssistedHosts.getState().hosts.get(channel);
const phoneHost = (channel: string): RemotePairing | undefined =>
  useRemotePairings.getState().hosts.find((item) => item.channel === channel);
async function loadHost(channel: string) {
  let host = assistedHost(channel);
  if (!host) {
    host = createRemote(channel);
    const next = host;
    useAssistedHosts.setState(({ hosts }) => ({ hosts: new Map(hosts).set(channel, next) }));
  }
  await host.initRemote();
  return host;
}
let deviceName = "远端电脑";
void call<{ name: string }>("desktop_device_info")
  .then((info) => {
    deviceName = info.name;
  })
  .catch(() => {});

export const pairingDelegation: PairingDelegationHost = new PairingDelegationHost({
  server: (channel) => phoneHost(channel)?.useRemote.getState().config?.server || serviceAddress(),
  targetDeviceName: () => deviceName,
  authorizerId: (channel) => {
    const config = phoneHost(channel)?.useRemote.getState().config;
    return config?.trusted &&
      !config.revokePending &&
      allowsDesktopControl(remoteScope(config.scope))
      ? config.room
      : "";
  },
  registerHost: async (channel, config) => {
    const host = await loadHost(channel);
    await host.remoteStart(config);
  },
  publishDesktopPermission: async (channel, room, scope) => {
    await assistedHost(channel)?.publishPairingScope(room, scope);
  },
  stopHost: async (channel) => {
    assistedHost(channel)?.dispose();
    useAssistedHosts.setState(({ hosts }) => {
      const next = new Map(hosts);
      next.delete(channel);
      return { hosts: next };
    });
  },
});

useRemoteAccess.subscribe(({ access }, previous) => {
  if (previous.access && (!access?.accepting || access.id !== previous.access.id))
    pairingDelegation.suspend();
});
const phoneSubscriptions = new Map<RemotePairing, () => void>();
function observePhones({ hosts }: ReturnType<typeof useRemotePairings.getState>) {
  for (const [host, unsubscribe] of phoneSubscriptions) {
    if (hosts.includes(host)) continue;
    unsubscribe();
    phoneSubscriptions.delete(host);
  }
  for (const host of hosts) {
    if (!isMobileRemoteChannel(host.channel) || phoneSubscriptions.has(host)) continue;
    phoneSubscriptions.set(
      host,
      host.useRemote.subscribe(({ config, suspended }, previous) => {
        if (
          previous.config?.trusted &&
          allowsDesktopControl(remoteScope(previous.config.scope)) &&
          (!config?.trusted ||
            config.revokePending ||
            config.room !== previous.config.room ||
            !allowsDesktopControl(remoteScope(config.scope)) ||
            (suspended && !previous.suspended))
        )
          pairingDelegation.suspend(host.channel);
      }),
    );
  }
}
observePhones(useRemotePairings.getState());
useRemotePairings.subscribe(observePhones);

export const listAuthorizedComputers = () => pairingDelegation.authorizedConnections();
export const authorizeComputerDesktop = (channel: string, enabled: boolean) =>
  pairingDelegation.authorizeDesktop(channel, enabled);
export const revokeAuthorizedComputer = (channel: string) =>
  pairingDelegation.revokeAuthorizedConnection(channel);
export const reconnectAuthorizedComputer = (channel: string) =>
  pairingDelegation.reconnect(channel);
