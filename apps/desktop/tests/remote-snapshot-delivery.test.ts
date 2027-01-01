import { expect, test, vi } from "vitest";
import {
  assistedScreenPermissionCapability,
  decryptPacket,
  encryptPacket,
  encode64,
  pairingDelegationCapability,
} from "@lumo/protocol";
import {
  combinedRemoteScopeCapability,
  positionedScrollCapability,
} from "@lumo/protocol/remote-types";
import type { PacketJob, PacketResult } from "../src/lib/remote-packet";

const boundary = vi.hoisted(() => ({
  call: vi.fn(),
  diagnostic: vi.fn(),
  listeners: new Map<string, (event: any) => Promise<void>>(),
  changed: undefined as any,
}));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: boundary.diagnostic }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: boundary.call,
  errorText: String,
  uid: () => crypto.randomUUID(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name, listener) => {
    boundary.listeners.set(name, listener);
    return () => {};
  }),
}));
vi.mock("../src/lib/store", () => ({
  syncHostProjection: vi.fn(async () => {}),
  patchSession: vi.fn(),
  useHub: {
    subscribe: (fn: () => void) => {
      boundary.changed = fn;
      return () => {};
    },
    getState: () => ({ sessions: [], agents: [], roles: [], workspaces: [], detections: [] }),
  },
}));
import { createRemote } from "../src/lib/remote";
import { useRemoteAccess } from "../src/lib/remote-access";

