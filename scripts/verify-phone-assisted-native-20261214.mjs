// Actual relay, native encrypted transport, production phone RPC dispatch and
// browser crypto. Synthetic identities replace hardware only, not protocol code.
import { build } from "vite";
import { build as bundle } from "esbuild";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createApp } from "../apps/server/src/app.ts";

const output = resolve("work/phone-assisted-native-20261214");
const temporary = await mkdtemp(join(tmpdir(), "lumo-phone-assisted-"));
const identifier = `studio.lumo.qa.phone-assisted-${Date.now()}`;
const qaRoot = join(homedir(), ".lumo/instances", identifier);
const secret = randomBytes(32).toString("hex");
await mkdir(output, { recursive: true });
const relay = await createApp({ database: join(temporary, "relay.sqlite"), logger: false });
await relay.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${relay.server.address().port}`;
await bundle({
  stdin: {
    contents: `export {DeviceChannel} from './packages/protocol/device-channel.ts';export{DeviceRegistry}from'./packages/protocol/device-registry.ts';export{pairingLink,parsePairingLink,encode64}from'./packages/protocol/index.ts';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: join(temporary, "protocol.mjs"),
  logLevel: "silent",
});
const { DeviceChannel, DeviceRegistry, pairingLink, parsePairingLink, encode64 } = await import(
  pathToFileURL(join(temporary, "protocol.mjs"))
);
function socket(url) {
  const ws = new WebSocket(url);
  const client = {
    get readyState() {
      return ws.readyState;
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send: (value) => ws.send(value),
    close: () => ws.close(),
  };
  ws.on("open", () => client.onopen?.(new Event("open")));
  ws.on("message", (data) => client.onmessage?.({ data: data.toString() }));
  ws.on("close", (code, reason) => client.onclose?.({ code, reason: reason.toString() }));
  ws.on("error", () => client.onerror?.(new Event("error")));
  return client;
}
function makeClient(name, privateStorage = new Map()) {
  return new DeviceChannel(
    {
      name,
      platform: "macOS QA",
      uuid: () => randomUUID(),
      randomBytes: (n) => new Uint8Array(randomBytes(n)),
      createSocket: socket,
      storage: {
        getItem: async (key) => privateStorage.get(key) || null,
        setItem: async (key, value) => {
          privateStorage.set(key, value);
        },
        removeItem: async (key) => {
          privateStorage.delete(key);
        },
      },
    },
    false,
  );
}
async function until(test, detail, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await test()) return;
    await new Promise((done) => setTimeout(done, 80));
  }
  throw Error(`Timed out: ${detail}`);
}
const phoneRoom = (await relay.inject({ method: "POST", url: "/v1/pairings" })).json();
const originalDesktopRoom = (await relay.inject({ method: "POST", url: "/v1/pairings" })).json();
const config = (pair) => ({
  ...pair,
  server: origin,
  key: encode64(new Uint8Array(randomBytes(32))),
  trusted: true,
});
const phoneConfig = config(phoneRoom),
  desktopConfig = config(originalDesktopRoom);
