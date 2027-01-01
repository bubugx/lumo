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
  const packets: { type: string; id?: string; method?: string }[] = [];
  const deliver = (socket: DeviceSocket, value: object) =>
    socket.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  const seal = (value: object) => ({
    type: "packet",
    payload: encryptPacket(key, room, value as any, randomBytes),
  });
  const packet = (socket: DeviceSocket, value: object) => deliver(socket, seal(value));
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
              const body = decryptPacket(key, room, value.payload) as {
                type: string;
                id?: string;
                method?: string;
              };
              packets.push(body);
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
  const connect = async (authenticate = true) => {
    await channel.connect(pairingLink("http://127.0.0.1:4545", room, "a".repeat(32), key));
    const socket = sockets.at(-1)!;
    socket.onopen?.({} as Event);
    if (authenticate)
      packet(socket, {
        type: "snapshot",
        result: { ...emptySnapshot, capabilities: ["desktop_ping"] },
      });
    return socket;
  };
  return { channel, sockets, methods, packets, packet, seal, deliver, connect };
}

test("restricted consent erases the previous projection and invalidates outstanding requests", async () => {
  const h = recoveryHarness();
  try {
    const socket = await h.connect();
    const previous = { ...emptySnapshot, workspaces: [{ id: "private", name: "Private" }] };
    h.packet(socket, { type: "snapshot", result: previous });
    expect(h.channel.state.snapshot.workspaces).toEqual(previous.workspaces);
    const read = h.channel.request("message_history", { sessionId: "private" });
    const rejected = expect(read).rejects.toThrow("权限已变化");
    const id = h.packets.at(-1)?.id;
    h.packet(socket, { type: "consent", allowed: true, scope: "approval" });
    h.packet(socket, { type: "response", id, result: previous });
    h.packet(socket, { type: "snapshot", result: previous });
    await rejected;
    expect(h.channel.state.snapshot).toMatchObject({
      workspaces: [],
      sessions: [],
      capabilities: ["approval_only_v1"],
    });
    expect(h.methods).toEqual(["message_history"]);
    h.channel.disconnect();
    expect(h.channel.state.snapshot).toBe(emptySnapshot);
  } finally {
    await h.channel.forget();
  }
});

test("screen consent clears collaboration data and a downgrade cancels pending desktop input", async () => {
  const h = recoveryHarness();
  try {
    const socket = await h.connect();
    h.packet(socket, {
      type: "snapshot",
      result: { ...emptySnapshot, workspaces: [{ id: "private", name: "Private" }] },
    });
    const consent = { type: "consent", allowed: true, scope: "screen" };
    h.packet(socket, consent);
    const epoch = h.channel.state.connectionEpoch;
    expect(h.channel.state.snapshot).toEqual({
      ...emptySnapshot,
      capabilities: ["approval_only_v1", "remote_screen_v1"],
    });
    h.packet(socket, consent);
    expect(h.channel.state.connectionEpoch).toBe(epoch);
    const action = h.channel.request("remote_screen_input", { id: "viewer" });
    const rejected = expect(action).rejects.toThrow("权限已变化");
    h.packet(socket, { type: "consent", allowed: true, scope: "approval" });
    await rejected;
    expect(h.channel.state.connectionEpoch).not.toBe(epoch);
    expect(h.channel.state.snapshot.capabilities).toEqual(["approval_only_v1"]);
    expect(h.methods).toEqual(["remote_screen_input"]);
  } finally {
    await h.channel.forget();
  }
});

