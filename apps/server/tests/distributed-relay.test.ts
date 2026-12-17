import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, createConnection, type AddressInfo, type Socket } from "node:net";
import WebSocket from "ws";
import { encryptPacket, decryptPacket, encode64 } from "@lumo/protocol";
import { createApp } from "../src/app.ts";
import { RedisRelayRouter } from "../src/relay-router.ts";

async function until(check: () => boolean, label: string, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error(`Timed out: ${label}`);
}

test(
  "two API instances route encrypted packets, fence replaced peers, revoke and recover the original pairing after broker loss",
  { skip: !process.env.LUMO_TEST_REDIS_URL },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "lumo-relay-cluster-"));
    const prefix = `lumo:qa:${randomUUID()}`;
    const routers = await Promise.all(
      [1, 2].map(() => RedisRelayRouter.connect(process.env.LUMO_TEST_REDIS_URL, prefix)),
    );
    const apps = [],
      sockets = [];
    function message(socket, type) {
      return new Promise<Record<string, any>>((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.off("message", handler);
          reject(new Error(`Missing ${type}`));
        }, 5000);
        function handler(bytes) {
          const packet = JSON.parse(bytes);
          if (packet.type === type) {
            clearTimeout(timer);
            socket.off("message", handler);
            resolve(packet);
          }
        }
        socket.on("message", handler);
      });
    }
    function closed(socket) {
      return new Promise<{ code: number; reason: string }>((resolve) =>
        socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
      );
    }
    try {
      for (const relayRouter of routers) {
        const app = await createApp({
          database: join(directory, "shared.sqlite"),
          relayRouter,
        });
        await app.listen({ host: "127.0.0.1", port: 0 });
        apps.push(app);
      }
      const pairing = (await apps[0].inject({ method: "POST", url: "/v1/pairings" })).json();
      async function connect(index, role, pair = pairing) {
        const socket = new WebSocket(
          `ws://127.0.0.1:${apps[index].server.address().port}/v1/relay`,
        );
        sockets.push(socket);
        await new Promise((resolve, reject) => {
          socket.once("open", resolve);
          socket.once("error", reject);
        });
        const ready = message(socket, "ready");
        socket.send(
          JSON.stringify({
            type: "auth",
            room: pair.room,
            role,
            token: pair[`${role}Token`],
          }),
        );
        await ready;
        return socket;
      }
      const desktop = await connect(0, "desktop");
      const presence = message(desktop, "peer_connected");
      let mobile = await connect(1, "mobile");
      await presence;
      const key = encode64(randomBytes(32));
      async function transfer(from, to, content, room = pairing.room) {
        const received = message(to, "packet");
        from.send(
          JSON.stringify({
            type: "packet",
            payload: encryptPacket(key, room, content, (n) => randomBytes(n)),
          }),
        );
        assert.deepEqual(decryptPacket(key, room, (await received).payload), content);
      }
      await transfer(desktop, mobile, {
        type: "snapshot",
        sessions: ["cross-instance"],
      });
      await transfer(mobile, desktop, {
        type: "request",
        method: "list_sessions",
      });
      const replaced = closed(mobile);
      mobile = await connect(0, "mobile");
      assert.equal((await replaced).code, 4001);
      await transfer(desktop, mobile, {
        type: "snapshot",
        sessions: ["replacement"],
      });
      const disconnected = message(desktop, "peer_disconnected");
      mobile.close();
      await disconnected;
      mobile = await connect(1, "mobile");
      const desktopClosed = closed(desktop),
        mobileClosed = closed(mobile);
      assert.equal(
        (
          await apps[1].inject({
            method: "DELETE",
            url: `/v1/pairings/${pairing.room}`,
            headers: { authorization: `Bearer ${pairing.desktopToken}` },
          })
        ).statusCode,
        200,
      );
      assert.equal((await desktopClosed).reason, "revoked");
      assert.equal((await mobileClosed).reason, "revoked");
      const remainingKeys = await routers[0].client.keys(`${prefix}:room:*`);
      assert.deepEqual(
        remainingKeys,
        [],
        "no encrypted packet queues or room ownership after revoke",
      );
      // New room, then simulate a broker connection failure without stopping Redis.
      const pair2 = (await apps[0].inject({ method: "POST", url: "/v1/pairings" })).json();
      let restored = await connect(0, "desktop", pair2);
      const partner = await connect(1, "mobile", pair2);
      for (const transport of ["subscriber", "client"] as const) {
        const connection = routers[0][transport];
        const epoch = connection.socketEpoch;
        const clients = await routers[1].client.clientList();
        const target = clients.find((client) => client.name === connection.options.name);
        assert(target, `${transport} should have a named Redis connection`);
        const unavailable = closed(restored);
        assert.equal(await routers[1].client.clientKill({ filter: "ID", id: target.id }), 1);
        assert.deepEqual(await unavailable, { code: 1013, reason: "relay unavailable" });
        await until(
          () => connection.socketEpoch > epoch && routers[0].available,
          `${transport} reconnects and restores its subscription`,
        );
        restored = await connect(0, "desktop", pair2);
        await transfer(restored, partner, { transport, direction: "desktop" }, pair2.room);
        await transfer(partner, restored, { transport, direction: "mobile" }, pair2.room);
      }
      // A lease expiring is a transient connection loss, not a replacement by
      // another controller. The original credentials remain usable.
      await routers[1].client.del(routers[0].key(pair2.room, "desktop"));
      const expired = closed(restored);
      restored.send(
        JSON.stringify({
          type: "packet",
          payload: encryptPacket(key, pair2.room, { type: "lease-probe" }, randomBytes),
        }),
      );
      assert.deepEqual(await expired, { code: 1013, reason: "relay lease expired" });
      restored = await connect(0, "desktop", pair2);
      await transfer(partner, restored, { type: "after-lease-recovery" }, pair2.room);
    } finally {
      for (const socket of sockets) socket.terminate();
      for (const app of apps) await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "silent Redis command and subscription TCP connections are replaced and can route again",
  {
    skip: !process.env.LUMO_TEST_REDIS_URL || !process.env.LUMO_TEST_REDIS_URL.startsWith("redis:"),
  },
  async () => {
    const upstream = new URL(process.env.LUMO_TEST_REDIS_URL);
    const connections = new Set<{
      local: Socket;
      remote: Socket;
      blocked: boolean;
      subscriber?: boolean;
    }>();
    const proxy = createServer((local) => {
      const remote = createConnection({
        host: upstream.hostname,
        port: Number(upstream.port || 6379),
      });
      const pair = { local, remote, blocked: false, subscriber: undefined as boolean | undefined };
      connections.add(pair);
      local.on("data", (part) => {
        const text = part.toString();
        if (text.includes("lumo-relay:")) pair.subscriber = text.includes(":subscription");
        if (!pair.blocked) remote.write(part);
      });
      remote.on("data", (part) => {
        if (!pair.blocked) local.write(part);
      });
      local.on("error", () => remote.destroy());
      remote.on("error", () => local.destroy());
      local.on("close", () => {
        remote.destroy();
        connections.delete(pair);
      });
      remote.on("close", () => local.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxied = new URL(upstream);
    proxied.hostname = "127.0.0.1";
    proxied.port = String((proxy.address() as AddressInfo).port);
    const router = await RedisRelayRouter.connect(proxied.toString(), `lumo:qa:${randomUUID()}`);
    let failure: { code: number; reason: string } | undefined;
    try {
      await router.join(
        "silent",
        "desktop",
        () => {},
        (code, reason) => {
          failure = { code, reason };
        },
      );
      const initialEpoch = router.client.socketEpoch;
      // Drop bytes on the existing command socket while keeping TCP open. A
      // replacement socket is allowed through so recovery is observable.
      // The subscriber is deliberately left healthy to isolate command expiry.
      const current = [...connections].find((connection) => connection.subscriber === false);
      assert(current);
      current.blocked = true;
      const started = Date.now();
      await router.refresh();
      assert(Date.now() - started < 12500, "a silent renew must not leave refresh pending forever");
      assert.deepEqual(failure, { code: 1013, reason: "relay unavailable" });
      await until(
        () => router.client.socketEpoch > initialEpoch && router.available,
        "command recovery",
      );
      const packets: unknown[] = [];
      const desktop = await router.join(
        "silent",
        "desktop",
        () => {},
        () => {},
      );
      await desktop.activate();
      const mobile = await router.join(
        "silent",
        "mobile",
        (packet) => packets.push(packet),
        () => {},
      );
      await mobile.activate();
      await desktop.send({ type: "packet", payload: "after-silent-link" });
      await until(
        () => packets.some((packet: any) => packet.payload === "after-silent-link"),
        "recovered routing",
      );
      const subscriptionEpoch = router.subscriber.socketEpoch;
      const subscription = [...connections].find((connection) => connection.subscriber === true);
      assert(subscription);
      subscription.blocked = true;
      // A quiet subscription has no outstanding application command. The
      // transport heartbeat must detect a silently broken stream on its own.
      await until(
        () => !router.available || router.subscriber.socketEpoch > subscriptionEpoch,
        "silent subscription loss is detected",
        22000,
      );
      await until(
        () => router.subscriber.socketEpoch > subscriptionEpoch && router.available,
        "subscription recovery",
      );
      const recoveredPackets: unknown[] = [];
      const newDesktop = await router.join(
        "silent",
        "desktop",
        () => {},
        () => {},
      );
      await newDesktop.activate();
      const newMobile = await router.join(
        "silent",
        "mobile",
        (packet) => recoveredPackets.push(packet),
        () => {},
      );
      await newMobile.activate();
      await newDesktop.send({ type: "packet", payload: "after-subscription-recovery" });
      await until(
        () =>
          recoveredPackets.some((packet: any) => packet.payload === "after-subscription-recovery"),
        "restored subscription routes packets",
      );
    } finally {
      await router.shutdown();
      for (const { local, remote } of connections) {
        local.destroy();
        remote.destroy();
      }
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  },
);
