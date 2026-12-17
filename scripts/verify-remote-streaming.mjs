// Production opaque relay + shared DeviceChannel/coalesceBroadcast over real
// WebSockets. The desktop driver simulates renderer IPC admission, without React.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { WebSocket } from "ws";
import { createApp } from "../apps/server/src/app.ts";
import { LocalRelayRouter } from "../apps/server/src/relay-router.ts";
import { decryptPacket, encryptPacket, pairingLink } from "../packages/protocol/index.ts";

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const output = resolve(option("--output", "work/deploy/remote-streaming"));
const temporaryRoot = option("--temp-root", tmpdir());
const receiptTimeout = 12_000;
const broadcastDelay = 750;
const payloadBytes = 192 * 1024;
await mkdir(output, { recursive: true });
await mkdir(temporaryRoot, { recursive: true });
const temporary = await mkdtemp(join(temporaryRoot, "remote-streaming-"));
const deadline = Date.now() + 60_000;
const evidence = {
  passed: false,
  receiptTimeoutMs: receiptTimeout,
  broadcastDelayMs: broadcastDelay,
  payloadBytes,
  checks: [],
  limitations: [
    "真实本机TCP/WebSocket与生产不透明中继；移动接收端使用共享生产DeviceChannel。",
    "桌面模拟驱动调用生产coalesceBroadcast并模拟快速IPC入队，未挂载完整React，也未启动Rust宿主。",
    "未覆盖实体手机系统挂起、蜂窝网络或公网中继的长期稳定性。",
  ],
};
let api;
let phone;
let failure;
const sockets = new Set();
const drivers = [];
const replacementControllers = [];
const pass = (name, details) => {
  evidence.checks.push({ name, ...details });
  console.log("PASS", name, JSON.stringify(details));
};
const until = async (check, label, timeout = 8000) => {
  const expires = Math.min(deadline, Date.now() + timeout);
  while (Date.now() < expires) {
    if (failure) throw failure;
    const result = check();
    if (result) return result;
    await delay(20);
  }
  throw Error(`timeout: ${label}`);
};
const track = (socket) => {
  sockets.add(socket);
  socket.on("error", (error) => {
    failure ||= Error(`WebSocket transport: ${error.message}`);
  });
  return socket;
};
const finishWithin = async (promise, milliseconds) => {
  let timer;
  try {
    await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("cleanup deadline exceeded")), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

try {
  const sharedModule = join(temporary, "shared.mjs");
  await build({
    stdin: {
      contents: `export { DeviceChannel } from './packages/protocol/device-channel.ts';
export { coalesceBroadcast } from './apps/desktop/src/lib/remote-broadcast.ts';`,
      resolveDir: resolve("."),
      loader: "ts",
    },
    outfile: sharedModule,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { DeviceChannel, coalesceBroadcast } = await import(pathToFileURL(sharedModule));
  api = await createApp({
    database: join(temporary, "relay.sqlite"),
    relayRouter: new LocalRelayRouter(),
  });
  await api.listen({ host: "127.0.0.1", port: 0 });
  const origin = `http://127.0.0.1:${api.server.address().port}`;
  const relayUrl = origin.replace(/^http/, "ws") + "/v1/relay";
  const pairing = async () => ({
    ...(await api.inject({ method: "POST", url: "/v1/pairings" })).json(),
    key: randomBytes(32).toString("base64"),
  });
  const wire = (config, value) =>
    JSON.stringify({
      type: "packet",
      payload: encryptPacket(
        config.key,
        config.room,
        value,
        (length) => new Uint8Array(randomBytes(length)),
      ),
    });
  const body = (config, raw) => {
    const envelope = JSON.parse(String(raw));
    return envelope.type === "packet"
      ? decryptPacket(config.key, config.room, envelope.payload)
      : envelope;
  };
  const makeDesktop = async (config) => {
    const socket = track(new WebSocket(relayUrl));
    const driver = {
      socket,
      revision: 0,
      ready: false,
      negotiated: undefined,
      peerDisconnects: 0,
      transmissions: [],
      confirmations: [],
      outstanding: new Set(),
      maxOutstanding: 0,
      enqueueMs: [],
      broadcast: undefined,
    };
    drivers.push(driver);
    const send = (value) => socket.send(wire(config, value));
    driver.broadcast = coalesceBroadcast(
      async (receiptId) => {
        const value = {
          type: "snapshot",
          ...(receiptId ? { receiptId } : {}),
          result: {
            selectedSessionId: "stream-session",
            sessions: [
              {
                id: "stream-session",
                name: "Streaming QA",
                agentId: "qa",
                workspaceId: "",
                mode: "single",
                status: "running",
                created: 1,
                detailVersion: `stream:${driver.revision}`,
                messageView: "full",
                messageTotal: 1,
                messages: [
                  {
                    id: "stream-message",
                    name: "QA Agent",
                    role: "assistant",
                    status: "streaming",
                    time: 1,
                    text: `revision:${driver.revision}\n` + "s".repeat(payloadBytes),
                  },
                ],
              },
            ],
            agents: [],
            workspaces: [],
            updated: driver.revision,
          },
        };
        const encoded = wire(config, value);
        driver.transmissions.push({
          revision: driver.revision,
          receiptId,
          at: performance.now(),
          encodedBytes: Buffer.byteLength(encoded),
        });
        if (receiptId) driver.outstanding.add(receiptId);
        driver.maxOutstanding = Math.max(driver.maxOutstanding, driver.outstanding.size);
        // This deliberately models remote_send reporting only local admission:
        // do not await the socket write callback or the receiver's acknowledgement.
        const started = performance.now();
        socket.send(encoded);
        driver.enqueueMs.push(performance.now() - started);
      },
      broadcastDelay,
      receiptTimeout,
    );
    socket.on("open", () =>
      socket.send(
        JSON.stringify({
          type: "auth",
          role: "desktop",
          room: config.room,
          token: config.desktopToken,
        }),
      ),
    );
    socket.on("message", (raw) => {
      try {
        const value = body(config, raw);
        if (value.type === "ready") driver.ready = true;
        if (value.type === "peer_disconnected") {
          driver.peerDisconnects++;
          driver.broadcast.cancel();
          driver.negotiated = undefined;
          driver.outstanding.clear();
        }
        if (value.type === "hello") {
          driver.negotiated = value.capabilities?.includes("snapshot_ack") === true;
          driver.broadcast.negotiate(driver.negotiated);
          send({ type: "consent", allowed: true });
          driver.broadcast.schedule();
        }
        if (value.type === "snapshot_ack") {
          driver.confirmations.push(value.id);
          driver.outstanding.delete(value.id);
          driver.broadcast.confirm(value.id);
        }
        if (value.type === "request")
          send({
            type: "response",
            id: value.id,
            result: value.method === "availability_status" ? { settings: {} } : { ok: true },
          });
      } catch (error) {
        failure ||= error;
      }
    });
    await until(() => driver.ready, "desktop relay authentication");
    return driver;
  };

  const config = await pairing();
  const desktop = await makeDesktop(config);
  const mobileSockets = [];
  const ackLoss = { dropNext: false, dropped: undefined, held: undefined, holdFollowing: false };
  phone = new DeviceChannel(
    {
      name: "Streaming QA phone",
      uuid: randomUUID,
      randomBytes: (length) => new Uint8Array(randomBytes(length)),
      storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
      createSocket(url) {
        const socket = track(new WebSocket(url));
        const originalSend = socket.send.bind(socket);
        // Fault injection stays at the endpoint. The production relay keeps
        // forwarding opaque encrypted envelopes and never decodes application data.
        socket.send = (raw, ...args) => {
          const message = body(config, raw);
          if (message.type === "snapshot_ack") {
            if (ackLoss.dropNext) {
              ackLoss.dropNext = false;
              ackLoss.dropped = { raw, id: message.id, send: originalSend };
              return;
            }
            if (ackLoss.holdFollowing && !ackLoss.held) {
              ackLoss.held = { raw, id: message.id, send: originalSend };
              return;
            }
          }
          return originalSend(raw, ...args);
        };
        mobileSockets.push(socket);
        return socket;
      },
    },
    false,
  );
  await phone.connect(pairingLink(origin, config.room, config.mobileToken, config.key));
  await until(
    () =>
      desktop.negotiated &&
      phone.state.status === "connected" &&
      desktop.transmissions.length === 1 &&
      desktop.outstanding.size === 0,
    "negotiated baseline snapshot applied and acknowledged",
  );
  pass("shared controller negotiates snapshot acknowledgements over the production relay", {
    mobileConnections: mobileSockets.length,
    initialSnapshotBytes: desktop.transmissions[0].encodedBytes,
  });

  const socket = mobileSockets[0];
  const pausedBaseline = desktop.transmissions.length;
  const pauseStarted = performance.now();
  socket._socket.pause();
  for (let revision = 1; revision <= 500; revision++) {
    desktop.revision = revision;
    desktop.broadcast.schedule();
    await delay(Math.max(0, pauseStarted + revision * 8 - performance.now()));
  }
  const pausedMs = performance.now() - pauseStarted;
  const pausedPackets = desktop.transmissions.length - pausedBaseline;
  assert.equal(pausedPackets, 1, "streaming changes escaped the receiver acknowledgement gate");
  assert.equal(desktop.outstanding.size, 1);
  assert.equal(
    phone.state.snapshot.updated,
    0,
    "paused TCP reader unexpectedly applied a snapshot",
  );
  assert.equal(mobileSockets.length, 1);
  const admittedMs = desktop.enqueueMs.at(-1);
  assert(admittedMs < 500, "local admission unexpectedly waited for the paused mobile receiver");
  socket._socket.resume();
  await until(
    () => phone.state.snapshot.updated === 500 && desktop.outstanding.size === 0,
    "resume applies only the latest coalesced successor",
  );
  assert.equal(desktop.transmissions.length - pausedBaseline, 2);
  pass("500 stream changes during a four-second TCP pause retain one unconfirmed snapshot", {
    updates: 500,
    tcpPauseMs: Math.round(pausedMs),
    snapshotsSentWhilePaused: pausedPackets,
    snapshotsIncludingLatestAfterResume: desktop.transmissions.length - pausedBaseline,
    unconfirmedWhilePaused: 1,
    simulatedIpcAdmissionMs: Number(admittedMs.toFixed(3)),
    latestRevisionAfterResume: phone.state.snapshot.updated,
    mobileConnections: mobileSockets.length,
  });

  ackLoss.dropNext = true;
  desktop.revision = 501;
  desktop.broadcast.schedule();
  await until(() => ackLoss.dropped, "one encrypted snapshot acknowledgement is lost");
  const lostSnapshot = desktop.transmissions.at(-1);
  const lostCount = desktop.transmissions.length;
  ackLoss.holdFollowing = true;
  for (let revision = 502; revision <= 600; revision++) {
    desktop.revision = revision;
    desktop.broadcast.schedule();
  }
  await until(
    () => ackLoss.held,
    "receipt timeout sends the newest revision on the original socket",
    16_000,
  );
  assert.equal(phone.state.snapshot.updated, 600);
  assert.equal(desktop.transmissions.length, lostCount + 1);
  assert.notEqual(ackLoss.held.id, ackLoss.dropped.id);
  assert.equal(desktop.outstanding.size, 2);
  assert(desktop.maxOutstanding <= 2);
  assert.equal(mobileSockets.length, 1);
  const timeoutRecoveryMs = performance.now() - lostSnapshot.at;
  assert(timeoutRecoveryMs >= receiptTimeout);
  assert(timeoutRecoveryMs < receiptTimeout + 4000);
  pass("one lost encrypted acknowledgement recovers the latest revision without reconnecting", {
    timeoutRecoveryMs: Math.round(timeoutRecoveryMs),
    latestRevision: phone.state.snapshot.updated,
    snapshotsIssuedAfterLostAck: desktop.transmissions.length - lostCount,
    maxUnconfirmedIncludingLostReceipt: desktop.maxOutstanding,
    mobileConnections: mobileSockets.length,
  });

  desktop.revision = 601;
  desktop.broadcast.schedule();
  const beforeStaleAck = desktop.transmissions.length;
  ackLoss.dropped.send(ackLoss.dropped.raw);
  await until(
    () => desktop.confirmations.includes(ackLoss.dropped.id),
    "old encrypted acknowledgement crosses the real relay",
  );
  await delay(broadcastDelay + 150);
  assert.equal(desktop.transmissions.length, beforeStaleAck, "old receipt released its successor");
  assert.equal(phone.state.snapshot.updated, 600);
  ackLoss.holdFollowing = false;
  ackLoss.held.send(ackLoss.held.raw);
  await until(
    () => phone.state.snapshot.updated === 601 && desktop.outstanding.size === 0,
    "the matching current acknowledgement releases the latest successor",
  );
  assert.equal(desktop.transmissions.length, beforeStaleAck + 1);
  pass("an old encrypted acknowledgement cannot release the newer pending snapshot", {
    staleReceipt: ackLoss.dropped.id,
    currentReceipt: ackLoss.held.id,
    snapshotsReleasedByStaleAck: 0,
    latestRevisionAfterMatchingAck: phone.state.snapshot.updated,
  });

  const legacyConfig = await pairing();
  const legacyDesktop = await makeDesktop(legacyConfig);
  const legacy = track(new WebSocket(relayUrl));
  const legacySnapshots = [];
  let helloSent = false;
  legacy.on("open", () =>
    legacy.send(
      JSON.stringify({
        type: "auth",
        role: "mobile",
        room: legacyConfig.room,
        token: legacyConfig.mobileToken,
      }),
    ),
  );
  legacy.on("message", (raw) => {
    try {
      const value = body(legacyConfig, raw);
      if (value.type === "ready" && !helloSent) {
        helloSent = true;
        legacy.send(wire(legacyConfig, { type: "hello", name: "Legacy QA phone" }));
      }
      if (value.type === "snapshot") legacySnapshots.push(value);
    } catch (error) {
      failure ||= error;
    }
  });
  await until(
    () => legacySnapshots.length === 1,
    "legacy baseline without acknowledgement capability",
  );
  legacyDesktop.revision = 1;
  legacyDesktop.broadcast.schedule();
  await until(() => legacySnapshots.length === 2, "legacy successor without any acknowledgement");
  assert.equal(legacyDesktop.negotiated, false);
  assert(legacySnapshots.every((snapshot) => snapshot.receiptId === undefined));
  assert.equal(legacyDesktop.confirmations.length, 0);
  assert.equal(legacySnapshots.at(-1).result.updated, 1);
  pass(
    "legacy clients without the capability keep receiving snapshots without sending acknowledgements",
    {
      snapshots: legacySnapshots.length,
      acknowledgementsSent: 0,
      receiptIdsAttached: 0,
      latestRevision: legacySnapshots.at(-1).result.updated,
    },
  );
  assert.equal(phone.state.status, "connected");
  assert.equal(mobileSockets.length, 1);

  const replacementConfig = await pairing();
  const replacementDesktop = await makeDesktop(replacementConfig);
  const makeReplacementController = (name) => {
    const controller = { channel: undefined, socket: undefined, heldAck: undefined, holding: true };
    controller.channel = new DeviceChannel(
      {
        name,
        uuid: randomUUID,
        randomBytes: (length) => new Uint8Array(randomBytes(length)),
        storage: {
          getItem: async () => null,
          setItem: async () => {},
          removeItem: async () => {},
        },
        createSocket(url) {
          const socket = track(new WebSocket(url));
          const originalSend = socket.send.bind(socket);
          controller.socket = socket;
          controller.sendRaw = originalSend;
          socket.send = (raw, ...args) => {
            const value = body(replacementConfig, raw);
            if (controller.holding && value.type === "snapshot_ack") {
              controller.heldAck = { raw, id: value.id };
              return;
            }
            return originalSend(raw, ...args);
          };
          return socket;
        },
      },
      false,
    );
    replacementControllers.push(controller.channel);
    return controller;
  };
  const replacementLink = pairingLink(
    origin,
    replacementConfig.room,
    replacementConfig.mobileToken,
    replacementConfig.key,
  );
  const controllerA = makeReplacementController("Controller A");
  await controllerA.channel.connect(replacementLink);
  await until(
    () => controllerA.heldAck && replacementDesktop.outstanding.size === 1,
    "controller A holds its snapshot acknowledgement",
  );
  const heldByA = controllerA.heldAck;
  const originalTransmissions = replacementDesktop.transmissions.length;
  replacementDesktop.revision = 801;
  const replacementStarted = performance.now();
  const controllerB = makeReplacementController("Controller B");
  await controllerB.channel.connect(replacementLink);
  await until(
    () => controllerB.heldAck && controllerB.channel.state.snapshot.updated === 801,
    "a real controller replacement receives its first snapshot without the old receipt timeout",
    5000,
  );
  const firstSnapshotAfterReplacementMs = performance.now() - replacementStarted;
  assert(firstSnapshotAfterReplacementMs < 5000);
  assert(firstSnapshotAfterReplacementMs < receiptTimeout);
  assert.equal(replacementDesktop.peerDisconnects, 1);
  assert.equal(replacementDesktop.transmissions.length, originalTransmissions + 1);
  assert.notEqual(controllerB.heldAck.id, heldByA.id);
  assert.equal(replacementDesktop.outstanding.size, 1);
  await until(() => controllerA.channel.state.status === "offline", "controller A is replaced");
  replacementDesktop.revision = 802;
  replacementDesktop.broadcast.schedule();
  const beforeOldControllerAck = replacementDesktop.transmissions.length;
  // The old encrypted ACK was never forwarded. Inject its actual bytes through
  // B's socket to test the receiver receipt fence, beyond the relay owner fence.
  controllerB.sendRaw(heldByA.raw);
  await until(
    () => replacementDesktop.confirmations.includes(heldByA.id),
    "controller A's late encrypted receipt reaches the host after replacement",
  );
  await delay(broadcastDelay + 150);
  assert.equal(replacementDesktop.transmissions.length, beforeOldControllerAck);
  assert.equal(controllerB.channel.state.snapshot.updated, 801);
  controllerB.holding = false;
  controllerB.sendRaw(controllerB.heldAck.raw);
  await until(
    () =>
      controllerB.channel.state.snapshot.updated === 802 &&
      replacementDesktop.outstanding.size === 0,
    "controller B's matching receipt releases its latest snapshot",
  );
  assert.equal(replacementDesktop.transmissions.length, beforeOldControllerAck + 1);
  pass("a new controller replaces the old peer without waiting for its held acknowledgement", {
    firstSnapshotAfterReplacementMs: Math.round(firstSnapshotAfterReplacementMs),
    explicitPeerDisconnects: replacementDesktop.peerDisconnects,
    oldControllerStatus: controllerA.channel.state.status,
    newControllerStatus: controllerB.channel.state.status,
    oldControllerReceipt: heldByA.id,
    newControllerReceipt: controllerB.heldAck.id,
    snapshotsReleasedByOldControllerReceipt: 0,
    latestRevision: controllerB.channel.state.snapshot.updated,
  });
  evidence.passed = true;
} catch (error) {
  evidence.error = error.stack || String(error);
  process.exitCode = 1;
  console.error(evidence.error);
} finally {
  for (const driver of drivers) driver.broadcast?.cancel();
  await phone?.forget().catch(() => {});
  await Promise.allSettled(replacementControllers.map((controller) => controller.forget()));
  for (const socket of sockets) {
    socket._socket?.resume();
    socket.terminate();
  }
  if (api) {
    for (const socket of api.websocketServer.clients) socket.terminate();
    await finishWithin(api.close(), 5000).catch((error) => {
      evidence.cleanupError = error.message;
      evidence.passed = false;
      process.exitCode = 1;
    });
  }
  await rm(temporary, { recursive: true, force: true });
  evidence.completedAt = new Date().toISOString();
  await writeFile(join(output, "verification.json"), JSON.stringify(evidence, null, 2) + "\n");
  const checks = evidence.checks
    .map((check) => `- ${check.name}\n  ${JSON.stringify(check)}`)
    .join("\n");
  await writeFile(
    join(output, "report.md"),
    `# 实际 WebSocket 流式快照验收\n\n结果：${evidence.passed ? "通过" : "失败"}。\n\n${checks}\n\n` +
      `使用生产 coalesceBroadcast、DeviceChannel、createApp 和 LocalRelayRouter；传输经过真实本机 TCP/WebSocket 与端到端加密。中继保持生产不透明转发实现。\n\n` +
      `桌面模拟驱动模拟快速 IPC 入队，没有挂载完整 React，也没有重启或更新已安装应用。此次不重复 Rust 原生 TCP 验收。\n\n` +
      `故障注入：手机 TCP 暂停读取约 4 秒；500 次流式状态更新；每个快照包含 192 KiB 正文；丢弃一次加密确认；暂存后继确认并注入迟到旧确认；旧客户端不声明能力；两条真实控制端连接使用同一配对替换并验证旧确认隔离。\n\n` +
      `本测试把确认等待上限注入为 12000ms，以验证等待结束后的恢复路径。生产默认值为 60000ms。\n\n` +
      `未覆盖实体手机系统挂起、蜂窝网络或公网服务长时间运行。临时数据库和构建文件已清理。\n` +
      (evidence.error ? `\n错误：\n\n${evidence.error}\n` : ""),
  );
}