test("switching collaboration retains the active desktop request and clears private workspace data", async () => {
  const h = recoveryHarness();
  try {
    const socket = await h.connect(false);
    const consent = (scope: string) => h.packet(socket, { type: "consent", allowed: true, scope });
    consent("screen");
    const epoch = h.channel.state.connectionEpoch;
    const frame = h.channel.request("remote_screen_frame", { id: "viewer" });
    const frameId = h.packets.at(-1)?.id;
    consent("collaboration_screen");
    expect(h.channel.state.connectionEpoch).toBe(epoch);
    const privateSnapshot = {
      ...emptySnapshot,
      workspaces: [{ id: "private", name: "Private" }],
      capabilities: ["remote_screen_v1"],
    };
    h.packet(socket, { type: "snapshot", result: privateSnapshot });
    expect(h.channel.state.snapshot.workspaces).toEqual(privateSnapshot.workspaces);
    const read = h.channel.request("message_history", { sessionId: "private" });
    const rejected = expect(read).rejects.toThrow("权限已变化");
    consent("screen");
    h.packet(socket, { type: "snapshot", result: privateSnapshot });
    h.channel.update({ snapshot: privateSnapshot });
    await rejected;
    expect(h.channel.state.snapshot.workspaces).toEqual([]);
    expect(h.channel.state.snapshot.capabilities).toContain("remote_screen_v1");
    expect(h.channel.state.connectionEpoch).toBe(epoch);
    h.packet(socket, { type: "response", id: frameId, result: { id: "viewer" } });
    await expect(frame).resolves.toEqual({ id: "viewer" });
    expect(socket.close).not.toHaveBeenCalled();
  } finally {
    await h.channel.forget();
  }
});

test("granting or removing screen control leaves conversation state and pending reads intact", async () => {
  const h = recoveryHarness();
  try {
    const socket = await h.connect();
    const consent = (scope: string) => h.packet(socket, { type: "consent", allowed: true, scope });
    const epoch = h.channel.state.connectionEpoch;
    const snapshot = { ...emptySnapshot, workspaces: [{ id: "legacy", name: "Legacy workspace" }] };
    h.packet(socket, { type: "snapshot", result: snapshot });

    const read = h.channel.request("view_session", { sessionId: "legacy" });
    const id = h.packets.at(-1)?.id;
    consent("collaboration_screen");
    expect(h.channel.state.snapshot.workspaces).toEqual(snapshot.workspaces);
    expect(h.channel.state.snapshot.capabilities).toContain("remote_screen_v1");
    expect(h.channel.state.connectionEpoch).toBe(epoch);

    h.packet(socket, {
      type: "snapshot",
      result: {
        ...snapshot,
        capabilities: ["remote_screen_v1", "pairing-delegation", "assisted_screen_permission_v1"],
      },
    });
    const input = h.channel.request("remote_screen_input", { id: "viewer" });
    const inputRejected = expect(input).rejects.toThrow("权限已变化");
    const delegation = h.channel.request("pairing_assisted_screen_set", { enabled: true });
    const delegationRejected = expect(delegation).rejects.toThrow("权限已变化");
    consent("collaboration");
    await Promise.all([inputRejected, delegationRejected]);
    expect(h.channel.state.snapshot.workspaces).toEqual(snapshot.workspaces);
    expect(h.channel.state.snapshot.capabilities).not.toContain("remote_screen_v1");
    expect(h.channel.state.snapshot.capabilities).not.toContain("pairing-delegation");
    expect(h.channel.state.connectionEpoch).toBe(epoch);
    h.packet(socket, { type: "response", id, result: { sessionId: "legacy" } });
    await expect(read).resolves.toEqual({ sessionId: "legacy" });
  } finally {
    await h.channel.forget();
  }
});

