import { afterEach, expect, test, vi } from "vitest";
import type { RemoteConfig } from "../src/lib/remote";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../src/lib/bridge", () => ({
  call,
  desktop: false,
  errorText: (error: unknown) => String(error),
  uid: () => crypto.randomUUID(),
}));
vi.mock("../src/lib/store", () => ({
  syncHostProjection: vi.fn(),
  useHub: { getState: () => ({}) },
  patchSession: vi.fn(),
}));

afterEach(() => vi.unstubAllEnvs());

test("direct pairings restore by channel and one failed revocation can be retried independently", async () => {
  const server = "http://127.0.0.1:4545";
  vi.stubEnv("VITE_LUMO_API", server);
  const legacy: RemoteConfig = {
    server,
    room: "legacy",
    desktopToken: "legacy-host",
    mobileToken: "legacy-phone",
    key: "legacy-key",
    expires: 0,
    trusted: true,
  };
  const saved = new Map<string, RemoteConfig>([["mobile", legacy]]);
  const storage = new Map<string, string>();
  let failedRoom = "";
  call.mockImplementation(async (command, args) => {
    if (command === "device_controller_storage") {
      if (args.action === "write") storage.set(args.key, args.value);
      return storage.get(args.key) ?? null;
    }
    if (command === "remote_credentials") {
      if (args.clear) saved.delete(args.channel);
      else if (args.value) saved.set(args.channel, structuredClone(args.value));
      return saved.get(args.channel) ?? null;
    }
    if (command === "remote_pair")
      return { room: crypto.randomUUID(), desktopToken: "host", mobileToken: "phone" };
    if (command === "remote_revoke" && args.room === failedRoom) throw Error("offline");
    return null;
  });

  const { startPairing, cancelPairing } = await import("../src/lib/remote-pairings");
  async function pair(name: string) {
    const host = await startPairing("mobile", new AbortController().signal);
    host.useRemote.setState({ peer: name, pending: true });
    await host.approveRemote(true);
    return host;
  }
  const [first, second] = await Promise.all([pair("iPhone"), pair("Android 手机")]);
  const invited = await startPairing("mobile", new AbortController().signal);
  const cancelledRoom = invited.useRemote.getState().config?.room;
  await cancelPairing(invited);
  expect(call).toHaveBeenCalledWith(
    "remote_revoke",
    expect.objectContaining({ room: cancelledRoom }),
  );
  expect(JSON.parse(storage.get("incoming-pairings")!).sort()).toEqual(
    [first.channel, second.channel].sort(),
  );
  expect(saved.get("mobile")).toEqual(legacy);

  const firstRoom = saved.get(first.channel)!.room;
  await second.savePeerName(saved.get(second.channel)!.room, "备用手机");
  failedRoom = firstRoom;
  await expect(first.remoteClose()).rejects.toThrow("offline");
  expect(saved.get(first.channel)).toMatchObject({
    trusted: false,
    revokePending: true,
    peerName: "iPhone",
    key: "",
  });
  expect(saved.get(second.channel)).toMatchObject({ trusted: true, peerName: "备用手机" });
  expect(saved.get("mobile")).toEqual(legacy);
  first.dispose();
  second.dispose();

  vi.resetModules();
  const { loadRemotePairings, useRemotePairings } = await import("../src/lib/remote-pairings");
  const { mobileRemote } = await import("../src/lib/remote");
  call.mockClear();
  await Promise.all([mobileRemote.restoreRemote(), loadRemotePairings()]);
  const hosts = useRemotePairings.getState().hosts;
  const pending = hosts.find((host) => host.channel === first.channel)!;
  const connected = hosts.find((host) => host.channel === second.channel)!;
  expect(pending.useRemote.getState().config).toMatchObject({ revokePending: true });
  expect(connected.useRemote.getState().config).toMatchObject({ peerName: "备用手机" });
  expect(
    call.mock.calls
      .filter(([command]) => command === "remote_connect")
      .map(([, args]) => args.channel)
      .sort(),
  ).toEqual(["mobile", second.channel].sort());
  failedRoom = "";
  await pending.remoteClose();
  expect(saved.has(first.channel)).toBe(false);
  expect(JSON.parse(storage.get("incoming-pairings")!)).toEqual([second.channel]);
  await connected.remoteSuspend();
  expect(saved.get(second.channel)).toMatchObject({ trusted: true, peerName: "备用手机" });
  expect(saved.get("mobile")).toEqual(legacy);
});
