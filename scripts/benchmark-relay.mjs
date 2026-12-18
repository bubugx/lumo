// Real loopback TCP/WebSocket benchmark. Baseline and working relay modules run
// in isolated children, so the module cache cannot mix their implementations.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { cpus, platform, release } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import WebSocket from "ws";
import { decryptPacket, encryptPacket } from "../packages/protocol/index.ts";

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const baselineRef = option("--baseline", "HEAD");
const workerMode = option("--worker");
const repeats = Number(option("--repeats", "5"));
assert(Number.isSafeInteger(repeats) && repeats >= 3, "repeats must be >= 3");
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};
const round = (value) => Number(value.toFixed(3));

async function runWorker() {
  if (workerMode === "baseline") {
    const source = execFileSync("git", ["show", `${baselineRef}:apps/server/src/relay.ts`], {
      encoding: "utf8",
    });
    const target = new URL("../apps/server/src/relay.ts", import.meta.url).href;
    registerHooks({
      load(url, context, nextLoad) {
        if (url === target) return { format: "module-typescript", source, shortCircuit: true };
        return nextLoad(url, context);
      },
    });
  }
  const { createApp } = await import("../apps/server/src/app.ts");
  const { LocalRelayRouter } = await import("../apps/server/src/relay-router.ts");
  const app = await createApp({ database: ":memory:", relayRouter: new LocalRelayRouter() });
  const sockets = [];
  let failure;
  await app.listen({ host: "127.0.0.1", port: 0 });
  const url = `ws://127.0.0.1:${app.server.address().port}/v1/relay`;
  const waitMessage = (socket, accept) =>
    new Promise((done, reject) => {
      const timer = setTimeout(() => finish(Error("benchmark message deadline exceeded")), 15000);
      const finish = (error, value) => {
        clearTimeout(timer);
        socket.off("message", receive);
        socket.off("close", closed);
        if (error) reject(error);
        else done(value);
      };
      const closed = (code, reason) => finish(Error(`unexpected close: ${code} ${reason}`));
      const receive = (data) => {
        try {
          const packet = JSON.parse(data.toString());
          const result = accept(packet);
          if (result !== undefined) finish(undefined, result);
        } catch (error) {
          finish(error);
        }
      };
      socket.on("message", receive);
      socket.once("close", closed);
    });
  const connect = async (pair, role) => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    socket.on("error", (error) => {
      failure ||= error;
    });
    await new Promise((done, reject) => {
      socket.once("open", done);
      socket.once("error", reject);
    });
    const ready = waitMessage(socket, (packet) => (packet.type === "ready" ? true : undefined));
    socket.send(
      JSON.stringify({ type: "auth", role, room: pair.room, token: pair[role + "Token"] }),
    );
    await ready;
    return socket;
  };
  const room = async () => {
    const response = await app.inject({ method: "POST", url: "/v1/pairings" });
    assert.equal(response.statusCode, 200);
    const pair = response.json();
    const desktop = await connect(pair, "desktop");
    const mobile = await connect(pair, "mobile");
    const key = randomBytes(32).toString("base64");
    return { pair, desktop, mobile, key };
  };
  const framesFor = (r, count, text) =>
    Array.from({ length: count }, (_, seq) =>
      JSON.stringify({
        type: "packet",
        payload: encryptPacket(r.key, r.pair.room, { seq, text }, randomBytes),
      }),
    );
  const decode = (r, packet, seq, text) => {
    const value = decryptPacket(r.key, r.pair.room, packet.payload);
    assert.deepEqual(value, { seq, text }, "payload, sequence and completeness must match");
  };
  const results = [];
  try {
    const r = await room();
    const text = "control".repeat(18);
    const frames = framesFor(r, 144, text);
    const echo = (data) => {
      const packet = JSON.parse(data.toString());
      if (packet.type === "packet") r.mobile.send(data.toString());
    };
    r.mobile.on("message", echo);
    const latencies = [];
    for (let seq = 0; seq < frames.length; seq++) {
      const received = waitMessage(r.desktop, (packet) => {
        if (packet.type !== "packet") return;
        decode(r, packet, seq, text);
        return true;
      });
      const started = performance.now();
      r.desktop.send(frames[seq]);
      await received;
      if (seq >= 16) latencies.push(performance.now() - started);
    }
    r.mobile.off("message", echo);
    results.push({
      name: "small-request-rtt",
      rooms: 1,
      packets: latencies.length,
      plaintextBytes: Buffer.byteLength(text),
      medianMs: round(percentile(latencies, 0.5)),
      p95Ms: round(percentile(latencies, 0.95)),
    });
    for (const spec of [
      { name: "64KiB-single-room", rooms: 1, bytes: 64 * 1024, count: 128, window: 8 },
      { name: "384KiB-single-room", rooms: 1, bytes: 384 * 1024, count: 48, window: 4 },
      { name: "64KiB-four-rooms", rooms: 4, bytes: 64 * 1024, count: 64, window: 4 },
    ]) {
      const prepared = [];
      for (let index = 0; index < spec.rooms; index++) {
        const entry = await room();
        const content = `${index}:` + "x".repeat(spec.bytes - 2);
        prepared.push({ ...entry, content, frames: framesFor(entry, spec.count + 8, content) });
      }
      const transfer = async (entry, first, count) => {
        let expected = first;
        const done = waitMessage(entry.mobile, (packet) => {
          if (packet.type !== "packet") return;
          decode(entry, packet, expected++, entry.content);
          if (expected === first + count) return true;
        });
        for (const frame of entry.frames.slice(first, first + count)) entry.desktop.send(frame);
        await done;
      };
      await Promise.all(prepared.map((entry) => transfer(entry, 0, 8)));
      const started = performance.now();
      await Promise.all(
        prepared.map(async (entry) => {
          for (let first = 8; first < entry.frames.length; first += spec.window)
            await transfer(entry, first, Math.min(spec.window, entry.frames.length - first));
        }),
      );
      const elapsedMs = performance.now() - started;
      results.push({
        name: spec.name,
        rooms: spec.rooms,
        packets: spec.rooms * spec.count,
        plaintextBytes: spec.bytes,
        windowPerRoom: spec.window,
        elapsedMs: round(elapsedMs),
        amortizedMsPerPacket: round(elapsedMs / (spec.count * spec.rooms)),
        payloadMiBPerSecond: round(
          (spec.bytes * spec.count * spec.rooms) / 1024 ** 2 / (elapsedMs / 1000),
        ),
      });
    }
    if (failure) throw failure;
    for (const socket of sockets) assert.equal(socket.readyState, WebSocket.OPEN);
    console.log(JSON.stringify({ mode: workerMode, results }));
  } finally {
    for (const socket of sockets) socket.terminate();
    await app.close();
  }
}

