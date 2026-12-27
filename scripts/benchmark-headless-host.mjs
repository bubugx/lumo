import assert from "node:assert/strict";
import { createConnection, createServer } from "node:net";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { arch, cpus, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const mode = process.argv[2] || "run";
const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
};

const output = option("--output", "work/headless-host-performance.json");
const rpcIterations = Number(option("--rpc-iterations", "2000"));
const eventCount = Number(option("--event-count", "1000"));
const fanoutClients = Number(option("--fanout-clients", "4"));
const repeats = Number(option("--repeats", "5"));
const debug = (...values) => {
  if (process.env.LUMO_HEADLESS_HOST_DEBUG === "1") console.error(...values);
};

assert(Number.isSafeInteger(rpcIterations) && rpcIterations >= 100, "invalid rpc iterations");
assert(Number.isSafeInteger(eventCount) && eventCount >= 100, "invalid event count");
assert(
  Number.isSafeInteger(fanoutClients) && fanoutClients >= 1 && fanoutClients <= 16,
  "invalid client count",
);
assert(Number.isSafeInteger(repeats) && repeats >= 3, "invalid repeats");

const now = () => performance.now();
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const sorted = (values) => [...values].sort((a, b) => a - b);
const percentile = (values, p) => {
  const ordered = sorted(values);
  return ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * p))];
};
const round = (value) => Number(value.toFixed(6));
const stats = (values) => {
  const totalMs = values.reduce((sum, value) => sum + value, 0);
  return {
    samples: values.length,
    totalMs: round(totalMs),
    averageMs: round(totalMs / values.length),
    requestsPerSecond: round(values.length / (totalMs / 1000)),
    minMs: round(Math.min(...values)),
    medianMs: round(percentile(values, 0.5)),
    p95Ms: round(percentile(values, 0.95)),
    p99Ms: round(percentile(values, 0.99)),
    maxMs: round(Math.max(...values)),
  };
};

function encodeFrame(value) {
  const payload = Buffer.from(JSON.stringify(value));
  const frame = Buffer.allocUnsafe(payload.length + 4);
  frame.writeUInt32BE(payload.length, 0);
  payload.copy(frame, 4);
  return frame;
}

function attachDecoder(socket, onMessage) {
  let buffer = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32BE(0);
      if (length > 16 * 1024 * 1024) {
        socket.destroy(Error("frame too large"));
        return;
      }
      if (buffer.length < length + 4) return;
      const payload = buffer.subarray(4, length + 4);
      buffer = buffer.subarray(length + 4);
      onMessage(JSON.parse(payload.toString("utf8")));
    }
  });
}

function send(socket, value) {
  socket.write(encodeFrame(value));
}

async function runHostWorker(socketPath) {
  const clients = new Set();
  const events = [];
  const projects = new Map();
  const runs = new Map();
  let cursor = 0;

  const appendEvent = (kind, data) => {
    const event = {
      type: "event",
      cursor: ++cursor,
      eventId: "evt-" + cursor,
      stream: data.sessionId || "host",
      kind,
      data,
    };
    events.push(event);
    return event;
  };

  const server = createServer((socket) => {
    clients.add(socket);
    attachDecoder(socket, (request) => {
      const respond = (result, error) => {
        send(
          socket,
          error
            ? { type: "response", id: request.id, error }
            : { type: "response", id: request.id, result },
        );
      };

      if (request.method === "host.describe") {
        respond({
          hostId: "perf-host",
          profileId: "default",
          protocolVersion: 1,
          capabilities: ["sessions_v1", "events_cursor_v1", "background_runs_v1"],
        });
        return;
      }
      if (request.method === "project.list") {
        respond([...projects.values()]);
        return;
      }
      if (request.method === "project.create") {
        const project = {
          id: "project-" + (projects.size + 1),
          name: request.params.name,
          root: request.params.root,
        };
        projects.set(project.id, project);
        const event = appendEvent("project.created", project);
        for (const peer of clients) send(peer, event);
        respond(project);
        return;
      }
      if (request.method === "run.submit") {
        const run = {
          runId: request.params.runId,
          sessionId: request.params.sessionId || "session-" + request.params.runId,
          projectId: request.params.projectId || null,
          status: "accepted",
          detached: request.params.detached === true,
        };
        runs.set(run.runId, run);
        const accepted = appendEvent("run.accepted", run);
        for (const peer of clients) send(peer, accepted);
        respond(run);
        setTimeout(() => {
          const current = runs.get(run.runId);
          if (!current) return;
          current.status = "completed";
          const done = appendEvent("run.completed", current);
          for (const peer of clients) send(peer, done);
        }, 30);
        return;
      }
      if (request.method === "run.status") {
        respond(runs.get(request.params.runId) || null);
        return;
      }
      if (request.method === "event.replay") {
        for (const event of events)
          if (event.cursor > request.params.afterCursor) send(socket, event);
        respond({ cursor });
        return;
      }
      if (request.method === "event.batch") {
        const count = request.params.count;
        const payload = request.params.payload;
        const batchId = request.params.batchId;
        for (let index = 0; index < count; index++) {
          const event = appendEvent("stream.data", { index, payload, batchId });
          for (const peer of clients) send(peer, event);
        }
        respond({ cursor });
        return;
      }
      respond(undefined, "unknown method");
    });
    socket.once("close", () => clients.delete(socket));
    socket.once("error", () => clients.delete(socket));
  });

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolvePromise());
  });
  process.stdout.write(JSON.stringify({ ready: true }) + "\n");
  await new Promise(() => {});
}

