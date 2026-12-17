import { expect, test, vi } from "vitest";
import { decryptPacket, encode64, encryptPacket, pairingLink } from "@lumo/protocol";
import {
  DeviceChannel,
  emptySnapshot,
  isRecoverableConnectionError,
  RemoteConnectionError,
  type DeviceSocket,
} from "@lumo/protocol/device-channel";

function harness() {
  const room = "eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee";
  const key = encode64(new Uint8Array(32));
  const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  const link = pairingLink("http://127.0.0.1:4545", room, "a".repeat(32), key);
  const sockets: DeviceSocket[] = [];
  const sent: { socket: DeviceSocket; body: any }[] = [];
  const options: { onSend?: (body: any) => void } = {};
  const channel = new DeviceChannel(
    {
      name: "Recovery QA",
      randomBytes,
      uuid: () => crypto.randomUUID(),
      storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
      createSocket() {
        const socket: DeviceSocket = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          close: vi.fn(),
          send(raw) {
            const envelope = JSON.parse(raw);
            if (envelope.type !== "packet") return;
            const body = decryptPacket(key, room, envelope.payload);
            options.onSend?.(body);
            sent.push({ socket, body });
          },
        };
        sockets.push(socket);
        return socket;
      },
    },
    false,
  );
  const packet = (socket: DeviceSocket, body: any) =>
    socket.onmessage?.({
      data: JSON.stringify({
        type: "packet",
        payload: encryptPacket(key, room, body, randomBytes),
      }),
    } as MessageEvent);
  const ready = (socket: DeviceSocket) => {
    socket.onopen?.({} as Event);
    packet(socket, { type: "snapshot", result: { ...emptySnapshot } });
  };
  const connect = async () => {
    await channel.connect(link);
    ready(sockets.at(-1)!);
    return sockets.at(-1)!;
  };
  const close = (socket: DeviceSocket) =>
    socket.onclose?.({ code: 1006, reason: "network handover" } as CloseEvent);
  const reconnect = async () => {
    await vi.advanceTimersByTimeAsync(1050);
    const socket = sockets.at(-1)!;
    ready(socket);
    await vi.advanceTimersByTimeAsync(0);
    return socket;
  };
  const requests = (method: string) => sent.filter(({ body }) => body.method === method);
  return {
    channel,
    sockets,
    sent,
    options,
    link,
    packet,
    ready,
    connect,
    close,
    reconnect,
    requests,
  };
}

