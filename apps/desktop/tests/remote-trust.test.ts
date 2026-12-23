import { expect, test, vi } from "vitest";
import { encryptPacket, encode64, decryptPacket } from "@lumo/protocol";
const boundary = vi.hoisted(() => ({
  call: vi.fn(),
  listener: undefined as any,
  listeners: [] as any[],
  ended: undefined as any,
  subscribe: vi.fn(),
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: boundary.call,
  errorText: String,
  uid: () => crypto.randomUUID(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name, fn) => {
    if (name === "remote-access-ended") {
      boundary.ended = fn;
      return () => {};
    }
    boundary.listeners.push(fn);
    boundary.listener = async (event) => {
      for (const listener of boundary.listeners) await listener(event);
    };
    return () => {};
  }),
}));
vi.mock("../src/lib/store", () => ({
  syncHostProjection: vi.fn(async () => {}),
  useHub: {
    subscribe: boundary.subscribe,
    getState: () => ({ sessions: [], agents: [], roles: [], workspaces: [], detections: [] }),
  },
  patchSession: vi.fn(),
}));
import {
  initRemote,
  startRemoteAccess,
  remoteStart,
  approveRemote,
  remoteClose,
  useRemote,
} from "../src/lib/remote";
test("startup is silent, explicit access restores consent and shutdown cancels retries", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubEnv("VITE_LUMO_API", "http://127.0.0.1:4545");
  const config = {
    server: "http://127.0.0.1:4545",
    room: "persistent",
    desktopToken: "d",
    mobileToken: "m",
    key: encode64(crypto.getRandomValues(new Uint8Array(32))),
    expires: 1,
    trusted: true,
  };
  const window = { id: "test-access", accepting: true };
  boundary.call.mockImplementation(async (command, args) => {
    if (command === "remote_access_open") return window;
    if (command === "remote_credentials" && args.channel === "desktop") return config;
    return null;
  });
  try {
    await initRemote();
    expect(boundary.call.mock.calls).toEqual([["remote_access_status"]]);
    await startRemoteAccess();
    expect(boundary.call).toHaveBeenCalledWith(
      "remote_connect",
      expect.objectContaining({ room: config.room, accessId: window.id }),
    );
    const hello = () =>
      encryptPacket(config.key, config.room, { type: "hello", name: "Android" }, (n) =>
        crypto.getRandomValues(new Uint8Array(n)),
      );
    const activeId = () =>
      boundary.call.mock.calls
        .filter(([name, args]) => name === "remote_connect" && args.channel === "desktop")
        .at(-1)![1].connectionId;
    await boundary.listener({
      payload: { type: "packet", payload: hello(), connectionId: activeId() },
    });
    expect(useRemote.getState()).toMatchObject({ approved: true, pending: false });
    const packets = boundary.call.mock.calls
      .filter(([name]) => name === "remote_send")
      .map(([, args]) => decryptPacket(config.key, config.room, args.packet));
    expect(packets).toContainEqual({ type: "consent", allowed: true });
    const oldId = activeId();
    await remoteStart(config);
    const newId = activeId();
    expect(newId).not.toBe(oldId);
    await boundary.listener({ payload: { type: "disconnected", connectionId: oldId } });
    expect(useRemote.getState().status).toBe("connecting");
    await boundary.listener({ payload: { type: "disconnected", connectionId: newId } });
    const count = boundary.call.mock.calls.filter(([name]) => name === "remote_connect").length;
    await vi.advanceTimersByTimeAsync(1200);
    expect(boundary.call.mock.calls.filter(([name]) => name === "remote_connect").length).toBe(
      count + 1,
    );
    await boundary.listener({
      payload: { type: "packet", payload: hello(), connectionId: activeId() },
    });
    expect(useRemote.getState().approved).toBe(true);
    await approveRemote(true);
    expect(boundary.call).toHaveBeenCalledWith(
      "remote_credentials",
      expect.objectContaining({ value: expect.objectContaining({ trusted: true, expires: 0 }) }),
    );
    let finishRead!: (value: unknown) => void;
    let reading = false;
    boundary.call.mockImplementation(async (command) => {
      if (command === "task_inbox_list") {
        reading = true;
        return new Promise((resolve) => {
          finishRead = resolve;
        });
      }
      return null;
    });
    const oldReadId = "old-controller-read";
    const inFlight = boundary.listener({
      payload: {
        type: "packet",
        connectionId: activeId(),
        payload: encryptPacket(
          config.key,
          config.room,
          {
            type: "request",
            id: oldReadId,
            method: "task_inbox_list",
            args: {},
          },
          (n) => crypto.getRandomValues(new Uint8Array(n)),
        ),
      },
    });
    await vi.waitFor(() => expect(reading).toBe(true));
    // Native automatic reconnection keeps the renderer connectionId. A
    // separate peer epoch must fence this still-running renderer operation.
    await boundary.listener({ payload: { type: "peer_disconnected", connectionId: activeId() } });
    await boundary.listener({
      payload: { type: "packet", payload: hello(), connectionId: activeId() },
    });
    finishRead({ items: ["receipt from the previous controller"] });
    await inFlight;
    const responses = boundary.call.mock.calls
      .filter(([name]) => name === "remote_send")
      .map(([, args]) => decryptPacket(config.key, config.room, args.packet) as { id?: string });
    expect(responses.some((packet) => packet.id === oldReadId)).toBe(false);
    await boundary.listener({ payload: { type: "disconnected", connectionId: activeId() } });
    const retryCount = boundary.call.mock.calls.filter(
      ([name]) => name === "remote_connect",
    ).length;
    boundary.ended({ payload: { id: window.id, saved: true } });
    await vi.advanceTimersByTimeAsync(25000);
    expect(useRemote.getState()).toMatchObject({
      config: { ...config, expires: 0 },
      approved: false,
      status: "disconnected",
    });
    expect(boundary.call.mock.calls.filter(([name]) => name === "remote_connect")).toHaveLength(
      retryCount,
    );
  } finally {
    await remoteClose(false);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