let ready, native, result;
const readyPromise = new Promise((done) => {
  ready = done;
});
const bridge = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Cache-Control", "no-store");
  if (!request.url?.startsWith(`/${secret}/`)) {
    response.writeHead(404);
    response.end();
    return;
  }
  const route = request.url.slice(secret.length + 2);
  if (route === "bootstrap") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ phoneConfig, desktopConfig }));
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const value = raw ? JSON.parse(raw) : {};
  if (route === "ready") ready(value);
  if (route === "status") result = value;
  response.end('{"ok":true}');
});
await new Promise((done) => bridge.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${bridge.address().port}/${secret}/`;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';import{mobileRemote,desktopRemote,initRemote}from'./lib/remote';import{pairingDelegation}from'./lib/pairing-delegation-runtime';import'./styles.less';import'./theme.less';
const endpoint=${JSON.stringify(endpoint)};const post=(route,data)=>fetch(endpoint+route,{method:'POST',body:JSON.stringify(data)});(async()=>{try{const configs=await(await fetch(endpoint+'bootstrap')).json();const seed={...initial,workspaces:[],sessions:[],roles:[],profiles:[],plugins:[],petEnabled:false,hostEventCursor:0};await call('save_state',{snapshot:seed});useHub.setState({...seed,ready:true});await initRemote();await mobileRemote.rememberRemote(configs.phoneConfig);await desktopRemote.rememberRemote(configs.desktopConfig);await mobileRemote.remoteStart(configs.phoneConfig);await desktopRemote.remoteStart(configs.desktopConfig);await pairingDelegation.init();createRoot(document.getElementById('root')).render(<main style={{padding:32}}><h1>手机协助电脑配对原生验收</h1><p>隔离数据目录、实际加密中继、实际原生桥</p></main>);await post('ready',{passed:true});setInterval(async()=>{const raw=await call('device_controller_storage',{key:'assisted-registry',action:'read'});const channels=raw?JSON.parse(raw):[];const credentials=[];for(const channel of channels){const value=await call('remote_credentials',{channel,clear:false});credentials.push({channel,trusted:value?.trusted,delegated:value?.delegated,peerName:value?.peerName,peerFingerprint:value?.peerFingerprint,room:value?.room})}await post('status',{phoneRoom:mobileRemote.useRemote.getState().config?.room,desktopRoom:desktopRemote.useRemote.getState().config?.room,phoneApproved:mobileRemote.useRemote.getState().approved,channels,credentials})},300)}catch(error){await post('ready',{passed:false,error:String(error)})}})();`;
const clients = [];
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    define: { "import.meta.env.VITE_LUMO_API": JSON.stringify(origin) },
    build: { outDir: join(output, "frontend"), emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "phone-assisted-native-qa",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const tauriConfig = join(temporary, "tauri.qa.json");
  await writeFile(
    tauriConfig,
    JSON.stringify({
      productName: "Lumo Phone Assisted QA",
      identifier,
      build: { beforeBuildCommand: "", frontendDist: join(output, "frontend") },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          { label: "main", title: "手机协助配对原生验收", width: 1100, height: 760, focus: false },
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
        tauriConfig,
      ],
      {
        cwd: resolve("apps/desktop"),
        stdio: "inherit",
        env: { ...process.env, VITE_LUMO_API: origin },
      },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done() : reject(Error(`Native build failed: ${code}`)),
    );
  });
  console.log("PHONE_QA Cargo build completed; native runtime starting");
  const executable = join(temporary, "lumo-phone-assisted-qa");
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), executable);
  native = spawn(executable, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  const startup = await Promise.race([
    readyPromise,
    new Promise((_, reject) => setTimeout(() => reject(Error("Native startup timeout")), 60000)),
  ]);
  assert(startup.passed, startup.error);
  const phone = makeClient("已授权手机");
  clients.push(phone);
  const originalDesktop = makeClient("既有协作电脑");
  clients.push(originalDesktop);
  await phone.connect(
    pairingLink(origin, phoneConfig.room, phoneConfig.mobileToken, phoneConfig.key),
  );
  await originalDesktop.connect(
    pairingLink(origin, desktopConfig.room, desktopConfig.mobileToken, desktopConfig.key),
  );
  await until(
    () => phone.state.status === "connected" && originalDesktop.state.status === "connected",
    "existing phone and desktop consent",
  );
  assert(phone.state.snapshot.capabilities.includes("pairing-delegation"));
  await assert.rejects(
    originalDesktop.request("pairing_invitation_create", { ttlSeconds: 300 }),
    /手机/,
  );
  const invitation = await phone.request("pairing_invitation_create", { ttlSeconds: 300 });
  assert(invitation.singleUse && invitation.expiresAt > Date.now());
  const stored = new Map();
  const registryMetadata = new Map();
  const registry = new DeviceRegistry(
    {
      readRegistry: async () => registryMetadata.get("registry") || null,
      writeRegistry: async (value) => {
        registryMetadata.set("registry", value);
      },
      readLink: async (id) => stored.get(id) || null,
      writeLink: async (id, value) => {
        stored.set(id, value);
      },
      removeLink: async (id) => {
        stored.delete(id);
      },
      readLegacy: async () => null,
      removeLegacy: async () => {},
    },
    () => {
      const client = makeClient("真实 B 电脑");
      clients.push(client);
      return client;
    },
    () => randomUUID(),
  );
  const connectB = registry.connect(invitation.link);
  let status;
  await until(async () => {
    status = await phone.request("pairing_invitation_status", {});
    return status.requests?.length === 1;
  }, "phone sees new public-key identity");
  const request = status.requests[0];
  assert.equal(request.deviceName, "真实 B 电脑");
  assert.equal(registry.state.pairingRequest.fingerprint, request.fingerprint);
  assert.equal(stored.size, 0);
  await assert.rejects(
    phone.request("pairing_request_respond", {
      invitationId: invitation.id,
      requestId: request.id,
      fingerprint: "WRONG",
      approve: true,
    }),
    /身份|指纹/,
  );
  await phone.request("pairing_request_respond", {
    invitationId: invitation.id,
    requestId: request.id,
    fingerprint: request.fingerprint,
    approve: true,
  });
  await connectB;
  await until(
    () => registry.state.status === "connected",
    "B receives explicit approved long-term connection",
  );
  assert.equal(registry.state.devices.length, 1);
  const finalLink = [...stored.values()][0];
  assert(finalLink.startsWith("lumo://pair?"));
  assert.notEqual(parsePairingLink(finalLink).room, phoneConfig.room);
  await registry.request("desktop_ping");
  await assert.rejects(registry.request("pairing_invitation_create", {}), /手机/);
  const consumed = await phone.request("pairing_invitation_status", {});
  assert.equal(consumed.state, "consumed");
  await assert.rejects(
    phone.request("pairing_request_respond", {
      invitationId: invitation.id,
      requestId: request.id,
      fingerprint: request.fingerprint,
      approve: true,
    }),
    /已使用/,
  );
  assert.deepEqual(await originalDesktop.request("desktop_ping"), { ok: true });
  assert.deepEqual(await phone.request("desktop_ping"), { ok: true });
  await until(
    () =>
      result?.channels.length === 1 &&
      result.credentials[0]?.peerFingerprint === request.fingerprint,
    "native per-device credentials registry",
  );
  assert.equal(result.phoneRoom, phoneConfig.room);
  assert.equal(result.desktopRoom, desktopConfig.room);
  assert(result.phoneApproved && result.credentials[0].trusted && result.credentials[0].delegated);
  const revoked = await phone.request("pairing_invitation_create", { ttlSeconds: 15 });
  await phone.request("pairing_invitation_revoke", { invitationId: revoked.id });
  assert.equal((await phone.request("pairing_invitation_status", {})).state, "revoked");
  assert.deepEqual(await registry.request("desktop_ping"), { ok: true });
  const report = {
    passed: true,
    engine:
      "production PairingDelegationHost + DeviceChannel/Registry + Tauri native relay + actual local relay server",
    realModel: false,
    mockProtocol: false,
    trustedPhoneRpc: true,
    wrongFingerprintRejected: true,
    explicitApprovalRequired: true,
    actualEcdhKeyBound: true,
    pendingInvitationNotPersisted: true,
    finalPairingStoredOnlyAfterApproval: true,
    legacyPhoneAndDesktopUnaffected: true,
    computerCannotDelegate: true,
    singleUse: true,
    revokeInvitationKeepsApprovedComputer: true,
    persistentNativeRegistry: result.channels.length,
    fingerprint: request.fingerprint,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2));
  console.log("PASS phone assisted native", JSON.stringify(report));
} catch (error) {
  await writeFile(
    join(output, "failure.json"),
    JSON.stringify(
      {
        passed: false,
        error: String(error),
        nativeStatus: result,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  for (const client of clients) await client.forget().catch(() => {});
  if (native) {
    native.kill();
    await new Promise((done) => setTimeout(done, 300));
  }
  await new Promise((done) => bridge.close(done));
  await relay.close();
  await rm(temporary, { recursive: true, force: true });
  await rm(qaRoot, { recursive: true, force: true });
}
