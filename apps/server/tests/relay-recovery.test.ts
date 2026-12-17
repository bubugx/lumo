import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { createApp } from "../src/app.ts";
import { LocalRelayRouter, RedisRelayRouter, RelayUnavailableError } from "../src/relay-router.ts";

const deferred = <T>() => {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

/** Deterministic broker boundary; Lua cross-process routing is covered by distributed-relay. */
class BrokerConnection extends EventEmitter {
  isReady = false;
  isOpen = false;
  calls: { script: string; options: any }[] = [];
  evaluate: (script: string, options: any) => Promise<unknown> = async () => "";
  listener?: (text: string) => void;
  async connect() {
    this.isOpen = true;
    this.ready();
  }
  async subscribe(_channel: string, listener: (text: string) => void) {
    this.listener = listener;
  }
  async eval(script: string, options: any) {
    this.calls.push({ script, options });
    return this.evaluate(script, options);
  }
  async get(_key: string) {
    return null;
  }
  disconnect() {
    this.isReady = false;
    this.emit("reconnecting");
  }
  ready() {
    this.isReady = true;
    this.emit("ready");
  }
  destroy() {
    this.isReady = false;
    this.isOpen = false;
    this.emit("end");
  }
}

async function fixture() {
  const command = new BrokerConnection(),
    subscription = new BrokerConnection();
  const router = new RedisRelayRouter(command as any, subscription as any, "test:relay");
  await router.start();
  return { command, subscription, router };
}

test("broker reconnect resumes admission only after both transports recover and fences old handles", async () => {
  const { command, subscription, router } = await fixture();
  const closed: [number, string][] = [],
    packets: unknown[] = [];
  try {
    const old = await router.join(
      "room",
      "desktop",
      (packet) => packets.push(packet),
      (code, reason) => closed.push([code, reason]),
    );
    await old.activate();
    assert.equal(router.available, true);
    subscription.disconnect();
    assert.equal(router.available, false);
    assert.deepEqual(closed, [[1013, "relay unavailable"]]);
    assert.equal(router.endpoints.size, 0);
    await assert.rejects(
      () =>
        router.join(
          "room",
          "desktop",
          () => {},
          () => {},
        ),
      RelayUnavailableError,
    );
    command.disconnect();
    subscription.ready();
    assert.equal(router.available, false);
    command.ready();
    assert.equal(router.available, true);
    const current = await router.join(
      "room",
      "desktop",
      () => {},
      () => {},
    );
    await current.activate();
    const count = command.calls.length;
    await assert.rejects(
      () => old.send({ type: "packet", payload: "stale" }),
      RelayUnavailableError,
    );
    await old.leave();
    assert.equal(
      command.calls.length,
      count,
      "old transport must not publish or remove the replacement lease",
    );
    assert.equal(router.endpoints.size, 1);
    assert.deepEqual(packets, []);
  } finally {
    await router.shutdown();
  }
  subscription.ready();
  command.ready();
  assert.equal(router.available, false, "shutdown must not be undone by a late ready event");
});

test("broker loss during authentication cannot admit the late claim into a recovered transport", async () => {
  const { command, subscription, router } = await fixture();
  try {
    const claim = deferred<unknown>();
    command.evaluate = () => claim.promise;
    const pending = router.join(
      "room",
      "mobile",
      () => {},
      () => {},
    );
    const refused = assert.rejects(pending, RelayUnavailableError);
    subscription.disconnect();
    subscription.ready();
    claim.resolve("");
    await refused;
    assert.equal(router.endpoints.size, 0);
    assert.equal(router.available, true);
    command.evaluate = async () => "";
    const current = await router.join(
      "room",
      "mobile",
      () => {},
      () => {},
    );
    await current.activate();
    assert.equal(router.endpoints.size, 1);
  } finally {
    await router.shutdown();
  }
});

test("temporary broker command failure can recover without requiring a second socket ready event", async () => {
  const { command, router } = await fixture();
  try {
    const endpoint = await router.join(
      "room",
      "desktop",
      () => {},
      () => {},
    );
    await endpoint.activate();
    command.evaluate = async () => {
      throw Error("temporary broker command failure");
    };
    await assert.rejects(
      () => endpoint.send({ type: "packet", payload: "current request" }),
      RelayUnavailableError,
    );
    assert.equal(router.available, false);
    command.evaluate = async () => "";
    await router.refresh();
    assert.equal(router.available, true);
    const recovered = await router.join(
      "room",
      "desktop",
      () => {},
      () => {},
    );
    await recovered.activate();
    assert.equal(router.endpoints.size, 1);
  } finally {
    await router.shutdown();
  }
});

test("lease refresh is bounded to one pass and a stale failed pass cannot close recovered rooms", async () => {
  const { command, subscription, router } = await fixture();
  try {
    const endpoint = await router.join(
      "room",
      "desktop",
      () => {},
      () => {},
    );
    await endpoint.activate();
    const renewal = deferred<unknown>();
    command.evaluate = () => renewal.promise;
    const first = router.refresh();
    const calls = command.calls.length;
    await router.refresh();
    assert.equal(command.calls.length, calls);
    subscription.disconnect();
    subscription.ready();
    command.evaluate = async () => "";
    const current = await router.join(
      "room",
      "desktop",
      () => {},
      () => {},
    );
    await current.activate();
    renewal.reject(Error("late old broker failure"));
    await first;
    assert.equal(router.available, true);
    assert.equal(router.endpoints.size, 1);
  } finally {
    await router.shutdown();
  }
});

test("a silent broker command expires, replaces its transport, and does not leave refresh stuck", async (context) => {
  const { command, router } = await fixture();
  const closures: [number, string][] = [];
  try {
    const endpoint = await router.join(
      "room",
      "desktop",
      () => {},
      (code, reason) => closures.push([code, reason]),
    );
    await endpoint.activate();
    command.evaluate = () => new Promise(() => {});
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const refresh = router.refresh();
    context.mock.timers.tick(10000);
    await refresh;
    assert.deepEqual(closures, [[1013, "relay unavailable"]]);
    assert.equal(command.isReady, true, "the command transport was explicitly reconnected");
    assert.equal(router.available, true);
    command.evaluate = async () => 1;
    const recovered = await router.join(
      "room",
      "desktop",
      () => {},
      () => {},
    );
    await recovered.activate();
    await router.refresh();
    assert.equal(router.endpoints.size, 1);
  } finally {
    context.mock.timers.reset();
    await router.shutdown();
  }
});

const receive = (socket: WebSocket, type: string) =>
  new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", handler);
      reject(Error("missing " + type));
    }, 5000);
    const handler = (bytes: Buffer) => {
      const value = JSON.parse(bytes.toString());
      if (value.type === type) {
        clearTimeout(timer);
        socket.off("message", handler);
        resolve(value);
      }
    };
    socket.on("message", handler);
  });

