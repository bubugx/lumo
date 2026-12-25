import { PairingDelegationHost } from "./pairing-delegation";
import { createRemote, mobileRemote } from "./remote";
import { serviceAddress } from "./service";
import { call } from "./bridge";
import { useRemoteAccess } from "./remote-access";
import { allowsDesktopControl, remoteScope } from "@lumo/protocol/remote-types";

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
  authorizerId: () => {
    const { config } = mobileRemote.useRemote.getState();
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
    await hosts.get(channel)?.publishPairingScope(room, scope);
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
mobileRemote.useRemote.subscribe(({ config }, { config: previous }) => {
  if (
    previous?.trusted &&
    allowsDesktopControl(remoteScope(previous.scope)) &&
    (!config?.trusted ||
      config.revokePending ||
      config.room !== previous.room ||
      !allowsDesktopControl(remoteScope(config.scope)))
  )
    pairingDelegation.suspend();
});

export const listAuthorizedComputers = () => pairingDelegation.authorizedConnections();
export const authorizeComputerDesktop = (channel: string) =>
  pairingDelegation.authorizeDesktop(channel);
export const revokeAuthorizedComputer = (channel: string) =>
  pairingDelegation.revokeAuthorizedConnection(channel);
