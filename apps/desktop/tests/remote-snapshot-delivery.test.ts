import { expect, test, vi } from "vitest";
import { decryptPacket, encryptPacket, encode64 } from "@lumo/protocol";

const boundary = vi.hoisted(() => ({
  call: vi.fn(),
  diagnostic: vi.fn(),
  listener: undefined as any,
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
  listen: vi.fn(async (_name, listener) => {
    boundary.listener = listener;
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

test("the production host negotiates snapshot receipts and fences them across peer replacement", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubEnv("VITE_LUMO_API", "http://127.0.0.1:4545");
  boundary.call.mockResolvedValue(null);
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
    boundary.listener({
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
    await boundary.listener({ payload: { type: "ready", receivedAt: Date.now() - 1200 } });
    expect(boundary.diagnostic).toHaveBeenCalledExactlyOnceWith(
      "native_ok",
      "remote_event_delivery",
      1200,
    );
    await boundary.listener({ payload: { type: "ready", receivedAt: Date.now() } });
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
    await boundary.listener({ payload: { type: "peer_disconnected" } });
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
  } finally {
    await remote.remoteSuspend();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
