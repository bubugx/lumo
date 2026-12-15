import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import WebSocket from "ws";
import { createApp } from "../src/app.ts";

async function socketResult(base, pair) {
  const socket = new WebSocket(base.replace(/^http/, "ws") + "/v1/relay");
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  const result = new Promise<string>((resolve) => {
    socket.on("message", (data) => {
      if (JSON.parse(String(data)).type === "ready") resolve("ready");
    });
    socket.once("close", () => resolve("closed"));
  });
  socket.send(
    JSON.stringify({ type: "auth", role: "mobile", room: pair.room, token: pair.mobileToken }),
  );
  const outcome = await result;
  socket.close();
  return outcome;
}

test("short assisted invitations expire across server restart without invalidating existing permanent pairings", async () => {
  const root = await mkdtemp(join(tmpdir(), "lumo-assisted-relay-"));
  const database = join(root, "relay.sqlite");
  let app = await createApp({ database, logger: false });
  try {
    const ordinary = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
    const response = await app.inject({
      method: "POST",
      url: "/v1/pairings",
      payload: { ttlSeconds: 300 },
    });
    assert.equal(response.statusCode, 200);
    const invitation = response.json();
    assert(invitation.expires > Date.now() && invitation.expires <= Date.now() + 300000);
    assert.equal(ordinary.expires, 0);
    const db = new DatabaseSync(database);
    db.prepare("UPDATE pairing_lifetimes SET expires=? WHERE room_id=?").run(
      Date.now() - 1,
      invitation.room,
    );
    db.close();
    await app.close();
    app = await createApp({ database, logger: false });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    assert.equal(await socketResult(base, invitation), "closed");
    assert.equal(await socketResult(base, ordinary), "ready");
    for (const payload of [
      { ttlSeconds: 0 },
      { ttlSeconds: 601 },
      { ttlSeconds: "300" },
      { ttlSeconds: 30, deviceName: "private" },
    ])
      assert.equal(
        (await app.inject({ method: "POST", url: "/v1/pairings", payload })).statusCode,
        400,
      );
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
