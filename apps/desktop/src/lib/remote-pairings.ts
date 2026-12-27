import { create } from "zustand";
import { call, desktop, errorText } from "./bridge";
import { deviceRead, deviceWrite } from "./device-storage";
import { createRemote, desktopRemote, mobileRemote, type RemoteConfig } from "./remote";
import { serviceAddress } from "./service";

export type RemotePairing = ReturnType<typeof createRemote>;
export type PairingKind = "mobile" | "desktop";
const registry = "incoming-pairings";
const channelPattern = /^(mobile|desktop):[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export const useRemotePairings = create(() => ({
  hosts: [mobileRemote, desktopRemote],
  loaded: !desktop,
  error: "",
}));
const subscriptions = new Map<RemotePairing, () => void>();

function observeHost(host: RemotePairing) {
  const visible = (config?: RemoteConfig) => !!(config?.trusted || config?.revokePending);
  subscriptions.set(
    host,
    host.useRemote.subscribe(({ config }, previous) => {
      if (visible(config) !== visible(previous.config))
        useRemotePairings.setState(({ hosts }) => ({ hosts: [...hosts] }));
    }),
  );
}
observeHost(mobileRemote);
observeHost(desktopRemote);

async function readChannels(): Promise<string[]> {
  const channels: unknown = JSON.parse((await deviceRead(registry)) || "[]");
  if (
    !Array.isArray(channels) ||
    !channels.every((channel) => typeof channel === "string" && channelPattern.test(channel))
  )
    throw Error("配对设备索引无效");
  return [...new Set(channels)];
}

let registryQueue: Promise<unknown> = Promise.resolve();
function updateRegistry(update: (channels: string[]) => string[]) {
  const operation = registryQueue.then(async () => {
    const channels = await readChannels();
    const next = update(channels);
    if (next !== channels) await deviceWrite(registry, JSON.stringify(next));
  });
  registryQueue = operation.catch(() => {});
  return operation;
}

function addHost(channel: string) {
  const host = createRemote(channel, {
    save: () =>
      updateRegistry((channels) =>
        channels.includes(channel) ? channels : [...channels, channel],
      ),
    remove: async () => {
      removeHost(host);
      await updateRegistry((channels) =>
        channels.includes(channel) ? channels.filter((item) => item !== channel) : channels,
      );
    },
  });
  observeHost(host);
  useRemotePairings.setState(({ hosts }) => ({ hosts: [...hosts, host] }));
  return host;
}

function removeHost(host: RemotePairing) {
  if (!subscriptions.has(host)) return;
  subscriptions.get(host)?.();
  subscriptions.delete(host);
  host.dispose();
  useRemotePairings.setState(({ hosts }) => ({ hosts: hosts.filter((item) => item !== host) }));
}

let loading: Promise<void> | undefined;
export function loadRemotePairings() {
  return (loading ??= (async () => {
    const missing = new Set<string>();
    const results = await Promise.allSettled(
      (await readChannels()).map(async (channel) => {
        const existing = useRemotePairings
          .getState()
          .hosts.find((item) => item.channel === channel);
        if (existing?.useRemote.getState().config) return;
        const host = existing ?? addHost(channel);
        try {
          await host.loadSavedPairing();
          const config = host.useRemote.getState().config;
          if (!config) {
            missing.add(channel);
            removeHost(host);
            return;
          }
          await host.initRemote();
          if (!config.revokePending) await host.remoteStart(config);
        } catch (error) {
          if (!host.useRemote.getState().config) removeHost(host);
          throw error;
        }
      }),
    );
    if (missing.size)
      await updateRegistry((channels) => channels.filter((item) => !missing.has(item)));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    useRemotePairings.setState({ loaded: true, error: "" });
  })().catch((error) => {
    useRemotePairings.setState({ loaded: true, error: errorText(error) });
    loading = undefined;
    throw error;
  }));
}

export async function startPairing(kind: PairingKind, signal: AbortSignal) {
  signal.throwIfAborted();
  const host = addHost(`${kind}:${crypto.randomUUID()}`);
  const server = serviceAddress();
  try {
    await host.initRemote();
    signal.throwIfAborted();
    const response = await call<Omit<RemoteConfig, "key" | "server">>("remote_pair", { server });
    const config: RemoteConfig = {
      ...response,
      server,
      key: host.newRemoteKey(),
      scope: "collaboration",
      expires: Date.now() + 5 * 60_000,
    };
    if (signal.aborted) {
      await call("remote_revoke", { server, room: config.room, token: config.desktopToken });
      signal.throwIfAborted();
    }
    await host.remoteStart(config);
    if (signal.aborted) await cancelPairing(host);
    signal.throwIfAborted();
    return host;
  } catch (error) {
    await cancelPairing(host).catch(() => {});
    removeHost(host);
    throw error;
  }
}

export async function cancelPairing(host: RemotePairing) {
  const { config } = host.useRemote.getState();
  if (config && !config.trusted && !config.revokePending) {
    try {
      await host.remoteClose();
    } finally {
      if (!host.useRemote.getState().config) removeHost(host);
    }
  }
}
