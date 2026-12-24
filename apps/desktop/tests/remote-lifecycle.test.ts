import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  call,
  desktop: false,
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  uid: () => "test",
}));
vi.mock("../src/lib/store", () => ({
  syncHostProjection: vi.fn(async () => {}),
  useHub: { getState: () => ({}) },
  patchSession: vi.fn(),
}));
import {
  desktopRemote,
  remoteClose,
  rememberRemote,
  remoteStart,
  restoreRemote,
  useRemote,
  type RemoteConfig,
} from "../src/lib/remote";
import { useRemoteAccess } from "../src/lib/remote-access";

const config: RemoteConfig = {
  server: "http://127.0.0.1:4545",
  room: "test-room",
  desktopToken: "desktop-test",
  mobileToken: "mobile-test",
  key: "test-key",
  expires: Date.now() + 300000,
};
beforeEach(() => {
  vi.stubEnv("VITE_LUMO_API", config.server);
  call.mockReset();
  call.mockResolvedValue(null);
  useRemoteAccess.setState({ access: { id: "test-access", accepting: true } });
  useRemote.setState({
    config,
    status: "connected",
    approved: true,
    pending: false,
    peer: "test",
    error: "",
  });
});
afterEach(() => vi.unstubAllEnvs());

test("disconnect ends access immediately and revocation waits for local credential removal", async () => {
  let finish: () => void = () => {};
  call.mockImplementation((name: string) =>
    name === "remote_credentials"
      ? new Promise<void>((resolve) => {
          finish = resolve;
        })
      : Promise.resolve(),
  );
  const saved = rememberRemote(config);
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "remote_credentials",
      expect.objectContaining({ clear: false }),
    ),
  );
  const closed = remoteClose();
  expect(useRemote.getState()).toMatchObject({
    config: undefined,
    status: "disconnected",
    approved: false,
    peer: "",
  });
  expect(call.mock.calls.filter(([name]) => name === "remote_credentials")).toHaveLength(1);
  expect(call.mock.calls.some(([name]) => name === "remote_revoke")).toBe(false);
  call.mockResolvedValue(null);
  finish();
  await saved;
  await closed;
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith("remote_credentials", {
      value: null,
      clear: true,
      channel: "desktop",
    }),
  );
  expect(call.mock.calls.map(([name]) => name)).toEqual([
    "remote_credentials",
    "remote_disconnect",
    "remote_credentials",
    "remote_revoke",
  ]);
});

test("refusing a pairing still stops the invitation if the peer went offline", async () => {
  await remoteStart({ ...config, key: "A".repeat(43) + "=" });
  useRemote.setState({ pending: true });
  call.mockImplementation(async (name) => {
    if (name === "remote_send") throw Error("offline");
  });
  await expect(desktopRemote.approveRemote(false)).rejects.toThrow("offline");
  expect(useRemote.getState()).toMatchObject({
    status: "disconnected",
    pending: false,
    config: undefined,
  });
  expect(call).toHaveBeenCalledWith(
    "remote_revoke",
    expect.objectContaining({ room: config.room }),
  );
});

test("an unfinished restore cannot reconnect a pairing the user just removed", async () => {
  const saved = { ...config, trusted: true, expires: 0 };
  call.mockImplementation(async (name, args) =>
    name === "remote_credentials" && !args.clear ? saved : null,
  );
  const restoring = restoreRemote();
  await Promise.all([restoring, remoteClose()]);
  expect(call.mock.calls.map(([name]) => name)).not.toContain("remote_connect");
  expect(useRemote.getState()).toMatchObject({ status: "disconnected", config: undefined });
});

test("a late disconnect cannot erase a replacement pairing", async () => {
  const disconnect = Promise.withResolvers<void>();
  call.mockImplementation((name) =>
    name === "remote_disconnect" ? disconnect.promise : Promise.resolve(null),
  );
  const closing = remoteClose();
  const replacement = { ...config, room: "new-room", trusted: true };
  await remoteStart(replacement);
  disconnect.resolve();
  await closing;
  expect(useRemote.getState()).toMatchObject({ config: replacement, status: "connecting" });
});

