import { expect, test, vi } from "vitest";
import { encode64, decryptPacket, encryptPacket, pairingLink } from "@lumo/protocol";
import { DeviceChannel, emptySnapshot, type DeviceSocket } from "@lumo/protocol/device-channel";

test("a single delayed probe is tolerated, but a responsive relay cannot mask a stalled desktop", async () => {
  vi.useFakeTimers();
  const server = "http://127.0.0.1:4545";
  const room = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const key = encode64(new Uint8Array(32));
  const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  const sockets: DeviceSocket[] = [];
  const methods: string[] = [];
  const channel = new DeviceChannel(
    {
      randomBytes,
      uuid: () => crypto.randomUUID(),
      name: "Phone",
      storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
      createSocket() {
        const socket: DeviceSocket = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(raw) {
            const data = JSON.parse(raw);
            if (data.type === "ping") deliver(socket, { type: "pong" });
            if (data.type === "packet") {
              const body = decryptPacket(key, room, data.payload) as { method?: string };
              if (body.method) methods.push(body.method);
            }
          },
          close: vi.fn(),
        };
        sockets.push(socket);
        return socket;
      },
    },
    false,
  );
  function deliver(socket: DeviceSocket, value: object) {
    socket.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  }
  try {
    const link = pairingLink(server, room, "a".repeat(32), key);
    await channel.connect(link);
    const [socket] = sockets;
    socket.onopen?.({} as Event);
    deliver(socket, {
      type: "packet",
      payload: encryptPacket(
        key,
        room,
        {
          type: "snapshot",
          result: { ...emptySnapshot, capabilities: ["desktop_ping"] },
        },
        randomBytes,
      ),
    });
    expect(channel.state.status).toBe("connected");
    const pending = channel.request("send_message", { text: "保留的草稿" }, 60_000);
    const rejected = expect(pending).rejects.toThrow("重连");
    await vi.advanceTimersByTimeAsync(28_000);
    expect(channel.state.status).toBe("connected");
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    await rejected;
    expect(methods).toEqual(["send_message", "desktop_ping", "desktop_ping"]);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(channel.state.status).toBe("offline");
    // The first reconnect waits 750ms plus up to 300ms of jitter.
    await vi.advanceTimersByTimeAsync(1_050);
    expect(sockets).toHaveLength(2);
    expect(channel.state.status).toBe("connecting");
  } finally {
    await channel.forget();
    vi.useRealTimers();
  }
});

function recoveryHarness() {
  const room = "cccccccc-cccc-4ccc-cccc-cccccccccccc";
  const key = encode64(new Uint8Array(32));
  const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  const sockets: DeviceSocket[] = [];
  const methods: string[] = [];
  const deliver = (socket: DeviceSocket, value: object) =>
    socket.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  const packet = (socket: DeviceSocket, value: object) =>
    deliver(socket, {
      type: "packet",
      payload: encryptPacket(key, room, value as any, randomBytes),
    });
  const channel = new DeviceChannel(
    {
      randomBytes,
      uuid: () => crypto.randomUUID(),
      name: "Controller",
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
            const value = JSON.parse(raw);
            if (value.type === "ping") deliver(socket, { type: "pong" });
            if (value.type === "packet") {
              const body = decryptPacket(key, room, value.payload) as { method?: string };
              if (body.method) methods.push(body.method);
            }
          },
        };
        sockets.push(socket);
        return socket;
      },
    },
    false,
  );
  const connect = async () => {
    await channel.connect(pairingLink("http://127.0.0.1:4545", room, "a".repeat(32), key));
    const socket = sockets.at(-1)!;
    socket.onopen?.({} as Event);
    packet(socket, {
      type: "snapshot",
      result: { ...emptySnapshot, capabilities: ["desktop_ping"] },
    });
    return socket;
  };
  return { channel, sockets, methods, packet, connect };
}