function createInProcessHost() {
  const projects = new Map();
  const runs = new Map();
  let cursor = 0;
  return {
    call(method, params = {}) {
      if (method === "host.describe") return { hostId: "in-process" };
      if (method === "project.create") {
        const project = {
          id: "project-" + (projects.size + 1),
          name: params.name,
          root: params.root,
        };
        projects.set(project.id, project);
        cursor++;
        return project;
      }
      if (method === "run.submit") {
        const run = {
          runId: params.runId,
          sessionId: params.sessionId,
          projectId: params.projectId || null,
          status: "accepted",
        };
        runs.set(run.runId, run);
        cursor++;
        return run;
      }
      if (method === "run.status") return runs.get(params.runId) || null;
      if (method === "event.batch") {
        cursor += params.count;
        return { cursor };
      }
      throw Error("unknown method " + method);
    },
  };
}

async function spawnHost(root) {
  const socketPath = join(root, "host.sock");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "worker", socketPath], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const started = now();
  let buffer = "";
  const ready = new Promise((resolvePromise, reject) => {
    const fail = (error) => reject(error);
    child.once("error", fail);
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      const line = buffer.split("\n")[0];
      if (line.includes('"ready":true')) resolvePromise();
    });
  });
  await ready;
  return { child, socketPath, startupMs: now() - started };
}

async function connectHost(socketPath) {
  const socket = createConnection(socketPath);
  const pending = new Map();
  const listeners = new Set();
  let sequence = 0;
  attachDecoder(socket, (message) => {
    if (message.type === "event") {
      for (const listener of listeners) listener(message);
      return;
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(Error(message.error));
    else waiter.resolve(message.result);
  });
  await new Promise((resolvePromise, reject) => {
    socket.once("connect", resolvePromise);
    socket.once("error", reject);
  });
  const call = (method, params = {}) => {
    const id = "req-" + ++sequence;
    return new Promise((resolvePromise, reject) => {
      pending.set(id, { resolve: resolvePromise, reject });
      send(socket, { id, method, params });
    });
  };
  const connection = {
    call,
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      socket.destroy();
    },
  };
  await connection.call("host.describe");
  return connection;
}

async function measureInProcessRoundTrip(iterations, payload) {
  const host = createInProcessHost();
  const samples = [];
  const started = now();
  for (let index = 0; index < iterations; index++) {
    const requestStarted = now();
    const result = host.call("run.submit", {
      runId: "run-" + index,
      sessionId: "session-1",
      prompt: payload,
    });
    assert.equal(result.status, "accepted");
    samples.push(now() - requestStarted);
  }
  return { ...stats(samples), batchElapsedMs: round(now() - started) };
}