test("screen reconnect clears stale capabilities and never replays a desktop gesture", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect(false);
    const consent = { type: "consent", allowed: true, scope: "screen" };
    h.packet(socket, consent);
    const epoch = h.channel.state.connectionEpoch;
    const action = h.channel.request("remote_screen_input", {
      id: "viewer",
      revision: "first",
      action: { kind: "click", x: 0.5, y: 0.5 },
    });
    const rejected = expect(action).rejects.toThrow("桌面连接已断开");
    socket.onclose?.({ code: 1006, reason: "" } as CloseEvent);
    await rejected;
    expect(h.channel.state.snapshot).toBe(emptySnapshot);
    expect(h.channel.state.connectionEpoch).not.toBe(epoch);
    await vi.advanceTimersByTimeAsync(1050);
    const next = h.sockets[1];
    next.onopen?.({} as Event);
    h.packet(socket, consent);
    expect(h.channel.state.snapshot).toBe(emptySnapshot);
    h.packet(next, consent);
    expect(h.channel.state.status).toBe("connected");
    expect(h.channel.state.snapshot.capabilities).toContain("remote_screen_v1");
    expect(h.methods).toEqual(["remote_screen_input"]);
    h.deliver(next, { type: "peer_disconnected" });
    expect(h.channel.state.snapshot).toBe(emptySnapshot);
    h.packet(next, consent);
    expect(h.channel.state.snapshot.capabilities).toContain("remote_screen_v1");
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test.each(["approval", "window"])(
  "%s controls clear stale approvals on network loss and probe a quiet desktop",
  async (scope) => {
    vi.useFakeTimers();
    const h = recoveryHarness();
    try {
      const socket = await h.connect();
      const paired = (peer: DeviceSocket) => {
        h.packet(peer, { type: "consent", scope, allowed: true });
        h.packet(peer, {
          type: "snapshot",
          result: {
            ...emptySnapshot,
            capabilities: ["approval_only_v1"],
            sessions: [{ id: "pending" }],
          },
        });
        expect(h.channel.state.snapshot.sessions).toHaveLength(1);
      };
      paired(socket);
      socket.onclose?.({ code: 1006, reason: "" } as CloseEvent);
      expect(h.channel.state.snapshot).toBe(emptySnapshot);
      await vi.advanceTimersByTimeAsync(1050);
      const next = h.sockets.at(-1)!;
      next.onopen?.({} as Event);
      paired(next);
      await vi.advanceTimersByTimeAsync(48_000);
      expect(h.methods).toEqual(["desktop_ping", "desktop_ping"]);
      expect(h.channel.state.status).toBe("offline");
      expect(h.channel.state.snapshot).toBe(emptySnapshot);
    } finally {
      await h.channel.forget();
      vi.useRealTimers();
    }
  },
);

test("manual disconnect closes the socket and suppresses retries and foreground reconnection", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect();
    const pending = h.channel.request("snapshot");
    const rejected = expect(pending).rejects.toThrow("本次连接已断开");
    h.channel.disconnect();
    await rejected;
    expect(socket.close).toHaveBeenCalledOnce();
    expect(h.channel.state.status).toBe("offline");
    expect(h.channel.state.pairing).toBeDefined();

    h.channel.setActive(false);
    h.channel.setActive(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.sockets).toHaveLength(1);
    await h.channel.connect();
    expect(h.sockets).toHaveLength(2);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("an open relay that responds to pings but never authenticates is replaced", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect(false);
    await vi.advanceTimersByTimeAsync(14_000);
    h.deliver(socket, { type: "pong" });
    expect(h.channel.state.status).toBe("connecting");
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(h.channel.state.status).toBe("offline");
    await vi.advanceTimersByTimeAsync(1050);
    expect(h.sockets).toHaveLength(2);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("waiting for an offline desktop retries a lost hello without churning the relay socket", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect(false);
    h.deliver(socket, { type: "ready" });
    expect(h.packets.filter((packet) => packet.type === "hello")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(h.packets.filter((packet) => packet.type === "hello")).toHaveLength(3);
    expect(socket.close).not.toHaveBeenCalled();
    expect(h.sockets).toHaveLength(1);
    expect(h.channel.state.status).toBe("waiting");
    h.packet(socket, { type: "consent", allowed: true });
    expect(h.channel.state.status).toBe("connected");
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("a duplicate ready notice preserves authenticated status and an in-flight request", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect();
    const pending = h.channel.request("native_tasks");
    const request = h.packets.find((packet) => packet.method === "native_tasks")!;
    h.deliver(socket, { type: "ready" });
    expect(h.channel.state.status).toBe("connected");
    h.packet(socket, { type: "response", id: request.id, result: ["original receipt"] });
    await expect(pending).resolves.toEqual(["original receipt"]);
    expect(socket.close).not.toHaveBeenCalled();
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("task capabilities can arrive before the workspace and are scoped to the current peer", async () => {
  const h = recoveryHarness();
  try {
    const socket = await h.connect(false);
    h.packet(socket, { type: "consent", allowed: true });
    expect(h.channel.state.status).toBe("connected");
    expect(h.channel.state.snapshotReady).toBe(false);
    expect(h.channel.state.taskCenterBootstrap).toBeUndefined();
    const taskCenterBootstrap = { teamsEnabled: true, teamVersion: 7 };
    h.packet(socket, { type: "consent", allowed: true, taskCenterBootstrap });
    expect(h.channel.state.taskCenterBootstrap).toEqual(taskCenterBootstrap);
    expect(h.channel.state.snapshot).toBe(emptySnapshot);
    const read = h.channel.request("task_inbox_list");
    h.packet(socket, { type: "response", id: h.packets.at(-1)?.id, result: { items: [] } });
    await expect(read).resolves.toEqual({ items: [] });

    h.deliver(socket, { type: "peer_disconnected" });
    h.packet(socket, { type: "consent", allowed: true });
    expect(h.channel.state.taskCenterBootstrap).toBeUndefined();
    expect(h.channel.state.snapshotReady).toBe(false);
    h.packet(socket, {
      type: "snapshot",
      result: { ...emptySnapshot, updated: 1, capabilities: ["task_center"] },
    });
    expect(h.channel.state.snapshotReady).toBe(true);
    h.deliver(socket, { type: "peer_disconnected" });
    expect(h.channel.state.snapshotReady).toBe(false);
    expect(h.channel.state.snapshot.capabilities).toContain("task_center");
  } finally {
    await h.channel.forget();
  }
});

test("a present peer that missed the first hello receives an early retry", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect(false);
    h.deliver(socket, { type: "peer_connected" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.packets.filter((packet) => packet.type === "hello")).toHaveLength(2);
    h.packet(socket, { type: "consent", allowed: true });
    h.packet(socket, { type: "snapshot", result: emptySnapshot });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.packets.filter((packet) => packet.type === "hello")).toHaveLength(2);
    expect(socket.close).not.toHaveBeenCalled();
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("a busy channel retains replay protection for the entire authenticated timestamp window", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  const now = Date.now();
  try {
    const socket = await h.connect();
    vi.setSystemTime(now + 120_000);
    const future = h.seal({ type: "snapshot", result: { ...emptySnapshot, updated: 1 } });
    vi.setSystemTime(now);
    h.deliver(socket, future);
    for (let index = 2; index <= 4200; index++)
      h.packet(socket, { type: "snapshot", result: { ...emptySnapshot, updated: index } });
    h.deliver(socket, future);
    expect(h.channel.state.snapshot.updated).toBe(4200);
    // A timestamp accepted at the future skew limit remains valid for four
    // minutes after receipt, so receipt+two-minutes would prune too early.
    vi.setSystemTime(now + 180_000);
    h.packet(socket, { type: "snapshot", result: { ...emptySnapshot, updated: 9000 } });
    h.deliver(socket, future);
    expect(h.channel.state.snapshot.updated).toBe(9000);
    expect(socket.close).not.toHaveBeenCalled();
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("a long-lived connection expires old nonces instead of disconnecting at a cumulative packet limit", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  const now = Date.now();
  try {
    const socket = await h.connect();
    for (let index = 1; index <= 9000; index++) {
      vi.setSystemTime(now + index * 50);
      h.packet(socket, { type: "snapshot", result: { ...emptySnapshot, updated: index } });
    }
    expect(h.channel.state.snapshot.updated).toBe(9000);
    expect(h.channel.state.status).toBe("connected");
    expect(socket.close).not.toHaveBeenCalled();
    expect(h.sockets).toHaveLength(1);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

function pendingPairingHarness() {
  let finishWrite!: () => void;
  let markWriteStarted!: () => void;
  const writeStarted = new Promise<void>((resolve) => {
    markWriteStarted = resolve;
  });
  let stored: string | null = null;
  const writes: string[] = [];
  const sockets: DeviceSocket[] = [];
  const channel = new DeviceChannel({
    name: "Controller",
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
    uuid: () => crypto.randomUUID(),
    storage: {
      getItem: async () => stored,
      setItem: async (_key, value) => {
        writes.push("write");
        await new Promise<void>((resolve) => {
          finishWrite = resolve;
          markWriteStarted();
        });
        stored = value;
      },
      removeItem: async () => {
        writes.push("remove");
        stored = null;
      },
    },
    createSocket: () => {
      const socket: DeviceSocket = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: vi.fn(),
        close: vi.fn(),
      };
      sockets.push(socket);
      return socket;
    },
  });
  const link = pairingLink(
    "http://127.0.0.1:4545",
    "d".repeat(32),
    "a".repeat(32),
    encode64(new Uint8Array(32)),
  );
  return {
    channel,
    sockets,
    writes,
    link,
    writeStarted,
    finish: () => finishWrite(),
    stored: () => stored,
  };
}

test("backgrounding during a pending pairing write prevents its late socket from opening", async () => {
  vi.useFakeTimers();
  const h = pendingPairingHarness();
  try {
    const connecting = h.channel.connect(h.link);
    await h.writeStarted;
    h.channel.setActive(false);
    h.finish();
    await connecting;
    expect(h.sockets).toHaveLength(0);
    expect(h.channel.state.status).toBe("offline");
    h.channel.setActive(true);
    expect(h.sockets).toHaveLength(1);
    expect(h.channel.state.status).toBe("connecting");
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

test("forget waits behind an earlier pairing write and cannot revive the forgotten connection", async () => {
  const h = pendingPairingHarness();
  try {
    const connecting = h.channel.connect(h.link);
    await h.writeStarted;
    const forgetting = h.channel.forget();
    expect(h.channel.state.pairing).toBeUndefined();
    h.finish();
    await Promise.all([connecting, forgetting]);
    expect(h.sockets).toHaveLength(0);
    expect(h.writes).toEqual(["write", "remove"]);
    expect(h.stored()).toBeNull();
  } finally {
    await h.channel.forget();
  }
});

test("an opening socket whose close event is lost still schedules a new connection", async () => {
  vi.useFakeTimers();
  const h = pendingPairingHarness();
  try {
    const connecting = h.channel.connect(h.link);
    await h.writeStarted;
    h.finish();
    await connecting;
    expect(h.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.sockets[0].close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1050);
    expect(h.sockets).toHaveLength(2);
  } finally {
    await h.channel.forget();
    vi.useRealTimers();
  }
});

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

test("screen timeouts probe the computer early and recover only after two unanswered probes", async () => {
  vi.useFakeTimers();
  const h = recoveryHarness();
  try {
    const socket = await h.connect();
    const frame = () =>
      expect(h.channel.request("remote_screen_frame", { id: "desktop" }, 8000)).rejects.toThrow(
        "超时",
      );
    const first = frame();
    await vi.advanceTimersByTimeAsync(8000);
    await first;
    expect(h.methods).toEqual(["remote_screen_frame", "desktop_ping"]);
    await vi.advanceTimersByTimeAsync(8100);
    expect(h.channel.state.status).toBe("connected");
    expect(socket.close).not.toHaveBeenCalled();
    const second = frame();
    await vi.advanceTimersByTimeAsync(8000);
    await second;
    expect(h.methods).toEqual([
      "remote_screen_frame",
      "desktop_ping",
      "remote_screen_frame",
      "desktop_ping",
    ]);
    await vi.advanceTimersByTimeAsync(3900);
    expect(h.channel.state.status).toBe("offline");
    await vi.advanceTimersByTimeAsync(1050);
    expect(h.sockets).toHaveLength(2);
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
