// Actual relay, native encrypted transport, production phone RPC dispatch and
// browser crypto. Synthetic identities replace hardware only, not protocol code.
import { build } from "vite";
import { build as bundle } from "esbuild";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createApp } from "../apps/server/src/app.ts";

const output = resolve(
  process.env.LUMO_PHONE_ASSISTED_QA_OUTPUT || "work/phone-assisted-native-20261214",
);
const temporary = await mkdtemp(join(tmpdir(), "lumo-phone-assisted-"));
const identifier = `studio.lumo.qa.phone-assisted-${Date.now()}`;
const qaRoot = join(homedir(), ".lumo/instances", identifier);
const secret = randomBytes(32).toString("hex");
const legacyAccessOnly = process.argv.includes("--legacy-access-only");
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
let accessCommand, bootMode;
const bridge = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Cache-Control", "no-store");
  if (!request.url?.startsWith(`/${secret}/`)) {
    response.writeHead(404);
    response.end();
    return;
  }
  const route = request.url.slice(secret.length + 2);
  if (route === "access-command") {
    const command = accessCommand;
    accessCommand = undefined;
    response.end(JSON.stringify(command || null));
    return;
  }
  if (route === "bootstrap") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ phoneConfig, desktopConfig, bootMode }));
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
const source = `import React from'react';import{createRoot}from'react-dom/client';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';import{devices}from'./lib/devices';import{SettingsPage}from'./components/Management';import{App}from'./App';import{initComputerWorkspace,openComputerSession}from'./lib/computer-workspace';import{mobileRemote,desktopRemote,initRemote,startRemoteAccess}from'./lib/remote';import{endRemoteAccess,useRemoteAccess}from'./lib/remote-access';import'./styles.less';import'./theme.less';
const endpoint=${JSON.stringify(endpoint)};const post=(route,data)=>fetch(endpoint+route,{method:'POST',body:JSON.stringify(data)});(async()=>{try{
if(new URLSearchParams(location.search).has('controller')){
  useHub.setState({settingsTarget:{tab:'remote',itemId:'desktop'}});
  const controller=createRoot(document.getElementById('root'));controller.render(<div className="main-shell" style={{height:'100%'}}>
    <div className="settings-back">返回聊天</div><SettingsPage/>
  </div>);
  window.__qaPair=(link)=>devices.connect(link);
  window.__qaOpenSession=async(sessionId)=>{
    const id=devices.state.activeDeviceId;
    useHub.setState({ready:true,detecting:false,init:async()=>{},page:"workbench"});
    await initComputerWorkspace();
    openComputerSession(id,sessionId);
    controller.render(<App initialOnboarding={false}/>);
  };
  return;
}
const configs=await(await fetch(endpoint+'bootstrap')).json();const seed={...initial,workspaces:[],sessions:${legacyAccessOnly}?[{id:'legacy-chat',name:'升级前的会话',agentId:'codex',status:'idle',messages:[],created:Date.now()}]:[],roles:[],profiles:[],plugins:[],petEnabled:false,hostEventCursor:0};await call('save_state',{snapshot:seed});useHub.setState({...seed,ready:true});const startupAccess=await call('remote_access_status');if(Boolean(startupAccess?.accepting)!==(['legacy','restore'].includes(configs.bootMode)))throw Error('远程接入开关未按预期恢复');await initRemote();if(!startupAccess){let blocked=false;try{const cfg=configs.phoneConfig;await call('remote_connect',{server:cfg.server,room:cfg.room,token:cfg.desktopToken,key:cfg.key,channel:'mobile',accessId:'closed',connectionId:'closed-access'});}catch(error){blocked=String(error).includes('远程连接未开启');}if(!blocked)throw Error('宿主接受了已经失效的协作令牌');}if(configs.bootMode==='enable'){await mobileRemote.rememberRemote(configs.phoneConfig);await desktopRemote.rememberRemote(configs.desktopConfig);await startRemoteAccess();await Promise.all([mobileRemote.restoreRemote(),desktopRemote.restoreRemote()]);}createRoot(document.getElementById('root')).render(<main style={{padding:32}}><h1>手机协助电脑配对原生验收</h1><p>隔离数据目录、实际加密中继、实际原生桥</p></main>);await post('ready',{passed:true});let polling=false;setInterval(async()=>{if(polling)return;polling=true;try{const command=await(await fetch(endpoint+'access-command')).json();const access=useRemoteAccess.getState().access;

if(command==='check'){
  globalThis.screenCheck=await call('remote_screen_check').then(()=>'ready',error=>String(error));
}
if(command==='disconnect')await mobileRemote.remoteSuspend();
if(command==='resume')await mobileRemote.restoreRemote();
if(command==='unpair')await desktopRemote.remoteClose();
if(command==='authorize-desktops')await Promise.all([mobileRemote.authorizeDesktop(),desktopRemote.authorizeDesktop()]);
if(command==='authorize-phone-desktop')await mobileRemote.authorizeDesktop();
if(command==='disable-phone-desktop')await mobileRemote.setDesktopPermission(false);
if(command==='end'&&access)await endRemoteAccess(access.id);if(command==='open'&&!access)await startRemoteAccess();const raw=await call('device_controller_storage',{key:'assisted-registry',action:'read'});const channels=raw?JSON.parse(raw):[];const credentials=[];for(const channel of channels){const value=await call('remote_credentials',{channel,clear:false});credentials.push({channel,trusted:value?.trusted,delegated:value?.delegated,peerName:value?.peerName,peerFingerprint:value?.peerFingerprint,room:value?.room})}await post('status',{screenCheck:globalThis.screenCheck,sharing:mobileRemote.useRemote.getState().sharing,desktopSharing:desktopRemote.useRemote.getState().sharing,phoneRoom:mobileRemote.useRemote.getState().config?.room,desktopRoom:desktopRemote.useRemote.getState().config?.room,phoneApproved:mobileRemote.useRemote.getState().approved,accessId:useRemoteAccess.getState().access?.id,channels,credentials})}finally{polling=false}},150)}catch(error){await post('ready',{passed:false,error:String(error)})}})();`;
const clients = [];
verification: try {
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
          if (id === resolve("apps/desktop/src/lib/device-storage.ts"))
            return code.replace(
              'import { call } from "./bridge";',
              `
              import { call as nativeCall } from "./bridge";
              function call(command, args) {
                if (!new URLSearchParams(location.search).has("controller")) return nativeCall(command, args);
                if (command !== "device_controller_storage") return nativeCall(command, args);
                const key = "qa-device:" + args.key;
                if (args.action === "write") sessionStorage.setItem(key, args.value);
                if (args.action === "remove") sessionStorage.removeItem(key);
                return Promise.resolve(sessionStorage.getItem(key));
              }`,
            );
        },
      },
    ],
  });
  if (process.argv.includes("--screen-only") || process.argv.includes("--secure-input-only")) {
    const { verifyRemoteWindowWeb } = await import("./lib/verify-remote-window-web.mjs");
    await verifyRemoteWindowWeb({
      output,
      phoneConfig,
      desktopConfig,
      secureInputOnly: process.argv.includes("--secure-input-only"),
    });
    break verification;
  }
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
  const boot = async (mode) => {
    if (native && native.exitCode === null && native.signalCode === null) {
      const stopped = new Promise((done) => native.once("exit", done));
      native.kill();
      await stopped;
    }
    bootMode = mode;
    result = undefined;
    const readyPromise = new Promise((done) => {
      ready = done;
    });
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
      new Promise((_, reject) => {
        setTimeout(() => reject(Error(`Native ${mode} startup timeout`)), 60000).unref();
      }),
    ]);
    assert(startup.passed, startup.error);
  };
  if (legacyAccessOnly) {
    const credentialDir = join(qaRoot, "credentials");
    await mkdir(credentialDir, { recursive: true, mode: 0o700 });
    for (const [id, value] of [
      ["remote:access-enabled", "enabled-v1"],
      ["remote:pairing:mobile", JSON.stringify({ ...phoneConfig, expires: 0 })],
    ]) {
      const filename = createHash("sha256").update(id).digest("hex") + ".json";
      await writeFile(join(credentialDir, filename), JSON.stringify({ version: 1, value }), {
        mode: 0o600,
      });
    }
    const phone = makeClient("升级前已配对的手机");
    clients.push(phone);
    await boot("legacy");
    await phone.connect(
      pairingLink(origin, phoneConfig.room, phoneConfig.mobileToken, phoneConfig.key),
    );
    const seesSession = () => phone.state.snapshot.sessions.some(({ id }) => id === "legacy-chat");
    await until(seesSession, "phone sees legacy session after upgrade");
    const readConversation = () => phone.request("view_session", { sessionId: "legacy-chat" });
    assert.equal((await readConversation()).sessionId, "legacy-chat");
    await assert.rejects(phone.request("remote_screen_open"), /未授权/);
    accessCommand = "authorize-phone-desktop";
    await until(
      () => seesSession() && phone.state.snapshot.capabilities?.includes("remote_screen_v1"),
      "granting desktop control preserves legacy collaboration",
    );
    assert.equal((await readConversation()).sessionId, "legacy-chat");
    accessCommand = "end";
    await until(
      () => !result?.accessId && phone.state.snapshot.capabilities?.includes("approval_only_v1"),
      "explicit collaboration shutdown",
    );
    await boot("closed");
    await until(
      () =>
        phone.state.status === "connected" &&
        phone.state.snapshot.capabilities?.includes("approval_only_v1"),
      "disabled setting survives restart",
    );
    await assert.rejects(readConversation(), /远程连接/);
    assert(phone.state.snapshot.capabilities.includes("remote_screen_v1"));
    console.log(
      "PASS legacy pairing upgrade, conversation read, additive screen authorization and explicit disable across restart",
    );
    break verification;
  }
  await boot("enable");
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
    () =>
      phone.state.status === "connected" &&
      originalDesktop.state.status === "connected" &&
      phone.state.snapshot?.capabilities?.includes("device_tasks"),
    "phone and desktop are connected with collaboration permission",
  );
  assert(!phone.state.snapshot.capabilities.includes("pairing-delegation"));
  for (const method of [
    "pairing_invitation_create",
    "pairing_assisted_list",
    "pairing_assisted_screen_set",
  ])
    await assert.rejects(phone.request(method, { enabled: true }), /允许当前手机控屏/);
  await assert.rejects(phone.request("remote_screen_open"), /未授权/);
  assert((await phone.request("snapshot")).capabilities.includes("device_tasks"));
  accessCommand = "authorize-phone-desktop";
  await until(
    () => phone.state.snapshot.capabilities?.includes("pairing-delegation"),
    "only a phone with host-approved screen permission can delegate",
  );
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
  await assert.rejects(registry.request("pairing_assisted_list", {}), /手机/);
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
  const assisted = result.channels[0];
  const permission = (enabled) =>
    phone.request("pairing_assisted_screen_set", { channel: assisted, enabled });
  const assistedList = () => phone.request("pairing_assisted_list");
  const canScreen = () => registry.state.snapshot.capabilities?.includes("remote_screen_v1");
  const assistedEpoch = registry.state.connectionEpoch;
  const phoneEpoch = phone.state.connectionEpoch;
  const originalEpoch = originalDesktop.state.connectionEpoch;
  const entries = await assistedList();
  assert(Number.isSafeInteger(entries[0]?.approvedAt));
  assert.deepEqual(entries, [
    {
      channel: assisted,
      name: request.deviceName,
      fingerprint: request.fingerprint,
      approvedAt: entries[0].approvedAt,
      revokePending: false,
      desktopAuthorized: false,
    },
  ]);
  await assert.rejects(registry.request("remote_screen_input", { id: "absent" }), /未授权/);
  const collaborationSnapshot = await registry.request("snapshot");
  assert(collaborationSnapshot.capabilities.includes("device_tasks"));
  assert.equal((await permission(true))[0].desktopAuthorized, true);
  await until(canScreen, "the assisted computer sees its new screen permission");
  await assert.rejects(registry.request("remote_screen_input", { id: "absent" }), /已关闭/);
  const [off, read] = await Promise.all([permission(false), registry.request("snapshot")]);
  assert.equal(off[0].desktopAuthorized, false);
  assert(read.capabilities.includes("device_tasks"));
  await until(() => !canScreen(), "the assisted computer loses only its screen permission");
  await assert.rejects(registry.request("remote_screen_frame", { id: "absent" }), /未授权/);
  assert.equal(registry.state.connectionEpoch, assistedEpoch);
  assert.equal(phone.state.connectionEpoch, phoneEpoch);
  assert.equal(originalDesktop.state.connectionEpoch, originalEpoch);
  assert.deepEqual(await registry.request("desktop_ping"), { ok: true });
  assert.deepEqual(await phone.request("desktop_ping"), { ok: true });
  console.log("PASS phone toggles assisted screen permission without restarting device channels");
  const revoked = await phone.request("pairing_invitation_create", { ttlSeconds: 15 });
  accessCommand = "disable-phone-desktop";
  await until(
    () => !phone.state.snapshot.capabilities?.includes("remote_screen_v1"),
    "the host removes phone screen access",
  );
  for (const method of [
    "pairing_invitation_status",
    "pairing_invitation_revoke",
    "pairing_request_respond",
  ])
    await assert.rejects(phone.request(method, { invitationId: revoked.id }), /允许当前手机控屏/);
  await assert.rejects(permission(true), /允许当前手机控屏/);
  assert((await phone.request("snapshot")).capabilities.includes("device_tasks"));
  assert.equal(phone.state.connectionEpoch, phoneEpoch);
  assert.deepEqual(await registry.request("desktop_ping"), { ok: true });
  accessCommand = "authorize-phone-desktop";
  await until(
    () => phone.state.snapshot.capabilities?.includes("pairing-delegation"),
    "phone permission restored",
  );
  assert.equal((await phone.request("pairing_invitation_status", {})).state, "none");
  const firstAccess = result.accessId;
  assert(firstAccess);
  phone.disconnect();
  await until(
    () => result?.accessId === firstAccess && !result.phoneApproved,
    "phone session ends while host stays enabled",
  );
  await phone.connect();
  await until(
    () => result?.accessId === firstAccess && result.phoneApproved,
    "phone reconnects without a new local authorization",
  );
  assert.deepEqual(await phone.request("desktop_ping"), { ok: true });

  await boot("restore");
  await until(
    () =>
      result?.accessId &&
      result.accessId !== firstAccess &&
      result.phoneApproved &&
      phone.state.status === "connected",
    "enabled access survives a host restart",
  );
  assert.equal(result.credentials[0].trusted, true);
  assert.equal((await assistedList())[0].desktopAuthorized, false);
  await assert.rejects(registry.request("remote_screen_input", { id: "absent" }), /未授权/);
  assert((await registry.request("snapshot")).capabilities.includes("device_tasks"));
  assert.equal((await permission(true))[0].desktopAuthorized, true);
  await until(canScreen, "re-enabling uses the saved pairing");
  assert.deepEqual(await phone.request("desktop_ping"), { ok: true });

  accessCommand = "authorize-desktops";
  const screensReady = () =>
    [phone, originalDesktop].every(
      (client) =>
        client.state.status === "connected" &&
        client.state.snapshot.capabilities?.includes("remote_screen_v1"),
    );
  await until(screensReady, "desktop control available on both devices");
  for (const method of [
    "pairing_invitation_create",
    "pairing_assisted_list",
    "pairing_assisted_screen_set",
  ])
    await assert.rejects(
      originalDesktop.request(method, { channel: assisted, enabled: true }),
      /只有手机/,
    );
  const screenEpoch = phone.state.connectionEpoch;
  accessCommand = "end";
  await until(
    () =>
      result && !result.accessId && phone.state.snapshot.capabilities?.includes("approval_only_v1"),
    "Lumo collaboration stops while screen control stays available",
  );
  assert(screensReady());
  assert.equal(phone.state.connectionEpoch, screenEpoch);
  assert.deepEqual(phone.state.snapshot.sessions, []);
  accessCommand = "check";
  await until(() => !!result?.screenCheck, "read-only native desktop permission check");
  const screenReadiness = result.screenCheck;
  assert.match(screenReadiness, /ready|隐私与安全性|已锁定|安全输入|暂不支持/);
  // Never request a real frame on the developer's desktop.
  await assert.rejects(phone.request("remote_screen_input", { id: "closed" }), /已关闭/);
  await assert.rejects(phone.request("remote_window_open"), /桌面/);
  await assert.rejects(phone.request("native_catalog"), /Lumo 远程连接/);
  await assert.rejects(phone.request("session_index"), /Lumo 远程连接/);
  assert(!result.sharing && !result.desktopSharing);
  phone.disconnect();
  await until(() => result && !result.phoneApproved, "phone disconnected");
  await phone.connect();
  await until(screensReady, "reconnect without an extra confirmation");
  accessCommand = "disconnect";
  await until(
    () => !result?.phoneApproved && phone.state.status !== "connected",
    "host disconnect keeps pairing",
  );
  accessCommand = "resume";
  await until(screensReady, "host resumes without a new invitation");
  await boot("closed");
  await until(
    () => result && !result.accessId && result.phoneApproved && screensReady(),
    "desktop control survives restart",
  );
  await assert.rejects(phone.request("remote_screen_frame", { id: "closed" }), /已关闭/);
  accessCommand = "open";
  await until(
    () => phone.state.snapshot.capabilities?.includes("device_tasks"),
    "collaboration restored",
  );
  assert(screensReady());

  const revoke = await relay.inject({
    method: "DELETE",
    url: "/v1/pairings/" + phoneConfig.room,
    headers: { authorization: "Bearer " + phoneConfig.mobileToken },
  });
  assert.equal(revoke.statusCode, 200);
  await until(
    () => result && !result.phoneRoom && phone.state.authorization === "revoked",
    "phone unpairs both ends",
  );
  assert.deepEqual(await originalDesktop.request("desktop_ping"), { ok: true });
  accessCommand = "unpair";
  await until(
    () => result && !result.desktopRoom && originalDesktop.state.authorization === "revoked",
    "host unpairs both ends",
  );
  accessCommand = "end";
  await until(
    () => result && !result.accessId && phone.state.status !== "connected",
    "collaboration is disabled after unpairing the phone",
  );
  assert.equal(result.credentials[0].trusted, true);
  await boot("closed");
  await until(
    () => result && !result.accessId && phone.state.status !== "connected",
    "disabled access stays closed after host restart",
  );
  assert.equal(result.credentials[0].trusted, true);
  const persistentNativeRegistry = result.channels.length;
  await registry.revokeDevice(registry.state.activeDeviceId);
  assert.equal(registry.state.devices.length, 0);
  accessCommand = "open";
  await until(
    () => result?.accessId && result.channels.length === 0,
    "the host removes the assisted computer revoked while it was offline",
  );
  accessCommand = "end";
  await until(() => !result.accessId, "access closed after registry cleanup");
  const report = {
    passed: true,
    defaultsToClosed: true,
    remoteDisconnectKeepsPermissionEnabled: true,
    reconnectsWithoutLocalConfirmation: true,
    enabledSurvivesRestart: true,
    disabledSurvivesRestart: true,
    screen: {
      permission: screenReadiness,
      persisted: true,
      idleUntilOpened: true,
      collaborationToggleKeepsDesktopControl: true,
      hostDisconnect: true,
      permanentUnpairBothWays: true,
    },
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
    phoneWithoutScreenCannotDelegate: true,
    revokingPhoneScreenKeepsCollaboration: true,
    phoneManagesAssistedScreenPermission: true,
    disablingScreenPreservesCollaboration: true,
    singleUse: true,
    revokeInvitationKeepsApprovedComputer: true,
    persistentNativeRegistry,
    assistedUnpairWhileOffline: true,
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
