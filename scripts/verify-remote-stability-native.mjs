// Real isolated Tauri host, production relay and the shared mobile/desktop
// controller. No installed application data or real model calls are used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import { build } from "./lib/build-frontend.mjs";
import { createApp } from "../apps/server/src/app.ts";
import { LocalRelayRouter } from "../apps/server/src/relay-router.ts";
import { pairingLink, encryptPacket, decryptPacket } from "../packages/protocol/index.ts";

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const output = resolve(option("--output", "work/deploy/remote-stability-native"));
const temporaryRoot = option("--temp-root", tmpdir());
await mkdir(output, { recursive: true });
await mkdir(temporaryRoot, { recursive: true });
const temporary = await mkdtemp(join(temporaryRoot, "remote-stability-"));
const identifier = `studio.lumo.qa.remote-stability-${randomUUID()}`;
const qaRoot = join(homedir(), ".lumo/instances", identifier);
const project = join(temporary, "project");
await mkdir(project);
const evidence = {
  passed: false,
  checks: [],
  limitations: ["隔离 macOS 原生应用与本机中继；未模拟蜂窝无线链路或实体手机系统挂起。"],
};
const pass = (name, details = {}) => {
  evidence.checks.push({ name, ...details });
  console.log("PASS", name, JSON.stringify(details));
};
const until = async (check, label, timeout = 30_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (setupFailure) throw Error(setupFailure);
    const result = await check();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw Error(`timeout: ${label}`);
};
class DelayedRelay extends LocalRelayRouter {
  delay = 0;
  desktopJoins = 0;
  mobileJoins = 0;
  controllerHellos = 0;
  muteDesktopReplies = false;
  suppressControllerReady = false;
  suppressDesktopReady = false;
  resumeDesktopAfterJoins = Infinity;
  resumeAfterJoins = Infinity;
  resumeAfterHello = Infinity;
  async join(room, role, receive, close) {
    if (role === "desktop" && ++this.desktopJoins >= this.resumeDesktopAfterJoins) {
      this.suppressDesktopReady = false;
      this.resumeDesktopAfterJoins = Infinity;
    }
    if (role === "mobile" && ++this.mobileJoins >= this.resumeAfterJoins) {
      this.muteDesktopReplies = false;
      this.suppressControllerReady = false;
      this.resumeAfterJoins = Infinity;
    }
    return super.join(
      room,
      role,
      (packet) => {
        if (packet.type === "packet") {
          if (role === "mobile" && room === pairing.room && this.muteDesktopReplies) return;
          if (
            role === "desktop" &&
            room === pairing.room &&
            decryptPacket(pairing.key, pairing.room, packet.payload).type === "hello"
          ) {
            this.controllerHellos++;
            if (this.controllerHellos >= this.resumeAfterHello) {
              this.muteDesktopReplies = false;
              this.resumeAfterHello = Infinity;
            }
          }
        }
        if (packet.type === "packet" && this.delay) setTimeout(() => receive(packet), this.delay);
        else receive(packet);
      },
      close,
    );
  }
}
const router = new DelayedRelay();
const api = await createApp({ database: join(temporary, "relay.sqlite"), relayRouter: router });
await api.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${api.server.address().port}`;
const pairing = {
  ...(await api.inject({ method: "POST", url: "/v1/pairings" })).json(),
  server: origin,
  key: randomBytes(32).toString("base64"),
  trusted: true,
};
const desktopSockets = [];
const bulkReceipts = [];
const responseReceipts = [];
const controllerEvents = [];
const controllerBulkReceipts = [];
let controllerPairing;
let nativeControllerSocket;
api.websocketServer.on("connection", (socket) => {
  let desktop;
  let role;
  const originalSend = socket.send.bind(socket);
  socket.send = (data, ...args) => {
    if (
      ((role === "mobile" && router.suppressControllerReady) ||
        (role === "desktop" && router.suppressDesktopReady)) &&
      JSON.parse(String(data)).type === "ready"
    )
      return;
    return originalSend(data, ...args);
  };
  const relayOnlyPongs = setInterval(() => {
    if (socket.readyState === 1 && role === "mobile" && router.suppressControllerReady)
      originalSend(JSON.stringify({ type: "pong" }));
  }, 1000);
  socket.once("close", () => clearInterval(relayOnlyPongs));
  socket.on("message", (data) => {
    try {
      const envelope = JSON.parse(data.toString());
      if (envelope.type === "auth") role = envelope.role;
      if (
        envelope.type === "auth" &&
        envelope.role === "desktop" &&
        envelope.room === pairing.room
      ) {
        desktop = { socket, generation: desktopSockets.length + 1 };
        desktopSockets.push(desktop);
      }
      if (
        envelope.type === "auth" &&
        envelope.role === "mobile" &&
        envelope.room === controllerPairing?.room
      )
        nativeControllerSocket = socket;
      if (socket === nativeControllerSocket && envelope.type === "packet") {
        const packet = decryptPacket(
          controllerPairing.key,
          controllerPairing.room,
          envelope.payload,
        );
        if (packet.type === "qa_controller_bulk") controllerBulkReceipts.push(packet.id);
      }
      if (!desktop || envelope.type !== "packet") return;
      const packet = decryptPacket(pairing.key, pairing.room, envelope.payload);
      if (packet.type === "qa_bulk")
        bulkReceipts.push({ id: packet.id, generation: desktop.generation });
      if (packet.type === "response")
        responseReceipts.push({ id: packet.id, generation: desktop.generation });
    } catch {
      // The production endpoint owns validation; this listener records QA envelopes only.
    }
  });
});
let ready = false,
  setupFailure,
  native,
  database,
  phone,
  controllerPeer;
const commands = [];
const commandResults = new Map();
const nativeCommands = (batch) =>
  Promise.all(
    batch.map(({ command, args }) => {
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          commandResults.delete(id);
          reject(Error(`native QA command timed out: ${command}`));
        }, 12_000);
        commandResults.set(id, {
          finish(value) {
            clearTimeout(timer);
            if (value.ok) resolve(value.result);
            else reject(Error(value.error));
          },
        });
        commands.push({ id, command, args });
      });
    }),
  );
const server = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const part of request) body += part;
  if (request.url === "/controller-event") controllerEvents.push(JSON.parse(body));
  if (request.url === "/commands") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(commands.splice(0)));
    return;
  }
  if (request.url === "/command-result") {
    const value = JSON.parse(body);
    const pending = commandResults.get(value.id);
    commandResults.delete(value.id);
    pending?.finish(value);
  }
  if (request.url === "/bootstrap") {
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        pairing,
        project,
        command: process.execPath,
        fixture: resolve("apps/desktop/tests/fixtures/remote-availability-peer.mjs"),
        runLog: join(temporary, "runs.jsonl"),
      }),
    );
    return;
  }
  if (request.url === "/ready") ready = true;
  if (request.url === "/error") setupFailure = body;
  response.end("ok");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;

try {
  await writeFile(
    join(temporary, "index.html"),
    '<meta charset="utf-8"><script src="setup.js"></script>',
  );
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      import { initial } from './apps/desktop/src/lib/hub-defaults';
      import { listen } from '@tauri-apps/api/event';
      const invoke = window.__TAURI_INTERNALS__.invoke;
      (async () => { try {
        await listen('device-controller-socket', ({ payload }) => {
          void fetch('${endpoint}/controller-event', { method: 'POST', body: JSON.stringify(payload) });
        });
        const { pairing, project, command, fixture, runLog } = await (await fetch('${endpoint}/bootstrap')).json();
        await invoke('save_state', { snapshot: { ...initial, agents: [{ id: 'fixture', name: 'QA', command,
          args: [fixture], protocol: 'codex', env: { LUMO_QA_RUN_LOG: runLog }, color: '#777', description: 'QA' }],
          profiles: [], providerInstances: [], roles: [], resources: [], plugins: [], sessions: [],
          workspaces: [{ id: 'project', name: 'QA', path: project }], hostEventCursor: 0,
          hostSessionRevision: 0, petEnabled: false } });
        await invoke('remote_credentials', { channel: 'mobile', value: pairing, clear: false });
        const access = await invoke('remote_access_open');
        await invoke('remote_connect', { channel: 'mobile', server: pairing.server, room: pairing.room, accessId: access.id,
          token: pairing.desktopToken, key: pairing.key, connectionId: 'stability-qa' });
        await fetch('${endpoint}/ready', { method: 'POST' });
        document.documentElement.replaceChildren();
        // No React application or remote-relay listener runs in this empty
        // renderer. This loop only lets the isolated harness invoke real IPC.
        while (true) {
          const commands = await (await fetch('${endpoint}/commands')).json();
          await Promise.all(commands.map(async ({ id, command, args }) => {
            let result;
            try { result = { id, ok: true, result: await invoke(command, command === 'remote_send' ? {...args, accessId: access.id} : args) }; }
            catch (error) { result = { id, ok: false, error: String(error) }; }
            await fetch('${endpoint}/command-result', { method: 'POST', body: JSON.stringify(result) });
          }));
          await new Promise(done => setTimeout(done, 60));
        }
      } catch (error) { await fetch('${endpoint}/error', { method: 'POST', body: String(error) }); } })();
    `,
    },
    bundle: true,
    format: "iife",
    outfile: join(temporary, "setup.js"),
  });
  await build({
    entryPoints: [resolve("packages/protocol/device-channel.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: join(temporary, "controller.mjs"),
  });
  const { DeviceChannel } = await import(pathToFileURL(join(temporary, "controller.mjs")));
  phone = new DeviceChannel(
    {
      name: "Stability QA",
      uuid: randomUUID,
      randomBytes: (n) => new Uint8Array(randomBytes(n)),
      createSocket: (url) => new WebSocket(url),
      storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
    },
    false,
  );
  const configFile = join(temporary, "tauri.qa.json");
  await writeFile(
    configFile,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: temporary },
      bundle: { active: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo remote stability QA",
            visible: false,
            backgroundThrottling: "disabled",
          },
        ],
      },
    }),
  );
  await new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        configFile,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? done() : reject(Error(`native build ${code}`))));
  });
  await copyFile(
    resolve("apps/desktop/src-tauri/target/debug/lumo"),
    join(temporary, "native-lumo"),
  );
  native = spawn(join(temporary, "native-lumo"), ["--background"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NO_PROXY: "localhost,127.0.0.1,::1" },
  });
  let nativeLog = "";
  native.stdout.on("data", (part) => {
    nativeLog = (nativeLog + part).slice(-8000);
  });
  native.stderr.on("data", (part) => {
    nativeLog = (nativeLog + part).slice(-8000);
  });
  native.once("error", (error) => {
    setupFailure = String(error);
  });
  native.once("exit", (code) => {
    if (code) setupFailure = `native exit ${code}: ${nativeLog}`;
  });
  await until(() => ready, "native setup", 90_000);
  await phone.connect(pairingLink(origin, pairing.room, pairing.mobileToken, pairing.key));
  await until(() => phone.state.status === "connected", "encrypted handshake");
  const latency = async () => {
    const start = performance.now();
    assert.deepEqual(await phone.request("desktop_ping", {}, 2000), { ok: true });
    return Math.round(performance.now() - start);
  };
  const samples = [];
  for (let i = 0; i < 5; i++) samples.push(await latency());
  pass("未挂载页面远程处理器时，原生层独立响应加密心跳", { roundTripMs: samples });

  router.suppressDesktopReady = true;
  const desktopReadyTarget = router.desktopJoins + 2;
  router.resumeDesktopAfterJoins = desktopReadyTarget;
  const desktopReadyStart = performance.now();
  router.rooms.get(pairing.room).desktop.close(1012, "qa lost desktop ready");
  await until(
    () => router.desktopJoins >= desktopReadyTarget && phone.state.status === "connected",
    "native host recovers when relay pongs hide a missing ready handshake",
    30_000,
  );
  await latency();
  pass("原生被控电脑仅收到中继 pong 而缺少 ready 时按认证截止时间重连", {
    recoveryMs: Math.round(performance.now() - desktopReadyStart),
  });

  router.suppressControllerReady = true;
  router.muteDesktopReplies = true;
  const missingReadyTarget = router.mobileJoins + 2;
  router.resumeAfterJoins = missingReadyTarget;
  const missingReadyStart = performance.now();
  await phone.connect();
  await until(
    () => router.mobileJoins >= missingReadyTarget && phone.state.status === "connected",
    "relay pong cannot hide a missing ready handshake",
    25_000,
  );
  assert.equal(phone.state.authorization, "authorized");
  await latency();
  pass("中继持续 pong 但缺少 ready 时自动恢复连接，配对授权保留", {
    recoveryMs: Math.round(performance.now() - missingReadyStart),
  });

  router.muteDesktopReplies = true;
  const waitingJoins = router.mobileJoins + 1;
  const initialHellos = router.controllerHellos;
  await phone.connect();
  await until(
    () => router.controllerHellos >= initialHellos + 2 && phone.state.status === "waiting",
    "ready arrived but initial encrypted handshake replies were lost",
  );
  router.resumeAfterHello = router.controllerHellos + 1;
  const helloRetryStart = performance.now();
  await until(
    () => phone.state.status === "connected",
    "waiting peer recovers by retrying hello on the existing relay socket",
    25_000,
  );
  assert.equal(router.mobileJoins, waitingJoins);
  assert.equal(phone.state.authorization, "authorized");
  await latency();
  pass("ready 后首次加密握手回包丢失时重发 hello，在原中继连接恢复", {
    retryMs: Math.round(performance.now() - helloRetryStart),
    reconnectsWhileWaiting: 0,
  });

  database = new DatabaseSync(join(qaRoot, "host-runtime", "host.sqlite"));
  database.exec("BEGIN IMMEDIATE");
  let settled = false;
  const args = {
    requestId: randomUUID(),
    agentId: "fixture",
    workspaceId: "project",
    text: "请完成隔离后台验证",
  };
  const pending = phone.request("native_run", args, 6000).finally(() => {
    settled = true;
  });
  await new Promise((done) => setTimeout(done, 250));
  const catalogResults = Promise.allSettled(
    Array.from({ length: 20 }, () => phone.request("native_catalog")),
  );
  await new Promise((done) => setTimeout(done, 250));
  const busyLatency = await latency();
  assert.equal(settled, false, "task admission did not encounter the SQLite writer lock");
  // Redis can repeat presence on its periodic ownership refresh. A repeated
  // connected event is not evidence that the authenticated peer changed.
  router.rooms.get(pairing.room).desktop.receive({ type: "peer_connected" });
  await new Promise((done) => setTimeout(done, 100));
  database.exec("COMMIT");
  const receipt = await pending;
  assert(receipt.accepted);
  pass("重复在线通知保留已认证对端及进行中请求的回执");
  pass("SQLite 写锁阻塞任务受理时，心跳仍及时响应", { roundTripMs: busyLatency });
  const results = await catalogResults;
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(rejected.length, 5);
  assert(rejected.every((result) => String(result.reason).includes("较多请求")));
  assert.equal(phone.state.status, "connected");
  pass("20 个并发目录请求受限时返回繁忙，连接与心跳继续工作", {
    accepted: results.length - rejected.length,
    busy: rejected.length,
  });
  const replayed = await phone.request("native_run", args);
  assert.equal(replayed.id, receipt.id);
  assert(replayed.replayed);
  pass("原任务请求 ID 保持幂等，不重复派发");

  database.exec("BEGIN IMMEDIATE");
  const interruptedArgs = { ...args, requestId: randomUUID() };
  const interrupted = phone.request("native_run", interruptedArgs).then(
    (result) => ({ result }),
    (error) => ({ error: String(error) }),
  );
  await new Promise((done) => setTimeout(done, 250));
  router.rooms.get(pairing.room).desktop.close(1012, "qa interrupted admission");
  await until(() => phone.state.status !== "connected", "admission disconnection");
  database.exec("COMMIT");
  assert("error" in (await interrupted));
  await until(() => phone.state.status === "connected", "admission recovery");
  const completedAfterDisconnect = await until(
    async () => {
      const { tasks } = await phone.request("native_tasks");
      return tasks.find(
        (task) => task.id !== receipt.id && task.result?.text.includes("RECOVERY_COMPLETE"),
      );
    },
    "admitted task completes without controller response",
    60_000,
  );
  const reconciled = await phone.request("native_run", interruptedArgs);
  assert(reconciled.replayed);
  assert.equal(reconciled.id, completedAfterDisconnect.id);
  pass("任务受理期间电脑断线，原任务继续完成，重连按原请求 ID 核对");

  router.delay = 250;
  const delayed = await latency();
  assert(delayed >= 450);
  assert.equal(phone.state.status, "connected");
  router.delay = 0;
  pass("双向各延迟 250ms 后仍可操作", { roundTripMs: delayed });

  for (const role of ["desktop", "mobile"]) {
    const started = performance.now();
    router.rooms
      .get(pairing.room)
      [role].close(
        role === "mobile" ? 1008 : 1012,
        role === "mobile" ? "rate limit" : "qa network reset",
      );
    await until(() => phone.state.status !== "connected", `${role} disconnection`);
    await until(() => phone.state.status === "connected", `${role} recovery`);
    assert.equal(phone.state.authorization, "authorized");
    await latency();
    pass(`${role === "desktop" ? "电脑网络中断" : "控制端临时限流"}后自动恢复`, {
      recoveryMs: Math.round(performance.now() - started),
    });
  }
  phone.setActive(false);
  phone.setActive(true);
  await until(() => phone.state.status === "connected", "foreground recovery");
  await latency();
  pass("后台快速切回前台后自动恢复");

  await until(
    async () => {
      const { tasks } = await phone.request("native_tasks");
      return tasks.find(
        (task) => task.id === receipt.id && task.result?.text.includes("RECOVERY_COMPLETE"),
      );
    },
    "original task completion",
    60_000,
  );
  const executions = (await readFile(join(temporary, "runs.jsonl"), "utf8")).trim().split("\n");
  assert.equal(executions.length, 2);
  pass("两个原任务均实际完成，重连与重复请求未增加执行次数", {
    tasks: 2,
    executions: executions.length,
  });

  // Inject through the actual desktop socket while bypassing only the relay's
  // per-minute application budget. These authenticated no-op envelopes exercise
  // a long-lived native peer without dispatching any user task or model call.
  const replayId = randomUUID();
  const replayPacket = {
    type: "packet",
    payload: encryptPacket(
      pairing.key,
      pairing.room,
      { type: "request", id: replayId, method: "desktop_ping", args: {} },
      (n) => new Uint8Array(randomBytes(n)),
    ),
  };
  const currentDesktop = () => router.rooms.get(pairing.room)?.desktop;
  const nonceGeneration = router.desktopJoins;
  currentDesktop().receive(replayPacket);
  await until(
    () => responseReceipts.some((receipt) => receipt.id === replayId),
    "first authenticated ping before nonce pressure",
  );
  for (let i = 0; i < 4100; i++) {
    currentDesktop().receive({
      type: "packet",
      payload: encryptPacket(
        pairing.key,
        pairing.room,
        { type: "qa_nonce_pressure", index: i },
        (n) => new Uint8Array(randomBytes(n)),
      ),
    });
    if (i % 64 === 63) await new Promise((done) => setImmediate(done));
  }
  currentDesktop().receive(replayPacket);
  await latency();
  assert.equal(router.desktopJoins, nonceGeneration);
  assert.equal(responseReceipts.filter((receipt) => receipt.id === replayId).length, 1);
  pass("单连接处理 4100 个唯一加密包后仍在线，早期有效 nonce 的重放仍被拒绝", {
    uniquePackets: 4100,
    connectionGeneration: nonceGeneration,
    replayResponses: 1,
  });

  const bulk = (prefix, count = 32) =>
    Array.from({ length: count }, (_, i) => ({
      command: "remote_send",
      args: {
        channel: "mobile",
        packet: encryptPacket(
          pairing.key,
          pairing.room,
          { type: "qa_bulk", id: `${prefix}-${i}`, data: "b".repeat(384 * 1024) },
          (n) => new Uint8Array(randomBytes(n)),
        ),
      },
    }));

  const briefSocket = desktopSockets.at(-1);
  const briefGeneration = router.desktopJoins;
  briefSocket.socket._socket.pause();
  const briefPrefix = randomUUID();
  let resumeBrief;
  try {
    const sending = nativeCommands(bulk(briefPrefix));
    resumeBrief = setTimeout(() => briefSocket.socket._socket.resume(), 2500);
    const start = performance.now();
    const ping = phone.request("desktop_ping", {}, 8000);
    await sending;
    assert.deepEqual(await ping, { ok: true });
    await until(
      () => bulkReceipts.filter((receipt) => receipt.id.startsWith(briefPrefix)).length === 32,
      "briefly blocked native bulk writes drain",
    );
    assert.equal(router.desktopJoins, briefGeneration);
    assert.equal(phone.state.status, "connected");
    pass("桌面上行暂停读取 2.5 秒与 16MiB 加密大包压力后连接保持，心跳及写入恢复", {
      pauseMs: 2500,
      encryptedPackets: 32,
      plainPayloadBytes: 32 * 384 * 1024,
      pingMs: Math.round(performance.now() - start),
    });
  } finally {
    clearTimeout(resumeBrief);
    briefSocket.socket._socket.resume();
  }

  const stalledSocket = desktopSockets.at(-1);
  const stalledGeneration = router.desktopJoins;
  const stalledPrefix = randomUUID();
  stalledSocket.socket._socket.pause();
  const stallStart = performance.now();
  try {
    await nativeCommands(bulk(stalledPrefix));
    await until(
      () => router.desktopJoins > stalledGeneration,
      "actual non-writable uplink times out and establishes a fresh native connection",
      25_000,
    );
  } finally {
    stalledSocket.socket._socket.resume();
  }
  await until(() => phone.state.status === "connected", "uplink pressure recovery");
  await latency();
  assert.equal(phone.state.authorization, "authorized");
  assert.equal(
    bulkReceipts.filter(
      (receipt) =>
        receipt.id.startsWith(stalledPrefix) && receipt.generation > stalledSocket.generation,
    ).length,
    0,
  );
  pass("真实不可写链路超时后恢复授权连接，旧连接积压包不会回放到新连接", {
    recoveryMs: Math.round(performance.now() - stallStart),
    queuedPackets: 32,
    stalePacketsOnNewConnection: 0,
  });

  controllerPairing = {
    ...(await api.inject({ method: "POST", url: "/v1/pairings" })).json(),
    key: randomBytes(32).toString("base64"),
  };
  controllerPeer = new WebSocket(origin.replace(/^http/, "ws") + "/v1/relay");
  let controllerPeerReady = false;
  controllerPeer.on("open", () =>
    controllerPeer.send(
      JSON.stringify({
        type: "auth",
        role: "desktop",
        room: controllerPairing.room,
        token: controllerPairing.desktopToken,
      }),
    ),
  );
  controllerPeer.on("message", (data) => {
    const envelope = JSON.parse(data.toString());
    if (envelope.type === "ready") controllerPeerReady = true;
  });
  controllerPeer.on("error", (error) => {
    setupFailure = `isolated controller peer: ${error}`;
  });
  await until(() => controllerPeerReady, "isolated computer-controller peer ready");
  const controllerId = randomUUID();
  await nativeCommands([
    {
      command: "device_socket_open",
      args: { id: controllerId, url: origin.replace(/^http/, "ws") + "/v1/relay" },
    },
  ]);
  await nativeCommands([
    {
      command: "device_socket_send",
      args: {
        id: controllerId,
        text: JSON.stringify({
          type: "auth",
          role: "mobile",
          room: controllerPairing.room,
          token: controllerPairing.mobileToken,
        }),
      },
    },
  ]);
  await until(
    () =>
      controllerEvents.some(
        (event) =>
          event.id === controllerId && event.text && JSON.parse(event.text).type === "ready",
      ),
    "native controller socket authentication",
  );
  await nativeCommands(
    Array.from({ length: 32 }, (_, index) => ({
      command: "device_socket_send",
      args: {
        id: controllerId,
        text: JSON.stringify({
          type: "packet",
          payload: encryptPacket(
            controllerPairing.key,
            controllerPairing.room,
            { type: "qa_controller_bulk", id: `small-${index}`, data: "small business packet" },
            (n) => new Uint8Array(randomBytes(n)),
          ),
        }),
      },
    })),
  );
  await until(() => controllerBulkReceipts.length === 32, "native small business packet burst");
  assert.equal(new Set(controllerBulkReceipts).size, 32);
  assert(!controllerEvents.some((event) => event.id === controllerId && event.code));
  controllerBulkReceipts.length = 0;
  pass("跨电脑原生控制端突发发送 32 个短业务包，心跳保留队列不被占用且连接保持");
  nativeControllerSocket._socket.pause();
  let releaseController;
  try {
    // The rescue timer bounds the failure case. A working native reader must
    // emit the probe before this timer resumes TCP reads on the write side.
    releaseController = setTimeout(() => nativeControllerSocket._socket.resume(), 7000);
    const largeFrames = Array.from({ length: 32 }, (_, index) => ({
      command: "device_socket_send",
      args: {
        id: controllerId,
        text: JSON.stringify({
          type: "packet",
          payload: encryptPacket(
            controllerPairing.key,
            controllerPairing.room,
            { type: "qa_controller_bulk", id: index, data: "c".repeat(384 * 1024) },
            (n) => new Uint8Array(randomBytes(n)),
          ),
        }),
      },
    }));
    await nativeCommands(largeFrames);
    const probeId = randomUUID();
    const probeStart = performance.now();
    controllerPeer.send(
      JSON.stringify({
        type: "packet",
        payload: encryptPacket(
          controllerPairing.key,
          controllerPairing.room,
          { type: "qa_controller_probe", id: probeId },
          (n) => new Uint8Array(randomBytes(n)),
        ),
      }),
    );
    await until(
      () =>
        controllerEvents.some((event) => {
          if (event.id !== controllerId || !event.text) return false;
          const envelope = JSON.parse(event.text);
          return (
            envelope.type === "packet" &&
            decryptPacket(controllerPairing.key, controllerPairing.room, envelope.payload).id ===
              probeId
          );
        }),
      "native computer controller reads a probe while its upstream writer is blocked",
      1500,
    );
    assert(
      nativeControllerSocket._socket.isPaused(),
      "the upstream resumed before the duplex assertion",
    );
    const probeMs = Math.round(performance.now() - probeStart);
    clearTimeout(releaseController);
    nativeControllerSocket._socket.resume();
    await until(
      () => controllerBulkReceipts.length === 32,
      "computer controller large frame queue drains after resume",
    );
    pass("跨电脑原生控制端写入受阻时仍持续读取，恢复后大包完整排空", {
      probeWhileWriterBlockedMs: probeMs,
      encryptedPackets: 32,
      plainPayloadBytes: 32 * 384 * 1024,
    });
  } finally {
    clearTimeout(releaseController);
    nativeControllerSocket._socket.resume();
    await nativeCommands([{ command: "device_socket_close", args: { id: controllerId } }]);
  }

  const diagnostics = [];
  const { readdir } = await import("node:fs/promises");
  for (const name of await readdir(join(qaRoot, "logs"))) {
    if (!name.endsWith(".jsonl")) continue;
    for (const line of (await readFile(join(qaRoot, "logs", name), "utf8")).trim().split("\n")) {
      const event = JSON.parse(line);
      if (event.operation.startsWith("remote_relay_")) diagnostics.push(event.operation);
    }
  }
  assert(diagnostics.includes("remote_relay_connected"));
  assert(diagnostics.includes("remote_relay_disconnected"));
  assert(diagnostics.includes("remote_relay_write_timeout"));
  pass("连接恢复与断线原因写入元数据诊断日志", { operations: diagnostics });
  evidence.passed = true;
} catch (error) {
  evidence.error = String(error);
  throw error;
} finally {
  try {
    database?.exec("ROLLBACK");
  } catch {
    /* No active transaction. */
  }
  database?.close();
  nativeControllerSocket?._socket?.resume();
  controllerPeer?.close();
  for (const { socket } of desktopSockets) socket._socket?.resume();
  await phone?.forget();
  if (native && native.exitCode === null) {
    const exited = new Promise((done) => native.once("exit", done));
    native.kill("SIGTERM");
    await exited;
  }
  await api.close();
  await new Promise((done) => server.close(done));
  await writeFile(join(output, "result.json"), JSON.stringify(evidence, null, 2));
  await rm(temporary, { recursive: true, force: true });
  await rm(qaRoot, { recursive: true, force: true });
}