if (workerMode) {
  assert(["baseline", "current"].includes(workerMode));
  await runWorker();
} else {
  const output = resolve(option("--output", "work/deploy/relay-performance.json"));
  const baselineCommit = execFileSync("git", ["rev-parse", baselineRef], {
    encoding: "utf8",
  }).trim();
  const relayHash = () =>
    createHash("sha256")
      .update(readFileSync(new URL("../apps/server/src/relay.ts", import.meta.url)))
      .digest("hex");
  const workingRelaySha256 = relayHash();
  const run = promisify(execFile);
  const samples = { baseline: [], current: [] };
  for (let sample = -1; sample < repeats; sample++) {
    const order = sample % 2 ? ["current", "baseline"] : ["baseline", "current"];
    for (const mode of order) {
      const { stdout } = await run(
        process.execPath,
        [fileURLToPath(import.meta.url), "--worker", mode, "--baseline", baselineCommit],
        { timeout: 120000, maxBuffer: 1024 * 1024 },
      );
      const value = JSON.parse(stdout.trim());
      if (sample >= 0) samples[mode].push(value.results);
    }
  }
  assert.equal(relayHash(), workingRelaySha256, "working relay changed during benchmark");
  const summary = samples.current[0].map((item, index) => {
    const metric = item.name === "small-request-rtt" ? "medianMs" : "elapsedMs";
    const before = samples.baseline.map((sample) => sample[index][metric]);
    const after = samples.current.map((sample) => sample[index][metric]);
    const baselineMs = percentile(before, 0.5),
      currentMs = percentile(after, 0.5);
    return {
      name: item.name,
      metric,
      baselineMedianMs: round(baselineMs),
      currentMedianMs: round(currentMs),
      reductionPercent: round(100 * (1 - currentMs / baselineMs)),
      baselineRangeMs: [Math.min(...before), Math.max(...before)],
      currentRangeMs: [Math.min(...after), Math.max(...after)],
    };
  });
  const report = {
    passed: true,
    generatedAt: new Date().toISOString(),
    baselineRef,
    baselineCommit,
    workingRelaySha256,
    environment: {
      node: process.version,
      platform: platform(),
      release: release(),
      cpu: cpus()[0].model,
    },
    repeats,
    excludedWarmupPairs: 1,
    scope:
      "Loopback TCP/WebSocket using production createApp/registerRelay and LocalRelayRouter. Frame encryption is prepared outside timing; JSON decode, authenticated receiver decryption and exact content/order assertions are timed. RTT echoes one pre-encrypted packet through both relay directions and decrypts at the desktop. No Redis, TLS, radio or WAN latency. Server and test peers share one process/event loop. Throughput counts plaintext content bytes; wire framing/base64 overhead remains in the timed transfer.",
    samples,
    summary,
  };
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
}
