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
    "remote_credentials", "remote_disconnect", "remote_credentials", "remote_revoke",
  ]);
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
    accessId: "test-access",
  });
});

test("a disabled or replaced authorization cannot restart even a saved pairing", async () => {
  useRemoteAccess.setState({ access: { id: "new-window", accepting: true } });
  await expect(remoteStart(config, "test-access")).rejects.toThrow("远程接入未开启或已关闭");
  useRemoteAccess.setState({ access: { id: "new-window", accepting: false } });
  await expect(restoreRemote()).rejects.toThrow("远程接入未开启或已关闭");
  expect(call).not.toHaveBeenCalled();
});

test("a saved pairing can be inspected while access is off without opening a relay", async () => {
  const saved = { ...config, trusted: true };
  call.mockResolvedValue(saved);
  useRemoteAccess.setState({ access: null });
  useRemote.setState({ config: undefined, approved: false, status: "disconnected" });
  await expect(desktopRemote.loadSavedPairing()).resolves.toBe(true);
  expect(useRemote.getState()).toMatchObject({ config: saved, approved: false, status: "disconnected" });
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