test("an expired lease retries the original pairing while a different owner remains a terminal replacement", async () => {
  for (const operation of ["refresh", "send"] as const) {
    for (const [result, expected] of [
      [-1, [1013, "relay lease expired"]],
      [0, [4001, "replaced"]],
    ] as const) {
      const { command, router } = await fixture();
      const closures: [number, string][] = [];
      try {
        const endpoint = await router.join(
          "room",
          "desktop",
          () => {},
          (code, reason) => closures.push([code, reason]),
        );
        await endpoint.activate();
        command.evaluate = async () => result;
        if (operation === "refresh") await router.refresh();
        else await endpoint.send({ type: "packet", payload: "current request" });
        assert.deepEqual(closures, [expected], operation);
      } finally {
        await router.shutdown();
      }
    }
  }
});
const closed = (socket: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) =>
    socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );
async function connect(
  base: string,
  pair: Record<string, string>,
  role: string,
  accept = true,
  observe?: (packet: any) => void,
) {
  const socket = new WebSocket(base + "/v1/relay");
  if (observe) socket.on("message", (data) => observe(JSON.parse(data.toString())));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  const result = accept ? receive(socket, "ready") : closed(socket);
  socket.send(JSON.stringify({ type: "auth", role, room: pair.room, token: pair[role + "Token"] }));
  await result;
  return socket;
}

