import type { AddressInfo } from "node:net";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import WebSocket from "ws";
import { createApp } from "../src/app.ts";
import { encryptPacket } from "@lumo/protocol";
import { randomBytes } from "node:crypto";
const receive = (socket, type) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", handler);
      reject(new Error(`timeout: ${type}`));
    }, 3000);
    const handler = (data) => {
      const value = JSON.parse(data);
      if (value.type === type) {
        clearTimeout(timer);
        socket.off("message", handler);
        resolve(value);
      }
    };
    socket.on("message", handler);
  });
const closed = (socket) =>
  new Promise<{ code: number; reason: string }>((resolve) =>
    socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );
async function connect(base, pair, role) {
  const socket = new WebSocket(base.replace("http", "ws") + "/v1/relay");
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const ready = receive(socket, "ready");
  socket.send(JSON.stringify({ type: "auth", role, room: pair.room, token: pair[role + "Token"] }));
  await ready;
  return socket;
}
test("pairing persists across restarts, replaces stale sockets, handles heartbeat and revokes both transports", async () => {
  const root = await mkdtemp(join(tmpdir(), "lumo-persistent-"));
  const path = join(root, "test.sqlite");
  let app = await createApp({ database: path, logger: false });
  let desktop, mobile, replacement;
  try {
    const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
    assert.equal(pair.expires, 0);
    // Migrate an old persisted room, even if its former deadline has passed.
    const db = new DatabaseSync(path);
    db.prepare("UPDATE rooms SET expires=? WHERE id=?").run(1, pair.room);
    db.close();
    await app.close();
    app = await createApp({ database: path, logger: false });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    desktop = await connect(base, pair, "desktop");
    mobile = await connect(base, pair, "mobile");
    const pong = receive(mobile, "pong");
    mobile.send(JSON.stringify({ type: "ping" }));
    await pong;
    const oldClosed = closed(mobile);
    replacement = await connect(base, pair, "mobile");
    assert.equal((await oldClosed).code, 4001);
    const stillConnected = receive(replacement, "pong");
    replacement.send(JSON.stringify({ type: "ping" }));
    await stillConnected;
    assert.equal(
      (
        await app.inject({
          method: "DELETE",
          url: "/v1/pairings/" + pair.room,
          headers: { authorization: "Bearer invalid" },
        })
      ).statusCode,
      404,
    );
    const desktopClosed = closed(desktop),
      mobileClosed = closed(replacement);
    assert.equal(
      (
        await app.inject({
          method: "DELETE",
          url: "/v1/pairings/" + pair.room,
          headers: { authorization: "Bearer " + pair.desktopToken },
        })
      ).statusCode,
      200,
    );
    assert.equal((await desktopClosed).reason, "revoked");
    assert.equal((await mobileClosed).reason, "revoked");
    const invalid = new WebSocket(base.replace("http", "ws") + "/v1/relay");
    await new Promise((resolve) => invalid.once("open", resolve));
    const invalidClosed = closed(invalid);
    invalid.send(
      JSON.stringify({ type: "auth", role: "mobile", room: pair.room, token: pair.mobileToken }),
    );
    assert.equal((await invalidClosed).code, 1008);
  } finally {
    desktop?.close();
    mobile?.close();
    replacement?.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test(
  "a controller can permanently unpair and retry without disconnecting another pairing",
  { timeout: 10000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "lumo-controller-unpair-"));
    const app = await createApp({ database: join(root, "relay.sqlite"), logger: false });
    const sockets: WebSocket[] = [];
    try {
      const base = await app.listen({ host: "127.0.0.1", port: 0 });
      const createPair = async () =>
        (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
      const pair = await createPair();
      const other = await createPair();
      for (const pairing of [pair, other])
        for (const role of ["desktop", "mobile"]) sockets.push(await connect(base, pairing, role));
      const [host, controller, otherHost, otherController] = sockets;
      const disconnected = Promise.all([closed(host), closed(controller)]);
      const unpair = () =>
        app.inject({
          method: "DELETE",
          url: "/v1/pairings/" + pair.room,
          headers: { authorization: "Bearer " + pair.mobileToken },
        });
      const result = await unpair();
      assert.equal(result.statusCode, 200);
      assert.deepEqual(result.json(), { ok: true });
      assert.deepEqual(await disconnected, [
        { code: 1000, reason: "revoked" },
        { code: 1000, reason: "revoked" },
      ]);
      const retry = await unpair();
      assert.equal(retry.statusCode, 200);
      assert.deepEqual(retry.json(), { ok: true });
      for (const role of ["desktop", "mobile"]) {
        const stale = new WebSocket(base.replace("http", "ws") + "/v1/relay");
        sockets.push(stale);
        await once(stale, "open");
        const ended = closed(stale);
        stale.send(
          JSON.stringify({ type: "auth", role, room: pair.room, token: pair[role + "Token"] }),
        );
        assert.deepEqual(await ended, { code: 1008, reason: "invalid pairing" });
      }
      const packet = {
        type: "packet",
        payload: encryptPacket(
          randomBytes(32).toString("base64"),
          other.room,
          { type: "hello" },
          randomBytes,
        ),
      };
      const received = receive(otherHost, "packet");
      otherController.send(JSON.stringify(packet));
      assert.deepEqual(await received, packet);
    } finally {
      sockets.forEach((socket) => socket.close());
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("legitimate encrypted upload traffic exceeding 300 frames keeps its paired socket", async () => {
  const root = await mkdtemp(join(tmpdir(), "lumo-upload-relay-"));
  const app = await createApp({ database: join(root, "relay.sqlite"), logger: false });
  let desktop, mobile;
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
    const key = randomBytes(32).toString("base64");
    desktop = await connect(base, pair, "desktop");
    mobile = await connect(base, pair, "mobile");
    desktop.on("message", (data) => {
      if (JSON.parse(data.toString()).type === "packet") desktop.send(data.toString());
    });
    for (let index = 0; index < 340; index++) {
      const returned = receive(mobile, "packet");
      mobile.send(
        JSON.stringify({
          type: "packet",
          payload: encryptPacket(
            key,
            pair.room,
            {
              type: "request",
              id: `upload-${index}`,
              method: "upload_chunk",
              args: { data: "YWJj" },
            },
            randomBytes,
          ),
        }),
      );
      await returned;
    }
    assert.equal(mobile.readyState, WebSocket.OPEN);
    assert.equal(desktop.readyState, WebSocket.OPEN);
  } finally {
    desktop?.close();
    mobile?.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