test("a failed server revocation still removes local control and reports failure", async () => {
  call.mockImplementation((name: string) =>
    name === "remote_revoke"
      ? Promise.reject(new Error("network unavailable"))
      : Promise.resolve(null),
  );
  await expect(remoteClose()).rejects.toThrow("network unavailable");
  expect(call).toHaveBeenCalledWith("remote_disconnect", { channel: "desktop" });
  expect(useRemote.getState()).toMatchObject({
    config: undefined,
    approved: false,
    status: "disconnected",
  });
});

test("a host can retry an offline unpair after restart without restoring desktop access", async () => {
  let saved: RemoteConfig | null = { ...config, trusted: true, scope: "screen" };
  useRemote.setState({ config: saved });
  let offline = true;
  call.mockImplementation(async (name, args) => {
    if (name === "remote_credentials") {
      if (args.clear) saved = null;
      else if (args.value) saved = args.value;
      return saved;
    }
    if (name === "remote_revoke" && offline) throw Error("offline");
  });
  await expect(remoteClose()).rejects.toThrow("offline");
  expect(saved).toMatchObject({ trusted: false, revokePending: true, key: "", mobileToken: "" });
  useRemote.setState({ config: undefined });
  await restoreRemote();
  expect(useRemote.getState()).toMatchObject({ config: { revokePending: true }, approved: false });
  await expect(remoteStart(useRemote.getState().config!)).rejects.toThrow("解除配对");
  expect(call.mock.calls.some(([name]) => name === "remote_connect")).toBe(false);
  offline = false;
  await remoteClose();
  expect(call).toHaveBeenCalledWith("remote_revoke", {
    server: config.server,
    room: config.room,
    token: config.desktopToken,
  });
  expect(saved).toBeNull();
  expect(useRemote.getState().config).toBeUndefined();
});

test("restoring a pairing from a previous deployment never sends its token to a different service", async () => {
  call.mockResolvedValue({ ...config, server: "https://previous.example.com" });
  await expect(restoreRemote()).rejects.toThrow("应用服务已更新");
  expect(call.mock.calls.some(([name]) => name === "remote_connect")).toBe(false);
});

test("new connections accept only the current deployment service", async () => {
  await expect(remoteStart({ ...config, server: "https://other.example.com" })).rejects.toThrow(
    "重新连接手机",
  );
  expect(call).not.toHaveBeenCalled();
  await remoteStart(config);
  expect(call).toHaveBeenCalledWith("remote_connect", {
    server: config.server,
    room: config.room,
    token: config.desktopToken,
    key: config.key,
    connectionId: expect.any(String),
    channel: "desktop",
  });
});

test("a saved desktop pairing restores without enabling Lumo collaboration", async () => {
  const saved = { ...config, trusted: true, scope: "collaboration_screen" as const };
  useRemoteAccess.setState({ access: null });
  call.mockImplementation(async (name) => (name === "remote_credentials" ? saved : null));
  await restoreRemote();
  expect(useRemote.getState().config).toEqual(saved);
  expect(call).toHaveBeenCalledWith(
    "remote_connect",
    expect.objectContaining({ room: saved.room }),
  );
  expect(call.mock.calls.some(([name]) => name === "remote_access_open")).toBe(false);
});

test("a saved pairing can be inspected while access is off without opening a relay", async () => {
  const saved = { ...config, trusted: true };
  call.mockResolvedValue(saved);
  useRemoteAccess.setState({ access: null });
  useRemote.setState({ config: undefined, approved: false, status: "disconnected" });
  await expect(desktopRemote.loadSavedPairing()).resolves.toBe(true);
  expect(useRemote.getState()).toMatchObject({
    config: saved,
    approved: false,
    status: "disconnected",
  });
  expect(call.mock.calls.map(([name]) => name)).toEqual(["remote_credentials"]);
});

test("pairing credentials have no version or time-based expiry and restore without rescanning", async () => {
  call.mockImplementation(async (name) =>
    name === "remote_credentials" ? { ...config, expires: 1, trusted: true } : null,
  );
  await restoreRemote();
  expect(useRemote.getState().config?.trusted).toBe(true);
  expect(call).toHaveBeenCalledWith(
    "remote_connect",
    expect.objectContaining({ room: config.room }),
  );
  await rememberRemote(config);
  expect(call).toHaveBeenCalledWith(
    "remote_credentials",
    expect.objectContaining({ value: expect.objectContaining({ expires: 0 }) }),
  );
  await remoteClose(false);
});
