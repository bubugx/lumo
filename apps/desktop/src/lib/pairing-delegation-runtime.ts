import { PairingDelegationHost } from "./pairing-delegation";
import { createRemote, mobileRemote } from "./remote";
import { serviceAddress } from "./service";
import { call } from "./bridge";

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
  registerHost: async (channel, config) => {
    let host = hosts.get(channel);
    if (!host) {
      host = createRemote(channel);
      hosts.set(channel, host);
      await host.initRemote();
    }
    await host.remoteStart(config);
  },
  stopHost: async (channel) => {
    const host = hosts.get(channel);
    if (host) await host.remoteSuspend();
    hosts.delete(channel);
  },
});

export const listAuthorizedComputers = () => pairingDelegation.authorizedConnections();
export const revokeAuthorizedComputer = (channel: string) =>
  pairingDelegation.revokeAuthorizedConnection(channel);
