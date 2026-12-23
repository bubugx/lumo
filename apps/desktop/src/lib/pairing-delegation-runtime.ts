import { PairingDelegationHost } from "./pairing-delegation";
import { createRemote, mobileRemote } from "./remote";
import { serviceAddress } from "./service";
import { call } from "./bridge";
import { useRemoteAccess } from "./remote-access";

const hosts = new Map<string, ReturnType<typeof createRemote>>();
let deviceName = "远端电脑";
void call<{ name: string }>("desktop_device_info")
  .then((info) => {
    deviceName = info.name;
  })
  .catch(() => {});

export const pairingDelegation = new PairingDelegationHost({
  server: () => mobileRemote.useRemote.getState().config?.server || serviceAddress(),
  targetDeviceName: () => deviceName,
  authorizerId: () => mobileRemote.useRemote.getState().config?.room || "",
  registerHost: async (channel, config, accessId) => {
    let host = hosts.get(channel);
    if (!host) {
      host = createRemote(channel);
      hosts.set(channel, host);
      await host.initRemote();
    }
    await host.remoteStart(config, accessId);
  },
  stopHost: async (channel) => {
    hosts.get(channel)?.dispose();
    hosts.delete(channel);
  },
});

useRemoteAccess.subscribe(({ access }, previous) => {
  if (previous.access && (!access?.accepting || access.id !== previous.access.id))
    pairingDelegation.suspend();
});

export const listAuthorizedComputers = () => pairingDelegation.authorizedConnections();
export const revokeAuthorizedComputer = (channel: string) =>
  pairingDelegation.revokeAuthorizedConnection(channel);
