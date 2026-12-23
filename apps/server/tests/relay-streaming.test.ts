import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { createApp } from "../src/app.ts";
import { LocalRelayRouter } from "../src/relay-router.ts";
import { encryptPacket, decryptPacket } from "@lumo/protocol";

const envelope = JSON.stringify({
  type: "packet",
  payload: { v: 1, nonce: "AAAAAAAAAAAAAAAA", data: "A".repeat(24) },
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check: () => boolean, timeout = 5000) => {
  const deadline = Date.now() + timeout;
  while (!check()) {
    assert(Date.now() < deadline, "relay stopped making progress");
    await pause(5);
  }
};

async function fixture(router = new LocalRelayRouter()) {
  const directory = await mkdtemp(join(tmpdir(), "lumo-relay-streaming-"));
  const app = await createApp({ database: join(directory, "relay.sqlite"), relayRouter: router });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
  const sockets: WebSocket[] = [];
  const connect = async (role: string, autoPong = true) => {
    const socket = new WebSocket(base + "/v1/relay", { autoPong });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    let ready = false;
    socket.on("message", (data) => {
      if (JSON.parse(data.toString()).type === "ready") ready = true;
    });
    socket.send(
      JSON.stringify({ type: "auth", role, room: pair.room, token: pair[role + "Token"] }),
    );
    await until(() => ready);
    return socket;
  };
  return {
    app,
    pair,
    key: randomBytes(32).toString("base64"),
    connect,
    close: async () => {
      for (const socket of sockets) socket.terminate();
      await app.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("an authenticated relay ping bypasses a slow broker send", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let sending = false;
  class SlowRouter extends LocalRelayRouter {
    override async join(...args: Parameters<LocalRelayRouter["join"]>) {
      const handle = await super.join(...args);
      return {
        ...handle,
        send: async (packet) => {
          sending = true;
          await gate;
          return handle.send(packet);
        },
      };
    }
  }
  const h = await fixture(new SlowRouter());
  try {
    const desktop = await h.connect("desktop");
    let pong = false;
    desktop.on("message", (data) => {
      if (JSON.parse(data.toString()).type === "pong") pong = true;
    });
    desktop.send(envelope);
    await until(() => sending);
    desktop.send(JSON.stringify({ type: "ping" }));
    await until(() => pong, 250);
  } finally {
    release();
    await h.close();
  }
});

test("frames pipelined behind authentication retain validation and packet order", async () => {
  for (const invalid of [false, true]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let joining = false;
    class JoiningRouter extends LocalRelayRouter {
      sent: unknown[] = [];
      override async join(...args: Parameters<LocalRelayRouter["join"]>) {
        joining = true;
        await gate;
        const handle = await super.join(...args);
        return {
          ...handle,
          send: async (packet) => {
            this.sent.push(packet);
            return handle.send(packet);
          },
        };
      }
    }
    const router = new JoiningRouter();
    const h = await fixture(router);
    const socket = new WebSocket(
      `ws://127.0.0.1:${(h.app.server.address() as AddressInfo).port}/v1/relay`,
    );
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      const ended = new Promise<number>((resolve) => socket.once("close", resolve));
      socket.send(
        JSON.stringify({
          type: "auth",
          role: "desktop",
          room: h.pair.room,
          token: h.pair.desktopToken,
        }),
      );
      await until(() => joining);
      const frames = [1, 2, 3].map((index) => ({
        type: "packet",
        payload: {
          v: 1,
          nonce: "AAAAAAAAAAAAAAAA",
          data: Buffer.alloc(18, index).toString("base64"),
        },
      }));
      let queued = 0;
      [...h.app.websocketServer.clients][0].on("message", () => queued++);
      socket.send(JSON.stringify(frames[0]));
      socket.send(
        JSON.stringify(invalid ? { type: "packet", payload: { plaintext: "secret" } } : frames[1]),
      );
      socket.send(JSON.stringify(frames[2]));
      await until(() => queued === 3);
      assert.equal(router.sent.length, 0, "admission must finish before any frame is forwarded");
      release();
      if (invalid) {
        assert.equal(await ended, 1008);
        assert.deepEqual(
          router.sent,
          [frames[0]],
          "invalid or subsequent frames must never reach the router",
        );
      } else {
        await until(() => router.sent.length === 3);
        assert.deepEqual(router.sent, frames);
        assert.equal(socket.readyState, WebSocket.OPEN);
      }
    } finally {
      release();
      socket.terminate();
      await h.close();
    }
  }
});

test("a 128-frame encrypted stream, history and upload burst drains in order across a slow broker", async () => {
  class SlowRouter extends LocalRelayRouter {
    override async join(...args: Parameters<LocalRelayRouter["join"]>) {
      const handle = await super.join(...args);
      return {
        ...handle,
        send: async (packet) => {
          await pause(2);
          return handle.send(packet);
        },
      };
    }
  }
  const h = await fixture(new SlowRouter());
  try {
    const desktop = await h.connect("desktop");
    const mobile = await h.connect("mobile");
    const received: unknown[] = [];
    mobile.on("message", (data) => {
      const packet = JSON.parse(data.toString());
      if (packet.type === "packet")
        received.push(decryptPacket(h.key, h.pair.room, packet.payload));
    });
    const expected = Array.from({ length: 128 }, (_, index) =>
      index % 3 === 0
        ? { type: "snapshot", result: { updated: index, sessions: [] } }
        : index % 3 === 1
          ? {
              type: "response",
              id: `history-${index}`,
              result: { messages: [{ role: "assistant", text: "history ".repeat(2048) }] },
            }
          : {
              type: "request",
              id: `upload-${index}`,
              method: "upload_chunk",
              args: { data: Buffer.alloc(8192, index).toString("base64") },
            },
    );
    for (const message of expected)
      desktop.send(
        JSON.stringify({
          type: "packet",
          payload: encryptPacket(h.key, h.pair.room, message, randomBytes),
        }),
      );
    await until(() => received.length === 128);
    assert.equal(desktop.readyState, WebSocket.OPEN);
    assert.equal(mobile.readyState, WebSocket.OPEN);
    assert.deepEqual(received, expected);
  } finally {
    await h.close();
  }
});

test("a stream crossing the old 1200-frame boundary is paced without disconnecting its paired session", async () => {
  const h = await fixture();
  try {
    const desktop = await h.connect("desktop");
    const mobile = await h.connect("mobile");
    let received = 0;
    mobile.on("message", (data) => {
      const packet = JSON.parse(data.toString());
      if (packet.type !== "packet") return;
      const decoded = decryptPacket(h.key, h.pair.room, packet.payload) as {
        result: { updated: number };
      };
      assert.equal(decoded.result.updated, received++);
    });
    const started = performance.now();
    for (let target = 16; target <= 1280; target += 16) {
      for (let index = target - 16; index < target; index++)
        desktop.send(
          JSON.stringify({
            type: "packet",
            payload: encryptPacket(
              h.key,
              h.pair.room,
              { type: "snapshot", result: { updated: index, sessions: [] } },
              randomBytes,
            ),
          }),
        );
      await until(() => received === target);
    }
    assert(
      performance.now() - started >= 3500,
      "the original average data budget must still pace the stream",
    );
    assert.equal(desktop.readyState, WebSocket.OPEN);
    assert.equal(mobile.readyState, WebSocket.OPEN);
  } finally {
    await h.close();
  }
});

test("validated business traffic proves transport liveness when automatic WebSocket pong is delayed", async (context) => {
  const h = await fixture();
  context.mock.timers.enable({ apis: ["setInterval"] });
  try {
    const desktop = await h.connect("desktop", false);
    const mobile = await h.connect("mobile", false);
    let desktopPackets = 0,
      mobilePackets = 0;
    desktop.on("message", (data) => {
      if (JSON.parse(data.toString()).type === "packet") desktopPackets++;
    });
    mobile.on("message", (data) => {
      if (JSON.parse(data.toString()).type === "packet") mobilePackets++;
    });
    for (let index = 1; index <= 3; index++) {
      context.mock.timers.tick(20000);
      desktop.send(envelope);
      mobile.send(envelope);
      await until(() => desktopPackets === index && mobilePackets === index);
    }
    assert.equal(desktop.readyState, WebSocket.OPEN);
    assert.equal(mobile.readyState, WebSocket.OPEN);
  } finally {
    context.mock.timers.reset();
    await h.close();
  }
});

test("a reader paused by relay flow control is not mistaken for an offline peer", async (context) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  class PausedRouter extends LocalRelayRouter {
    override async join(...args: Parameters<LocalRelayRouter["join"]>) {
      const handle = await super.join(...args);
      return {
        ...handle,
        send: async (packet) => {
          await gate;
          return handle.send(packet);
        },
      };
    }
  }
  const h = await fixture(new PausedRouter());
  context.mock.timers.enable({ apis: ["setInterval"] });
  try {
    const desktop = await h.connect("desktop", false);
    const mobile = await h.connect("mobile");
    const serverDesktop = [...h.app.websocketServer.clients][0];
    let received = 0;
    mobile.on("message", (data) => {
      if (JSON.parse(data.toString()).type === "packet") received++;
    });
    for (let index = 0; index < 48; index++) desktop.send(envelope);
    await until(() => serverDesktop.isPaused);
    context.mock.timers.tick(20000);
    // Let the other peer answer the heartbeat before advancing the scheduler.
    await pause(20);
    context.mock.timers.tick(20000);
    await pause(20);
    assert.equal(desktop.readyState, WebSocket.OPEN);
    release();
    await until(() => received === 48 && !serverDesktop.isPaused);
    assert.equal(desktop.readyState, WebSocket.OPEN);
  } finally {
    release();
    context.mock.timers.reset();
    await h.close();
  }
});

test("a stalled sender queue retains hard count and byte limits and closes with retryable backpressure", async () => {
  for (const kind of ["count", "bytes"]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    class StalledRouter extends LocalRelayRouter {
      override async join(...args: Parameters<LocalRelayRouter["join"]>) {
        const handle = await super.join(...args);
        return {
          ...handle,
          send: async (packet) => {
            await gate;
            return handle.send(packet);
          },
        };
      }
    }
    const h = await fixture(new StalledRouter());
    try {
      const desktop = await h.connect("desktop");
      let ended: { code: number; reason: string } | undefined;
      desktop.once("close", (code, reason) => (ended = { code, reason: reason.toString() }));
      const frame = Buffer.from(
        kind === "count"
          ? envelope
          : JSON.stringify({
              type: "packet",
              payload: { v: 1, nonce: "AAAAAAAAAAAAAAAA", data: "A".repeat(512 * 1024) },
            }),
      );
      // Exercise frames already parsed in a single read. Separate TCP reads
      // can stop at the soft limit before either hard limit is reached.
      const serverDesktop = [...h.app.websocketServer.clients][0];
      for (let index = 0; index < (kind === "count" ? 129 : 16); index++) {
        serverDesktop.emit("message", frame, false);
      }
      await until(() => ended !== undefined);
      assert.deepEqual(ended, { code: 1013, reason: "relay inbound backpressure" }, kind);
      release();
      const replacement = await h.connect("desktop");
      assert.equal(replacement.readyState, WebSocket.OPEN, "original credentials remain usable");
    } finally {
      release();
      await h.close();
    }
  }
});

test("a control ping flood is still rate limited independently of the data stream", async () => {
  const h = await fixture();
  try {
    const desktop = await h.connect("desktop");
    const ended = new Promise<{ code: number; reason: string }>((resolve) =>
      desktop.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
    );
    for (let index = 0; index < 12; index++) desktop.send(JSON.stringify({ type: "ping" }));
    assert.deepEqual(await ended, { code: 1008, reason: "rate limit" });
  } finally {
    await h.close();
  }
});