async function measureSocketRoundTrip(client, iterations, payload) {
  const samples = [];
  for (let index = 0; index < 100; index++) await client.call("host.describe");
  const started = now();
  for (let index = 0; index < iterations; index++) {
    const requestStarted = now();
    const result = await client.call("run.submit", {
      runId: "rpc-run-" + index,
      sessionId: "session-1",
      prompt: payload,
    });
    assert.equal(result.status, "accepted");
    samples.push(now() - requestStarted);
  }
  return { ...stats(samples), batchElapsedMs: round(now() - started) };
}

async function measureFanout(clients, count, payload) {
  const received = clients.map(() => 0);
  const waiters = [];
  const batchId = `fanout-${Date.now()}-${Math.random()}`;
  const stops = [];
  clients.forEach((client, index) => {
    let stop;
    waiters.push(
      new Promise((resolvePromise) => {
        stop = client.onEvent((event) => {
          if (event.kind !== "stream.data" || event.data.batchId !== batchId) return;
          received[index]++;
          if (received[index] === count) resolvePromise();
        });
      }),
    );
    stops.push(() => stop());
  });
  const started = now();
  await clients[0].call("event.batch", { count, payload, batchId });
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(
      () => reject(Error(`fanout timed out: ${received.join(",")}/${count}`)),
      5000,
    );
  });
  try {
    await Promise.race([Promise.all(waiters), timeoutPromise]);
  } finally {
    clearTimeout(timeoutId);
    for (const stop of stops) stop();
  }
  const elapsedMs = now() - started;
  return {
    clients: clients.length,
    eventsPerClient: count,
    payloadBytes: Buffer.byteLength(payload),
    elapsedMs: round(elapsedMs),
    eventRatePerSecond: round((count * clients.length) / (elapsedMs / 1000)),
  };
}

async function measureDetachedRun(socketPath) {
  const submitter = await connectHost(socketPath);
  const project = await submitter.call("project.create", {
    name: "Remote project",
    root: "/srv/remote-project",
  });
  const runId = "detached-" + Date.now();
  const accepted = await submitter.call("run.submit", {
    runId,
    projectId: project.id,
    detached: true,
    prompt: "synthetic background task",
  });
  submitter.close();
  await sleep(80);
  const remote = await connectHost(socketPath);
  const status = await remote.call("run.status", { runId });
  const replay = [];
  const stop = remote.onEvent((event) => replay.push(event));
  await remote.call("event.replay", { afterCursor: 0 });
  stop();
  remote.close();
  assert.equal(accepted.status, "accepted");
  assert.equal(status.status, "completed");
  assert(replay.some((event) => event.kind === "run.accepted"));
  assert(replay.some((event) => event.kind === "run.completed"));
  return {
    projectCreatedRemotely: true,
    backgroundRunCompletedAfterDisconnect: true,
    replayedEvents: replay.length,
  };
}

async function runBenchmarkOnce() {
  // macOS Unix domain sockets have a short path limit. Keep the probe root
  // short while still using a unique temporary directory per run.
  const root = await mkdtemp("/tmp/lumo-hh-");
  let host;
  try {
    host = await spawnHost(root);
    debug("host-ready", host.startupMs);
    const client = await connectHost(host.socketPath);
    const smallPayload = "x".repeat(128);
    const mediumPayload = "x".repeat(4096);
    const inProcessSmall = await measureInProcessRoundTrip(rpcIterations, smallPayload);
    debug("in-process", inProcessSmall.batchElapsedMs);
    const socketSmall = await measureSocketRoundTrip(client, rpcIterations, smallPayload);
    debug("socket-small", socketSmall.batchElapsedMs);
    const socketMedium = await measureSocketRoundTrip(
      client,
      Math.max(200, Math.floor(rpcIterations / 4)),
      mediumPayload,
    );
    debug("socket-medium", socketMedium.batchElapsedMs);
    const fanout = [];
    for (const clientCount of [1, fanoutClients]) {
      const peers = [client];
      for (let index = 1; index < clientCount; index++)
        peers.push(await connectHost(host.socketPath));
      debug("fanout-start", clientCount);
      fanout.push(await measureFanout(peers, eventCount, mediumPayload));
      debug("fanout-done", clientCount);
      for (const peer of peers.slice(1)) peer.close();
    }
    const detached = await measureDetachedRun(host.socketPath);
    debug("detached", detached);
    client.close();
    return {
      hostStartupMs: round(host.startupMs),
      rpc: {
        iterations: rpcIterations,
        payloadBytes: Buffer.byteLength(smallPayload),
        inProcess: inProcessSmall,
        unixSocket: socketSmall,
        overheadPercent: round(
          (socketSmall.averageMs / Math.max(inProcessSmall.averageMs, 0.000001) - 1) * 100,
        ),
      },
      mediumPayloadRpc: {
        iterations: Math.max(200, Math.floor(rpcIterations / 4)),
        payloadBytes: Buffer.byteLength(mediumPayload),
        unixSocket: socketMedium,
      },
      fanout,
      detached,
    };
  } finally {
    if (host) {
      host.child.kill();
      if (host.child.exitCode === null)
        await new Promise((resolvePromise) => host.child.once("exit", resolvePromise));
    }
    await rm(root, { recursive: true, force: true });
  }
}

