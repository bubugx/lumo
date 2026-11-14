import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import WebSocket from "ws";
import { encryptPacket, decryptPacket, encode64 } from "@lumo/protocol";
import { createApp } from "../src/app.mjs";
import { RedisRelayRouter } from "../src/relay-router.mjs";

test(
  "two API instances route encrypted packets, fence replaced peers, revoke and fail closed on broker loss",
  { skip: !process.env.LUMO_TEST_REDIS_URL },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "lumo-relay-cluster-"));
    const prefix = `lumo:qa:${randomUUID()}`;
    const routers = await Promise.all(
      [1, 2].map(() =>
        RedisRelayRouter.connect(process.env.LUMO_TEST_REDIS_URL, prefix),
      ),
    );
    const apps = [],
      sockets = [];
    function message(socket, type) {
      return new Promise((resolve, reject) => {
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
      return new Promise((resolve) =>
        socket.once("close", (code, reason) =>
          resolve({ code, reason: reason.toString() }),
        ),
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
      const pairing = (
        await apps[0].inject({ method: "POST", url: "/v1/pairings" })
      ).json();
      async function connect(index, role) {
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
            room: pairing.room,
            role,
            token: pairing[`${role}Token`],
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
      async function transfer(from, to, content) {
        const received = message(to, "packet");
        from.send(
          JSON.stringify({
            type: "packet",
            payload: encryptPacket(key, pairing.room, content, (n) =>
              randomBytes(n),
            ),
          }),
        );
        assert.deepEqual(
          decryptPacket(key, pairing.room, (await received).payload),
          content,
        );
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
      const pair2 = (
        await apps[0].inject({ method: "POST", url: "/v1/pairings" })
      ).json();
      const socket = new WebSocket(
        `ws://127.0.0.1:${apps[0].server.address().port}/v1/relay`,
      );
      sockets.push(socket);
      await new Promise((resolve) => socket.once("open", resolve));
      const ready = message(socket, "ready");
      socket.send(
        JSON.stringify({
          type: "auth",
          room: pair2.room,
          role: "desktop",
          token: pair2.desktopToken,
        }),
      );
      await ready;
      const unavailable = closed(socket);
      routers[0].subscriber.destroy();
      assert.equal((await unavailable).code, 1011);
      await assert.rejects(() =>
        routers[0].join(
          pair2.room,
          "mobile",
          () => {},
          () => {},
        ),
      );
    } finally {
      for (const socket of sockets) socket.terminate();
      for (const app of apps) await app.close();
      // QA leases left by broker loss are not user data; remove them explicitly.
      if (routers[1].client.isOpen) {
        /* shutdown may already have closed it */
      }
      await rm(directory, { recursive: true, force: true });
    }
  },
);