test("worker replies survive screen permission edits and cannot reach a replacement pairing", async () => {
  vi.useFakeTimers();
  const jobs: PacketJob[] = [];
  let deliver!: (data: PacketResult) => void;
  vi.stubGlobal(
    "Worker",
    class {
      set onmessage(handler: (event: { data: PacketResult }) => void) {
        deliver = (data) => handler({ data });
      }
      postMessage(job: PacketJob) {
        jobs.push(job);
      }
    },
  );
  vi.stubGlobal("window", new EventTarget());
  const server = "http://127.0.0.1:4545";
  vi.stubEnv("VITE_LUMO_API", server);
  boundary.call.mockReset().mockResolvedValue(null);
  useRemoteAccess.setState({ access: { id: "test-access", accepting: true } });
  const remote = createRemote("mobile");
  const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
  const config = {
    server,
    room: "first",
    desktopToken: "d",
    mobileToken: "m",
    key: encode64(random(32)),
    expires: 0,
    trusted: true,
    peerName: "fixture",
    scope: "collaboration" as const,
  };
  try {
    await remote.initRemote();
    await remote.remoteStart(config);
    const receive = boundary.listeners.get("remote-relay")!;
    const start = (message: object) => {
      const request = receive({
        payload: {
          type: "packet",
          payload: encryptPacket(config.key, config.room, message, random),
        },
      });
      const decode = jobs.shift();
      if (decode?.operation !== "decode") throw Error("Expected packet decoding");
      deliver({ id: decode.id, value: message });
      return request;
    };
    const encode = async () => {
      await vi.advanceTimersByTimeAsync(0);
      const job = jobs.shift();
      if (job?.operation !== "encode") throw Error("Expected packet encoding");
      return () =>
        deliver({ id: job.id, value: encryptPacket(job.key, job.room, job.value, random) });
    };
    const hello = start({ type: "hello", capabilities: [combinedRemoteScopeCapability] });
    (await encode())();
    await hello;
    await vi.advanceTimersByTimeAsync(0);
    const initial = jobs.shift();
    if (initial?.operation !== "trim") throw Error("Expected immediate snapshot after hello");
    expect(initial.snapshot.capabilities).not.toContain("remote_screen_v1");
    deliver({ id: initial.id, value: initial.snapshot });
    (await encode())();

    const request = start({ type: "request", id: "index", method: "session_index" });
    const reply = await encode();
    const scope = remote.publishPairingScope(config.room, "collaboration_screen");
    const permission = await encode();
    reply();
    permission();
    await Promise.all([request, scope]);
    const sent = boundary.call.mock.calls
      .filter(([name]) => name === "remote_send")
      .map(([, args]) => decryptPacket(config.key, config.room, args.packet));
    expect(sent).toContainEqual({
      type: "response",
      id: "index",
      result: expect.objectContaining({ items: [], total: 0 }),
    });

    const snapshot = start({ type: "request", id: "snapshot", method: "snapshot" });
    await vi.advanceTimersByTimeAsync(0);
    const trim = jobs.shift();
    if (trim?.operation !== "trim") throw Error("Expected snapshot trimming");
    const screenCapabilities = [
      "remote_screen_v1",
      positionedScrollCapability,
      pairingDelegationCapability,
      assistedScreenPermissionCapability,
    ];
    expect(trim.snapshot).toMatchObject({
      capabilities: expect.arrayContaining(screenCapabilities),
    });
    deliver({ id: trim.id, value: trim.snapshot });
    const beforeRevoke = await encode();
    const revoked = remote.publishPairingScope(config.room, "collaboration");
    (await encode())();
    await revoked;
    beforeRevoke();
    (await encode())();
    await snapshot;
    const result = boundary.call.mock.calls
      .filter(([name]) => name === "remote_send")
      .map(
        ([, args]) =>
          decryptPacket(config.key, config.room, args.packet) as {
            id?: string;
            result?: { capabilities: string[] };
          },
      )
      .find(({ id }) => id === "snapshot");
    expect(result?.result?.capabilities).toContain("message_history");
    for (const capability of screenCapabilities)
      expect(result?.result?.capabilities).not.toContain(capability);

    boundary.call.mockClear();
    const pending = start({ type: "request", id: "second", method: "session_index" });
    const stale = await encode();
    await remote.remoteStart({ ...config, room: "replacement", key: encode64(random(32)) });
    stale();
    await pending;
    expect(boundary.call).not.toHaveBeenCalledWith("remote_send", expect.anything());
  } finally {
    remote.dispose();
    useRemoteAccess.setState({ access: null });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test("saving a pairing does not reconnect a departed peer or send workspace changes without access", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  const server = "http://127.0.0.1:4545";
  vi.stubEnv("VITE_LUMO_API", server);
  useRemoteAccess.setState({ access: null });
  const remote = createRemote("mobile");
  const saved = Promise.withResolvers<void>();
  const saving = Promise.withResolvers<void>();
  boundary.call.mockReset().mockImplementation(async (name) => {
    if (name === "remote_credentials") {
      saving.resolve();
      await saved.promise;
    }
  });
  try {
    await remote.initRemote();
    const key = remote.newRemoteKey();
    const room = "pending";
    const hello = () =>
      boundary.listeners.get("remote-relay")!({
        payload: {
          type: "packet",
          payload: encryptPacket(key, room, { type: "hello" }, (n) =>
            crypto.getRandomValues(new Uint8Array(n)),
          ),
        },
      });
    await remote.remoteStart({
      server,
      room,
      key,
      scope: "collaboration",
      expires: Date.now() + 60000,
      desktopToken: "d",
      mobileToken: "m",
    });
    await hello();
    const approval = remote.approveRemote(true);
    await saving.promise;
    await boundary.listeners.get("remote-relay")!({ payload: { type: "peer_disconnected" } });
    saved.resolve();
    await approval;
    expect(remote.useRemote.getState()).toMatchObject({
      approved: false,
      config: { trusted: true },
    });
    await hello();
    await vi.advanceTimersByTimeAsync(750);
    expect(remote.useRemote.getState().approved).toBe(true);
    boundary.call.mockClear();
    const sessions: unknown[] = [];
    boundary.changed({ sessions, roles: ["new role"] }, { sessions, roles: [] });
    await vi.advanceTimersByTimeAsync(750);
    expect(boundary.call).not.toHaveBeenCalled();
  } finally {
    remote.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test("the production host negotiates snapshot receipts and fences them across peer replacement", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubEnv("VITE_LUMO_API", "http://127.0.0.1:4545");
  boundary.call.mockReset().mockResolvedValue(null);
  useRemoteAccess.setState({ access: { id: "test-access", accepting: true } });
  const remote = createRemote("mobile");
  const config = {
    server: "http://127.0.0.1:4545",
    room: "snapshot-delivery",
    desktopToken: "d",
    mobileToken: "m",
    key: encode64(crypto.getRandomValues(new Uint8Array(32))),
    expires: 0,
    trusted: true,
  };
  const receive = (value: object) =>
    boundary.listeners.get("remote-relay")!({
      payload: {
        type: "packet",
        payload: encryptPacket(config.key, config.room, value as any, (n) =>
          crypto.getRandomValues(new Uint8Array(n)),
        ),
      },
    });
  const snapshots = () =>
    boundary.call.mock.calls
      .filter(([name]) => name === "remote_send")
      .map(
        ([, args]) =>
          decryptPacket(config.key, config.room, args.packet) as {
            type: string;
            receiptId: string;
          },
      )
      .filter((packet) => packet.type === "snapshot");
  try {
    await remote.initRemote();
    await remote.remoteStart(config);
    await receive({ type: "hello", capabilities: ["snapshot_ack"] });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(1);
    expect(snapshots()[0].receiptId).toBe("1");
    boundary.diagnostic.mockClear();
    await boundary.listeners.get("remote-relay")!({
      payload: { type: "ready", receivedAt: Date.now() - 1200 },
    });
    expect(boundary.diagnostic).toHaveBeenCalledExactlyOnceWith(
      "native_ok",
      "remote_event_delivery",
      1200,
    );
    await boundary.listeners.get("remote-relay")!({
      payload: { type: "ready", receivedAt: Date.now() },
    });
    expect(boundary.diagnostic).toHaveBeenCalledTimes(1);
    await receive({
      type: "request",
      id: "private-request",
      method: "message_history",
      args: { sessionId: "private-session", before: "private-message" },
    });
    expect(boundary.diagnostic).toHaveBeenLastCalledWith(
      "native_error",
      "remote_read_prepare",
      expect.any(Number),
    );
    expect(JSON.stringify(boundary.diagnostic.mock.calls)).not.toContain("private");
    for (let n = 0; n < 100; n++) boundary.changed();
    await vi.advanceTimersByTimeAsync(5000);
    expect(snapshots()).toHaveLength(1);
    await receive({ type: "snapshot_ack", id: "unrelated" });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(1);
    await receive({ type: "snapshot_ack", id: "1" });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(2);
    await boundary.listeners.get("remote-relay")!({ payload: { type: "peer_disconnected" } });
    await receive({ type: "hello", capabilities: ["snapshot_ack"] });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(3);
    boundary.changed();
    await receive({ type: "snapshot_ack", id: "2" });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(3);
    await receive({ type: "snapshot_ack", id: snapshots()[2].receiptId });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(4);

    // Toggling collaboration on the same socket must retire the previous
    // receipt while still waiting for the next one before streaming changes.
    useRemoteAccess.setState({ access: null });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(5);
    useRemoteAccess.setState({ access: { id: "reopened", accepting: true } });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(6);
    const latest = snapshots()[5].receiptId;
    expect(latest).toMatch(/^\d+$/);
    boundary.changed();
    await receive({ type: "snapshot_ack", id: snapshots()[3].receiptId });
    await vi.advanceTimersByTimeAsync(1500);
    expect(snapshots()).toHaveLength(6);
    await receive({ type: "snapshot_ack", id: latest });
    await vi.advanceTimersByTimeAsync(750);
    expect(snapshots()).toHaveLength(7);
  } finally {
    remote.dispose();
    useRemoteAccess.setState({ access: null });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