test("authenticated host traffic keeps the channel healthy without redundant desktop probes", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect();
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      h.packet(socket, {
        type: "snapshot",
        result: { ...emptySnapshot, capabilities: ["desktop_ping"] },
      });
    }
    expect(h.channel.state.status).toBe("connected");
    expect(h.methods).toEqual([]);
    expect(socket.close).not.toHaveBeenCalled();
    expect(h.sockets).toHaveLength(1);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("peer activity received during a delayed probe prevents false recovery", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.methods).toEqual(["desktop_ping"]);
    await vi.advanceTimersByTimeAsync(4_000);
    h.packet(socket, {
      type: "snapshot",
      result: { ...emptySnapshot, capabilities: ["desktop_ping"] },
    });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(h.channel.state.status).toBe("connected");
    expect(socket.close).not.toHaveBeenCalled();
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("foreground recovery replaces a suspended socket even before its close callback arrives", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const old = await h.connect();
    h.channel.setActive(false);
    h.channel.setActive(true);
    await Promise.resolve();
    expect(h.sockets).toHaveLength(2);
    old.onclose?.({ code: 1006, reason: "late close" } as CloseEvent);
    expect(h.channel.socket).toBe(h.sockets[1]);
    expect(h.channel.state.status).toBe("connecting");
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test.each(["rate limit", "relay backpressure", "authentication timeout"])(
  "temporary relay policy closure (%s) reconnects without revoking pairing",
  async (reason) => {
    vi.useFakeTimers();
    const h = recoveryHarness();
    try {
      const socket = await h.connect();
      socket.onclose?.({ code: 1008, reason } as CloseEvent);
      expect(h.channel.state.authorization).toBe("authorized");
      await vi.advanceTimersByTimeAsync(1050);
      expect(h.sockets).toHaveLength(2);
    } finally {
      await h.channel.forget();
      vi.useRealTimers();
    }
  },
);

test.each(["invalid message", "invalid pairing", "invitation expired"])(
  "permanent relay policy closure (%s) clears private data and stops reconnecting",
  async (reason) => {
    vi.useFakeTimers();
    const h = recoveryHarness();
    try {
      const socket = await h.connect();
      socket.onclose?.({ code: 1008, reason } as CloseEvent);
      h.packet(socket, { type: "snapshot", result: { ...emptySnapshot, updated: 9 } });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.channel.state.authorization).toBe("revoked");
      expect(h.channel.state.snapshot).toEqual(emptySnapshot);
      expect(h.channel.state.status).toBe("offline");
      expect(h.sockets).toHaveLength(1);
    } finally {
      await h.channel.forget();
      vi.useRealTimers();
    }
  },
);

test("revoked channel rejects pending reads and ignores packets queued before socket close", async () => {
  vi.useFakeTimers();
  const room = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
    key = encode64(new Uint8Array(32));
  const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  let requestId = "";
  const socket: DeviceSocket = {
    readyState: 1,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    close: vi.fn(),
    send(raw) {
      const data = JSON.parse(raw);
      if (data.type === "packet") {
        const body = decryptPacket(key, room, data.payload) as { id?: string; method?: string };
        if (body.method === "snapshot") requestId = body.id!;
      }
    },
  };
  const channel = new DeviceChannel(
    {
      randomBytes,
      uuid: () => crypto.randomUUID(),
      name: "Controller",
      createSocket: () => socket,
      storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
    },
    false,
  );
  const deliver = (value: object) =>
    socket.onmessage?.({
      data: JSON.stringify({
        type: "packet",
        payload: encryptPacket(key, room, value as any, randomBytes),
      }),
    } as MessageEvent);
  try {
    await channel.connect(pairingLink("http://127.0.0.1:4545", room, "a".repeat(32), key));
    socket.onopen?.({} as Event);
    deliver({ type: "snapshot", result: { ...emptySnapshot, updated: 1 } });
    const pending = channel.request("snapshot");
    const rejected = expect(pending).rejects.toThrow("授权已失效");
    deliver({ type: "consent", allowed: false });
    await rejected;
    const stale = { ...emptySnapshot, updated: 9, sessions: [{ id: "private", messages: [] }] };
    deliver({ type: "response", id: requestId, result: stale });
    deliver({ type: "snapshot", result: stale });
    expect(channel.state.authorization).toBe("revoked");
    expect(channel.state.status).toBe("offline");
    expect(channel.state.snapshot).toEqual(emptySnapshot);
    expect(socket.close).toHaveBeenCalled();
  } finally {
    await channel.forget();
    vi.useRealTimers();
  }
});