test("a history read whose response was lost waits for reconnect and sends one fresh read", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const old = await h.connect();
    const read = h.channel.request("message_history", { sessionId: "a", before: "message-2" });
    const original = h.requests("message_history")[0].body;
    const epoch = h.channel.state.connectionEpoch!;
    h.close(old);
    const socket = await h.reconnect();
    expect(h.channel.state.connectionEpoch).toBeGreaterThan(epoch);
    const retried = h.requests("message_history");
    expect(retried).toHaveLength(2);
    expect(retried[1].socket).toBe(socket);
    expect(retried[1].body.id).not.toBe(original.id);
    h.packet(old, { type: "response", id: original.id, result: "stale" });
    h.packet(socket, { type: "response", id: retried[1].body.id, result: "current history" });
    await expect(read).resolves.toBe("current history");
    expect(h.channel.pending.size).toBe(0);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test.each([
  ["send_message", { text: "one task" }],
  ["native_run", { text: "one task" }],
  ["respond_approval", { allow: true }],
  ["manage_queue", { action: "edit", text: "updated" }],
  ["manage_queue", { action: "lease", editing: true }],
  ["view_session", { sessionId: "old-conversation" }],
  ["snapshot", { sessionId: "old-conversation" }],
])("%s is not replayed across a disconnect (%j)", async (method, args) => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const old = await h.connect();
    const operation = h.channel.request(method, args);
    const rejection = expect(operation).rejects.toMatchObject({ code: "disconnected" });
    h.close(old);
    await rejection;
    await h.reconnect();
    expect(h.requests(method)).toHaveLength(1);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("a safe read retries at most once even if the new connection also breaks", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const old = await h.connect();
    const read = h.channel.request("manage_queue", { action: "read", messageId: "queued" });
    const rejection = expect(read).rejects.toMatchObject({ code: "disconnected" });
    h.close(old);
    const second = await h.reconnect();
    h.close(second);
    await rejection;
    await h.reconnect();
    expect(h.requests("manage_queue")).toHaveLength(2);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("reconnect waiting obeys the original request deadline and removes its listener", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const socket = await h.connect();
    const listeners = h.channel.listeners.size;
    const read = h.channel.request("message_history", {}, 1500);
    const rejection = expect(read).rejects.toMatchObject({ code: "timeout" });
    await vi.advanceTimersByTimeAsync(1000);
    h.close(socket);
    await vi.advanceTimersByTimeAsync(500);
    await rejection;
    expect(h.requests("message_history")).toHaveLength(1);
    expect(h.channel.listeners.size).toBe(listeners);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("backgrounding cancels a waiting read and returning to foreground does not replay it", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const socket = await h.connect();
    const read = h.channel.request("message_history");
    const rejection = expect(read).rejects.toMatchObject({ code: "paused" });
    h.close(socket);
    await vi.advanceTimersByTimeAsync(0);
    h.channel.setActive(false);
    await rejection;
    h.channel.setActive(true);
    h.ready(h.sockets.at(-1)!);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.requests("message_history")).toHaveLength(1);
    expect(h.channel.listeners.size).toBe(0);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("a queued reconnect event arriving after the deadline cannot send a late read", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const socket = await h.connect();
    const read = h.channel.request("message_history", {}, 1000);
    const rejection = expect(read).rejects.toMatchObject({ code: "timeout" });
    h.close(socket);
    await vi.advanceTimersByTimeAsync(0);
    // Simulate a suspended JS runtime resuming with a connection event queued
    // before its expired timer callback gets a turn.
    vi.setSystemTime(Date.now() + 2000);
    h.channel.update({ status: "connected" });
    await rejection;
    expect(h.requests("message_history")).toHaveLength(1);
    expect(h.channel.listeners.size).toBe(0);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("authorization refusal remains visible and cannot replay a pending read", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const socket = await h.connect();
    const read = h.channel.request("message_history");
    const rejection = expect(read).rejects.toMatchObject({ code: "authorization" });
    h.packet(socket, { type: "consent", allowed: false });
    await rejection;
    expect(h.requests("message_history")).toHaveLength(1);
    expect(h.channel.state.authorization).toBe("revoked");
    expect(isRecoverableConnectionError(new RemoteConnectionError("authorization", "拒绝"))).toBe(
      false,
    );
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("a read waiting for reconnection cannot migrate to another pairing", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const socket = await h.connect();
    const read = h.channel.request("message_history");
    const rejection = expect(read).rejects.toMatchObject({ code: "device_switched" });
    h.close(socket);
    await vi.advanceTimersByTimeAsync(0);
    await h.channel.connect(
      pairingLink(
        "http://127.0.0.1:4545",
        "f".repeat(32),
        "a".repeat(32),
        encode64(new Uint8Array(32)),
      ),
    );
    await rejection;
    expect(h.requests("message_history")).toHaveLength(1);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("an explicit host error is preserved and is not treated as a recoverable connection fault", async () => {
  const h = harness();
  try {
    const socket = await h.connect();
    const read = h.channel.request("message_history");
    h.packet(socket, {
      type: "response",
      id: h.requests("message_history")[0].body.id,
      error: "没有读取该会话的权限",
    });
    await expect(read).rejects.toThrow("没有读取该会话的权限");
    expect(h.requests("message_history")).toHaveLength(1);
    expect(isRecoverableConnectionError(Error("桌面连接已断开"))).toBe(false);
    expect(isRecoverableConnectionError(new RemoteConnectionError("paused", "暂停"))).toBe(true);
  } finally {
    await h.channel.forget();
  }
});

test("snapshot acknowledgements are negotiated and sent only after the snapshot is applied", async () => {
  const h = harness();
  try {
    const socket = await h.connect();
    socket.onmessage?.({ data: JSON.stringify({ type: "ready" }) } as MessageEvent);
    expect(h.sent.find(({ body }) => body.type === "hello")?.body.capabilities).toContain(
      "snapshot_ack",
    );
    const applied: number[] = [];
    h.options.onSend = (body) => {
      if (body.type === "snapshot_ack") applied.push(h.channel.state.snapshot.updated);
    };
    h.packet(socket, {
      type: "snapshot",
      receiptId: "snapshot-1",
      result: { ...emptySnapshot, updated: 42 },
    });
    expect(applied).toEqual([42]);
    expect(
      h.sent.filter(({ body }) => body.type === "snapshot_ack").map(({ body }) => body.id),
    ).toEqual(["snapshot-1"]);
  } finally {
    await h.channel.forget();
  }
});

test("an acknowledgement send failure preserves the applied snapshot while recovering", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    const socket = await h.connect();
    h.options.onSend = (body) => {
      if (body.type === "snapshot_ack") throw Error("socket closed during acknowledgement");
    };
    h.packet(socket, {
      type: "snapshot",
      receiptId: "snapshot-2",
      result: { ...emptySnapshot, updated: 99 },
    });
    expect(h.channel.state.snapshot.updated).toBe(99);
    expect(h.channel.state.status).toBe("offline");
    expect(socket.close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1050);
    expect(h.sockets).toHaveLength(2);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});
