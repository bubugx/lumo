import { PairingDelegationHost } from "./pairing-delegation";
import { createRemote, mobileRemote } from "./remote";
import { serviceAddress } from "./service";
import { call } from "./bridge";
import { useRemoteAccess } from "./remote-access";

const hosts = new Map<string, ReturnType<typeof createRemote>>();
async function loadHost(channel: string) {
  let host = hosts.get(channel);
  if (!host) {
    host = createRemote(channel);
    hosts.set(channel, host);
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

export const pairingDelegation = new PairingDelegationHost({
  server: () => mobileRemote.useRemote.getState().config?.server || serviceAddress(),
  targetDeviceName: () => deviceName,
  authorizerId: () => mobileRemote.useRemote.getState().config?.room || "",
  registerHost: async (channel, config) => {
    const host = await loadHost(channel);
    await host.remoteStart(config);
  },
  authorizeDesktop: async (channel, config) => {
    const host = await loadHost(channel);
    if (!host.useRemote.getState().config) await host.remoteStart(config);
    await host.authorizeDesktop();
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
export const authorizeComputerDesktop = (channel: string) =>
  pairingDelegation.authorizeDesktop(channel);
export const revokeAuthorizedComputer = (channel: string) =>
  pairingDelegation.revokeAuthorizedConnection(channel);
