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
  remoteClose,
  rememberRemote,
  remoteStart,
  restoreRemote,
  useRemote,
  type RemoteConfig,
} from "../src/lib/remote";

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

test("disconnect clears the UI without waiting for delayed credential persistence, preserving write/clear order", async () => {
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
  await remoteClose();
  expect(useRemote.getState()).toMatchObject({
    config: undefined,
    status: "disconnected",
    approved: false,
    peer: "",
  });
  expect(call.mock.calls.filter(([name]) => name === "remote_credentials")).toHaveLength(1);
  call.mockResolvedValue(null);
  finish();
  await saved;
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith("remote_credentials", {
      value: null,
      clear: true,
      channel: "desktop",
    }),
  );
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
  });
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