test("temporary router admission failure returns retryable 1013 and keeps the existing pairing usable", async () => {
  class RecoverableRouter extends LocalRelayRouter {
    unavailable = true;
    override async join(...args: Parameters<LocalRelayRouter["join"]>) {
      if (this.unavailable) throw new RelayUnavailableError();
      return super.join(...args);
    }
  }
  const directory = await mkdtemp(join(tmpdir(), "lumo-relay-recovery-"));
  const router = new RecoverableRouter();
  const app = await createApp({ database: join(directory, "test.sqlite"), relayRouter: router });
  const sockets: WebSocket[] = [];
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
    const socket = new WebSocket(base + "/v1/relay");
    sockets.push(socket);
    await new Promise<void>((resolve) => socket.once("open", () => resolve()));
    const failure = closed(socket);
    socket.send(
      JSON.stringify({ type: "auth", room: pair.room, role: "mobile", token: pair.mobileToken }),
    );
    assert.deepEqual(await failure, { code: 1013, reason: "relay unavailable" });
    router.unavailable = false;
    const recovered = await connect(base, pair, "mobile");
    sockets.push(recovered);
    const pong = receive(recovered, "pong");
    recovered.send(JSON.stringify({ type: "ping" }));
    await pong;
    assert.equal(recovered.readyState, WebSocket.OPEN);
  } finally {
    for (const socket of sockets) socket.terminate();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a stalled receiver has a bounded encrypted send backlog without disconnecting its sender", async () => {
  class ObservedRouter extends LocalRelayRouter {
    sent?: (packet: any) => void;
    override async join(...args: Parameters<LocalRelayRouter["join"]>) {
      const handle = await super.join(...args);
      return {
        ...handle,
        send: async (packet) => {
          await handle.send(packet);
          this.sent?.(packet);
        },
      };
    }
  }
  const directory = await mkdtemp(join(tmpdir(), "lumo-relay-slow-consumer-"));
  const router = new ObservedRouter();
  const app = await createApp({ database: join(directory, "test.sqlite"), relayRouter: router });
  const sockets: WebSocket[] = [];
  let mobile: WebSocket | undefined;
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
    const desktop = await connect(base, pair, "desktop");
    sockets.push(desktop);
    mobile = await connect(base, pair, "mobile");
    sockets.push(mobile);
    const serverMobile = [...app.websocketServer.clients].at(-1)!;
    (mobile as any)._socket.pause();
    const ended = closed(mobile);
    // Only the opaque AEAD envelope is relevant to the relay. Avoid retaining
    // plaintext or depending on encryption throughput in this pressure test.
    const encoded = JSON.stringify({
      type: "packet",
      payload: { v: 1, nonce: "AAAAAAAAAAAAAAAA", data: "A".repeat(256 * 1024) },
    });
    let peak = 0;
    for (let index = 0; index < 256 && serverMobile.readyState === WebSocket.OPEN; index++) {
      desktop.send(encoded);
      // This pressure test synchronizes each write with a transport pong;
      // application pings have their own deliberately small abuse budget.
      const pong = new Promise<void>((resolve) => desktop.once("pong", () => resolve()));
      desktop.ping();
      await pong;
      peak = Math.max(peak, serverMobile.bufferedAmount);
    }
    assert.equal(serverMobile.readyState, WebSocket.CLOSING);
    assert(peak <= 8 * 1024 * 1024 + 128, `unexpected backlog ${peak}`);
    (mobile as any)._socket.resume();
    assert.deepEqual(await ended, { code: 1013, reason: "relay outbound backpressure" });
    assert.equal(desktop.readyState, WebSocket.OPEN);
    const processed = deferred<void>();
    router.sent = (packet) => {
      if (packet.payload.nonce === "BBBBBBBBBBBBBBBB") processed.resolve(undefined);
    };
    desktop.send(
      JSON.stringify({
        type: "packet",
        payload: { v: 1, nonce: "BBBBBBBBBBBBBBBB", data: "A".repeat(24) },
      }),
    );
    await processed.promise;
    router.sent = undefined;
    const online = receive(desktop, "peer_connected");
    const packets: any[] = [];
    const replacement = await connect(base, pair, "mobile", true, (packet) => {
      if (packet.type === "packet") packets.push(packet.payload);
    });
    sockets.push(replacement);
    await online;
    const forwarded = receive(replacement, "packet");
    const fresh = { v: 1, nonce: "CCCCCCCCCCCCCCCC", data: "A".repeat(24) };
    desktop.send(JSON.stringify({ type: "packet", payload: fresh }));
    await forwarded;
    assert.deepEqual(
      packets,
      [fresh],
      "a recovered receiver sees fresh synchronization, not old or offline encrypted packets",
    );
    assert.equal(replacement.readyState, WebSocket.OPEN);
  } finally {
    (mobile as any)?._socket.resume();
    for (const socket of sockets) socket.terminate();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Local relay replacement invalidates an in-flight peer before connected presence and keeps the new owner online", async () => {
  class ObservedRouter extends LocalRelayRouter {
    handles: Awaited<ReturnType<LocalRelayRouter["join"]>>[] = [];
    override async join(...args: Parameters<LocalRelayRouter["join"]>) {
      const handle = await super.join(...args);
      this.handles.push(handle);
      return handle;
    }
  }
  const router = new ObservedRouter();
  const directory = await mkdtemp(join(tmpdir(), "lumo-relay-replacement-"));
  const app = await createApp({ database: join(directory, "test.sqlite"), relayRouter: router });
  const sockets: WebSocket[] = [];
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
    const presence: string[] = [];
    let epoch = 0;
    const desktop = await connect(base, pair, "desktop", true, (packet) => {
      if (packet.type === "peer_disconnected") epoch++;
      if (["peer_connected", "peer_disconnected"].includes(packet.type)) presence.push(packet.type);
    });
    sockets.push(desktop);
    const initialPresence = receive(desktop, "peer_connected");
    const original = await connect(base, pair, "mobile");
    sockets.push(original);
    await initialPresence;
    const originalHandle = router.handles.at(-1)!;
    const inFlight = receive(desktop, "packet");
    original.send(
      JSON.stringify({
        type: "packet",
        payload: { v: 1, nonce: "AAAAAAAAAAAAAAAA", data: "A".repeat(24) },
      }),
    );
    await inFlight;
    const requestEpoch = epoch;
    presence.length = 0;
    const replaced = closed(original);
    const replacementPresence = receive(desktop, "peer_connected");
    const replacementMessages: string[] = [];
    const replacement = await connect(base, pair, "mobile", true, (packet) =>
      replacementMessages.push(packet.type),
    );
    sockets.push(replacement);
    assert.deepEqual(await replaced, { code: 4001, reason: "replaced" });
    await replacementPresence;
    assert.deepEqual(presence, ["peer_disconnected", "peer_connected"]);
    assert.equal(
      epoch,
      requestEpoch + 1,
      "the old in-flight receipt belongs to an invalidated peer epoch",
    );
    assert(!replacementMessages.includes("peer_disconnected"), "the new owner itself stays online");
    assert.equal(replacement.readyState, WebSocket.OPEN);

    // Late cleanup of the replaced socket cannot disconnect the replacement.
    await originalHandle.leave();
    const repeatedPresence = receive(desktop, "peer_connected");
    await router.handles.at(-1)!.activate();
    await repeatedPresence;
    assert.equal(presence.filter((type) => type === "peer_disconnected").length, 1);
    assert.equal(replacement.readyState, WebSocket.OPEN);
  } finally {
    for (const socket of sockets) socket.terminate();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  "Redis claim Lua notifies only the opposite existing owner during replacement",
  { skip: !process.env.LUMO_TEST_LUA_MODULE },
  async () => {
    const { command, router } = await fixture();
    try {
      await router.join(
        "room",
        "mobile",
        () => {},
        () => {},
      );
      const script = command.calls[0].script;
      const engine = (await import(process.env.LUMO_TEST_LUA_MODULE!)).default;
      const { lua, lauxlib, lualib, to_luastring } = engine;
      const state = lauxlib.luaL_newstate();
      lualib.luaL_openlibs(state);
      try {
        const harness = `
        local function check(previous,peer)
          local values={mine=previous,opposite=peer}
          local events={}
          KEYS={'mine','opposite'}
          ARGV={'replacement','45000','test-channel'}
          cjson={encode=function(value) return value end}
          redis={call=function(command,...)
            local args={...}
            if command=='GET' then return values[args[1]] end
            if command=='SET' then values[args[1]]=args[2];return 'OK' end
            if command=='PUBLISH' then assert(args[1]=='test-channel');events[#events+1]=args[2];return 1 end
            error('unexpected command '..command)
          end}
          local function claim() ${script} end
          assert(claim()==(peer or ''))
          assert(values.mine=='replacement')
          assert(values.opposite==peer)
          if previous then
            assert(events[1].owner==previous and events[1].close==4001)
            assert(#events==(peer and 2 or 1))
            if peer then
              assert(events[2].owner==peer)
              assert(events[2].packet.type=='peer_disconnected')
              assert(events[2].owner~='replacement')
            end
          else assert(#events==0) end
        end
        check('old-controller','desktop-owner')
        check('old-controller',nil)
        check(nil,'desktop-owner')
        check(nil,nil)
      `;
        const result = lauxlib.luaL_dostring(state, to_luastring(harness));
        assert.equal(
          result,
          lua.LUA_OK,
          result === lua.LUA_OK ? undefined : lua.lua_tojsstring(state, -1),
        );
      } finally {
        lua.lua_close(state);
      }
    } finally {
      await router.shutdown();
    }
  },
);