function summarize(values) {
  const totalMs = values.reduce((sum, value) => sum + value, 0);
  return {
    samples: values.length,
    averageMs: round(totalMs / values.length),
    minMs: round(Math.min(...values)),
    medianMs: round(percentile(values, 0.5)),
    p95Ms: round(percentile(values, 0.95)),
    p99Ms: round(percentile(values, 0.99)),
    maxMs: round(Math.max(...values)),
  };
}

function summarizeNumbers(values) {
  return {
    samples: values.length,
    average: round(values.reduce((sum, value) => sum + value, 0) / values.length),
    min: round(Math.min(...values)),
    median: round(percentile(values, 0.5)),
    p95: round(percentile(values, 0.95)),
    p99: round(percentile(values, 0.99)),
    max: round(Math.max(...values)),
  };
}

async function runBenchmark() {
  const runs = [];
  for (let index = 0; index < repeats; index++) runs.push(await runBenchmarkOnce());
  const result = {
    schema: "lumo-headless-host-performance-v1",
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: platform(),
      arch: arch(),
      cpu: cpus()[0]?.model || "unknown",
    },
    scope:
      "Synthetic Host RPC process-boundary experiment. It measures IPC and event fanout, not Agent inference, SQLite persistence, relay encryption, TUI rendering, or desktop WebView rendering.",
    protocol: "4-byte big-endian length framed JSON over a local Unix socket",
    repeats,
    summary: {
      hostStartupMs: summarize(runs.map((run) => run.hostStartupMs)),
      rpc: {
        iterations: rpcIterations,
        payloadBytes: runs[0].rpc.payloadBytes,
        inProcessAverageMs: summarize(runs.map((run) => run.rpc.inProcess.averageMs)),
        unixSocketAverageMs: summarize(runs.map((run) => run.rpc.unixSocket.averageMs)),
        overheadPercent: summarizeNumbers(runs.map((run) => run.rpc.overheadPercent)),
      },
      mediumPayloadRpc: {
        iterations: runs[0].mediumPayloadRpc.iterations,
        payloadBytes: runs[0].mediumPayloadRpc.payloadBytes,
        unixSocketAverageMs: summarize(
          runs.map((run) => run.mediumPayloadRpc.unixSocket.averageMs),
        ),
      },
      fanout: [1, fanoutClients].map((clientCount) => ({
        clients: clientCount,
        elapsedMs: summarize(
          runs.map((run) => run.fanout.find((entry) => entry.clients === clientCount).elapsedMs),
        ),
        eventRatePerSecond: summarizeNumbers(
          runs.map(
            (run) => run.fanout.find((entry) => entry.clients === clientCount).eventRatePerSecond,
          ),
        ),
      })),
    },
    runs,
    interpretation: {
      backgroundOwnership:
        "Host kept the run after the submitting client closed, and a second client recovered the completed run and event history in every repeat.",
      remoteCreation:
        "A client created a project with no preselected project at Host startup, then submitted the run against the new project in every repeat.",
      performanceBoundary:
        "The measured process and socket overhead should be compared with Agent startup and model latency before changing the runtime architecture.",
    },
  };
  await mkdir(dirname(resolve(output)), { recursive: true });
  await writeFile(resolve(output), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
}

if (mode === "worker") await runHostWorker(process.argv[3]);
else await runBenchmark();
