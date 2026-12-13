import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import WebSocket from "ws";
import { createApp } from "../src/app.ts";
import { encryptPacket, decryptPacket, encode64 } from "@lumo/protocol";

function receive(socket, type) {
  return new Promise<Record<string, any>>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", handler);
      reject(new Error("relay timeout"));
    }, 4000);
    const handler = (data) => {
      const value = JSON.parse(data.toString());
      if (value.type === type) {
        clearTimeout(timer);
        socket.off("message", handler);
        resolve(value);
      }
    };
    socket.on("message", handler);
  });
}
async function connect(base, pair, role) {
  const socket = new WebSocket(base.replace(/^http/, "ws") + "/v1/relay");
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const ready = receive(socket, "ready");
  socket.send(JSON.stringify({ type: "auth", room: pair.room, role, token: pair[role + "Token"] }));
  await ready;
  return socket;
}

test("desktop snapshots are forwarded live without persisting plaintext, ciphertext, keys or client request logs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lumo-private-relay-"));
  const path = join(directory, "service.sqlite");
  const logs = [];
  const app = await createApp({
    database: path,
    logger: {
      level: "info",
      stream: {
        write(line) {
          logs.push(line);
        },
      },
    },
  });
  let desktop, mobile, inspection;
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const marker = "PRIVATE_DESKTOP_CHAT_2026_DO_NOT_PERSIST";
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/pairings",
          payload: { messages: [marker], user: { name: marker } },
        })
      ).statusCode,
      400,
    );
    assert.equal((await app.inject(`/v1/conversations?text=${marker}`)).statusCode, 404);
    const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
    const key = encode64(randomBytes(32));
    desktop = await connect(base, pair, "desktop");
    mobile = await connect(base, pair, "mobile");
    inspection = new DatabaseSync(path, { readOnly: true });
    const rows = () =>
      [
        "users",
        "sessions",
        "rooms",
        "plugins",
        "releases",
        "audit",
        "daily_stats",
        "daily_sketches",
        "meta",
      ].map((table) => [table, inspection.prepare(`SELECT * FROM ${table}`).all()]);
    const before = rows();
    const snapshot = {
      type: "snapshot",
      result: {
        sessions: [{ id: "local-id", name: marker, messages: [{ role: "user", text: marker }] }],
        workspaces: [{ name: marker }],
        agents: [{ name: "Codex" }],
      },
    };
    const packet = encryptPacket(key, pair.room, snapshot, (n) => randomBytes(n));
    const received = receive(mobile, "packet");
    desktop.send(JSON.stringify({ type: "packet", payload: packet }));
    const forwarded = await received;
    assert.deepEqual(decryptPacket(key, pair.room, forwarded.payload), snapshot);
    assert.deepEqual(rows(), before, "relaying a chat snapshot must not modify any service table");
    assert.equal(
      inspection.prepare("SELECT COUNT(*) AS n FROM users").get().n,
      0,
      "desktop/mobile use creates no user account",
    );
    const closed = new Promise((resolve) => desktop.once("close", resolve));
    desktop.send(JSON.stringify({ type: "packet", payload: { ...packet, messages: [marker] } }));
    await closed;
    inspection.close();
    inspection = undefined;
    desktop.close();
    mobile.close();
    await app.close();
    const bytes = await readFile(path);
    const output = logs.join("");
    for (const value of [marker, packet.data, key, pair.desktopToken, pair.mobileToken]) {
      assert.equal(
        bytes.includes(Buffer.from(value)),
        false,
        "service database contains a private payload",
      );
      assert.equal(
        output.includes(value),
        false,
        "service logs contain private client information",
      );
    }
    assert.equal(
      output.includes("incoming request"),
      false,
      "automatic client access logs remain disabled",
    );
  } finally {
    inspection?.close();
    desktop?.terminate();
    mobile?.terminate();
    if (app.server.listening) await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
