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
import { pairingLink } from "../packages/protocol/index.ts";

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
  async join(room, role, receive, close) {
    return super.join(
      room,
      role,
      (packet) => {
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
let ready = false,
  setupFailure,
  native,
  database,
  phone;
const server = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const part of request) body += part;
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
      const invoke = window.__TAURI_INTERNALS__.invoke;
      (async () => { try {
        const { pairing, project, command, fixture, runLog } = await (await fetch('${endpoint}/bootstrap')).json();
        await invoke('save_state', { snapshot: { ...initial, agents: [{ id: 'fixture', name: 'QA', command,
          args: [fixture], protocol: 'codex', env: { LUMO_QA_RUN_LOG: runLog }, color: '#777', description: 'QA' }],
          profiles: [], providerInstances: [], roles: [], resources: [], plugins: [], sessions: [],
          workspaces: [{ id: 'project', name: 'QA', path: project }], hostEventCursor: 0,
          hostSessionRevision: 0, petEnabled: false } });
        await invoke('remote_credentials', { channel: 'mobile', value: pairing, clear: false });
        await invoke('remote_connect', { channel: 'mobile', server: pairing.server, room: pairing.room,
          token: pairing.desktopToken, key: pairing.key, connectionId: 'stability-qa' });
        await fetch('${endpoint}/ready', { method: 'POST' });
        location.replace('about:blank');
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
  pass("页面清空后，原生层独立响应加密心跳", { roundTripMs: samples });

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
