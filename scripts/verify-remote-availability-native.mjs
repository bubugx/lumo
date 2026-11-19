// Isolated real Tauri host + production relay + production phone transport.
// The renderer navigates away before any test task is submitted.
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  rm,
  copyFile,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir, homedir, networkInterfaces } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { createApp } from "../apps/server/src/app.mjs";
import { verifyRemoteMobile } from "./lib/verify-remote-availability-mobile.mjs";
import { pairingLink } from "../packages/protocol/index.js";
const output = resolve("work/deploy/remote-availability-native");
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-remote-availability-"));
const identifier = "studio.lumo.qa.remote-availability";
const qaRoot = join(homedir(), ".lumo/instances", identifier);
const launchAgent = join(
  homedir(),
  "Library/LaunchAgents",
  identifier + ".remote.plist",
);
await rm(qaRoot, { recursive: true, force: true });
const project = join(temp, "project");
await mkdir(project);
const log = join(temp, "launches.jsonl");
const api = await createApp({
  database: join(temp, "relay.sqlite"),
  admin: {
    email: "remote-qa@lumo.test",
    password: "isolated-qa-only-password",
  },
});
await api.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${api.server.address().port}`;
const response = await api.inject({ method: "POST", url: "/v1/pairings" });
assert.equal(response.statusCode, 200, response.body);
const pairing = {
  ...response.json(),
  server: origin,
  key: randomBytes(32).toString("base64"),
  trusted: true,
  expires: 0,
};
let ready = false,
  setupFailure,
  starts = 0,
  native;
const evidence = {
  passed: false,
  platform: process.platform,
  checks: [],
  limitations: [
    "未执行系统注销或重启",
    "Windows 的验证见单独验收报告",
    "UDP 发包不能证明目标硬件能从睡眠唤醒",
  ],
};
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const b of req) body += b;
  if (req.url === "/ready") {
    ready = true;
    starts++;
  }
  if (req.url === "/error") setupFailure = body;
  if (req.url === "/bootstrap") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ pairing, agents: [fixture, actual], project }));
    return;
  }
  res.end("ok");
});
await new Promise((r) => server.listen(47987, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const fixture = {
  id: "fixture",
  name: "本机协议验收",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/remote-availability-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_RUN_LOG: log },
  description: "QA",
  color: "#777",
};
const actual = {
  id: "codex",
  name: "Codex",
  command: "codex",
  args: [],
  protocol: "codex",
  env: {},
  description: "Actual Codex CLI",
  color: "#777",
};
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{RemoteAvailabilitySettings}from'./apps/desktop/src/components/RemoteAvailabilitySettings';
import {initial} from './apps/desktop/src/lib/hub-defaults';
const invoke=window.__TAURI_INTERNALS__.invoke;
(async()=>{try{
 const {pairing,agents,project}=await (await fetch('http://127.0.0.1:47987/bootstrap')).json();
 const prior=await invoke('load_state');
 if(!prior || !prior.agents?.some(a=>a.id==='fixture')){
  await invoke('save_state',{snapshot:{...initial,agents,profiles:[],providerInstances:[],roles:[],resources:[],plugins:[],sessions:[],workspaces:[{id:'project',name:'隔离验收项目',path:project}],hostEventCursor:0,hostSessionRevision:0,petEnabled:false}});
  await invoke('remote_credentials',{channel:'mobile',value:pairing,clear:false});
  await invoke('remote_availability_update',{settings:{onPower:true,duringTasks:true,launchAtLogin:true,wakeBridge:true,wakeMac:'02:11:22:33:44:55',wakeBroadcast:'255.255.255.255'}});
  await invoke('remote_connect',{server:pairing.server,room:pairing.room,token:pairing.desktopToken,key:pairing.key,channel:'mobile',connectionId:'qa-native-only'});
 }
 const root=document.createElement('div');document.body.appendChild(root);const reactRoot=createRoot(root);reactRoot.render(React.createElement(RemoteAvailabilitySettings));
 const until=async f=>{for(let i=0;i<300;i++){if(await f())return;await new Promise(r=>setTimeout(r,50));}throw Error('desktop UI timeout');};
 for(const [label,key]of[['接电时保持远程可用','onPower'],['登录后自动恢复','launchAtLogin']]){
   for(const enabled of [false,true]){
     await until(()=>{const b=document.querySelector('[aria-label="'+label+'"]');return b&&!b.disabled;});
     const button=document.querySelector('[aria-label="'+label+'"]');if((button.getAttribute('aria-pressed')==='true')!==enabled)button.click();
     await until(async()=>{const s=await invoke('remote_availability_status');return s.settings[key]===enabled&&(key!=='launchAtLogin'||s.loginRecovery===enabled)});
   }
 }
 reactRoot.unmount();root.remove();
 await invoke('plugin:window|close');
 await fetch(${JSON.stringify(endpoint + "/ready")},{method:'POST',body:'ready'});
 // No application code, remote listeners, timers or stores survive navigation.
 location.replace('about:blank');
}catch(e){await fetch(${JSON.stringify(endpoint + "/error")},{method:'POST',body:String(e)});}})();`;
await writeFile(
  join(output, "index.html"),
  '<meta charset="utf-8"><title>Lumo remote verification</title><script src="setup.js"></script>',
);
await build({
  stdin: { contents: source, resolveDir: process.cwd() },
  bundle: true,
  format: "iife",
  outfile: join(output, "setup.js"),
});
await build({
  entryPoints: [resolve("packages/protocol/device-channel.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: join(output, "phone.mjs"),
});
const { DeviceChannel } = await import(
  pathToFileURL(join(output, "phone.mjs"))
);
const phone = new DeviceChannel(
  {
    name: "隔离手机验收",
    uuid: randomUUID,
    randomBytes: (n) => new Uint8Array(randomBytes(n)),
    createSocket: (url) => new WebSocket(url),
    storage: {
      getItem: async () => null,
      setItem: async () => {},
      removeItem: async () => {},
    },
  },
  false,
);
const until = async (fn, label, timeout = 30000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (setupFailure) throw Error(setupFailure);
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw Error("timeout: " + label);
};
const pass = (name, details = {}) => {
  evidence.checks.push({ name, ...details });
  console.log("PASS", name);
};
const launch = () =>
  spawn(join(output, "native-lumo"), ["--background"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
const attach = (p) => {
  p.stdout.on("data", (d) => process.stdout.write(d));
  p.stderr.on("data", (d) => process.stderr.write(d));
  return p;
};
const configFile = join(output, "tauri.qa.json");
await writeFile(
  configFile,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [
        {
          label: "main",
          title: "Lumo remote availability QA",
          width: 800,
          height: 600,
          visible: false,
          backgroundThrottling: "disabled",
        },
      ],
    },
  }),
);
const udp = createSocket("udp4");
try {
  if (!process.argv.includes("--skip-build"))
    await new Promise((done, reject) => {
      const p = spawn(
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
      p.on("error", reject);
      p.on("exit", (c) =>
        c === 0 ? done() : reject(Error("native build " + c)),
      );
    });
  await copyFile(
    resolve("apps/desktop/src-tauri/target/debug/lumo"),
    join(output, "native-lumo"),
  );
  native = attach(launch());
  await until(() => ready, "native setup", 90000);
  await phone.connect(
    pairingLink(origin, pairing.room, pairing.mobileToken, pairing.key),
  );
  await until(
    () => phone.state.status === "connected" && phone.state.availability,
    "native authenticated handshake",
  );
  pass("真实桌面设置组件经点击启用/关闭电源保护与登录启动项");
  pass("真实加密中继和手机传输类与 Rust 原生握手，桌面主窗口关闭且页面已清空");
  let status = await until(async () => {
    const v = await phone.request("availability_status");
    return v.preventingSleep ? v : null;
  }, "OS sleep assertion");
  if (process.platform === "darwin") {
    const assertions = execFileSync("pmset", ["-g", "assertions"], {
      encoding: "utf8",
    });
    assert(assertions.includes("Lumo remote availability"));
    pass("pmset 确认实际 IOPM 防空闲睡眠请求");
    execFileSync("plutil", ["-lint", launchAgent]);
    pass("实际生成独立登录启动项，plist 校验通过");
  }
  const args = {
    requestId: randomUUID(),
    agentId: "fixture",
    workspaceId: "project",
    text: "请完成隔离后台验证",
  };
  const first = await phone.request("native_run", args);
  assert(first.accepted);
  const repeated = await phone.request("native_run", args);
  assert.equal(repeated.id, first.id);
  assert(repeated.replayed);
  await assert.rejects(
    phone.request("native_run", { ...args, text: "different" }),
  );
  let task = await until(
    async () => {
      const { tasks } = await phone.request("native_tasks");
      return tasks.find(
        (t) =>
          t.id === first.id && t.result?.text.includes("RECOVERY_COMPLETE"),
      );
    },
    "native CLI completion",
    60000,
  );
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 1);
  pass("无界面任务受理、真实子进程执行与结果回传；相同请求仅执行一次");
  if (
    process.env.LUMO_REMOTE_DISPLAY_SLEEP === "1" &&
    process.platform === "darwin"
  ) {
    const state = () =>
      execFileSync(
        "python3",
        [
          "-c",
          `import ctypes,json
cg=ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
cg.CGMainDisplayID.restype=ctypes.c_uint32
cg.CGDisplayIsAsleep.argtypes=[ctypes.c_uint32];cg.CGDisplayIsAsleep.restype=ctypes.c_bool
print(json.dumps({'display':cg.CGMainDisplayID(),'asleep':cg.CGDisplayIsAsleep(cg.CGMainDisplayID())}))`,
        ],
        { encoding: "utf8" },
      );
    const before = state();
    try {
      execFileSync("pmset", ["displaysleepnow"]);
      const off = await until(
        () => {
          const s = state();
          return JSON.parse(s).asleep ? s : null;
        },
        "actual display power off",
        15000,
      );
      const work = await phone.request("native_run", {
        ...args,
        requestId: randomUUID(),
        text: "真实熄屏后开始工作",
      });
      await until(async () => {
        const { tasks } = await phone.request("native_tasks");
        return tasks.some(
          (t) =>
            t.id === work.id && t.result?.text.includes("RECOVERY_COMPLETE"),
        );
      }, "display off task");
      assert(JSON.parse(state()).asleep, "display woke before task completed");
      await writeFile(
        join(output, "display-power.txt"),
        before + "\nDISPLAY OFF\n" + off,
      );
      pass("实际显示器进入关闭状态后发起任务，任务完成时屏幕仍关闭");
    } finally {
      execFileSync("caffeinate", ["-u", "-t", "2"]);
    }
  }
  const hiddenWait = Number(process.env.LUMO_REMOTE_IDLE_MS || 0);
  if (hiddenWait) {
    console.log("等待隐藏窗口空闲", hiddenWait, "ms");
    const end = Date.now() + hiddenWait;
    while (Date.now() < end)
      await new Promise((r) =>
        setTimeout(r, Math.min(15000, end - Date.now())),
      );
    const after = await phone.request("native_run", {
      ...args,
      requestId: randomUUID(),
      text: "长期隐藏后启动",
    });
    await until(async () => {
      const { tasks } = await phone.request("native_tasks");
      return tasks.some(
        (t) =>
          t.id === after.id && t.result?.text.includes("RECOVERY_COMPLETE"),
      );
    }, "idle native work");
    pass("主窗口隐藏并清空 " + hiddenWait + "ms 后可启动新任务");
  }
  const oldSocket = phone.socket;
  oldSocket.close();
  await until(
    () =>
      phone.socket !== oldSocket &&
      phone.socket?.readyState === 1 &&
      phone.state.status === "connected",
    "phone reconnect",
  );
  assert(
    (await phone.request("native_tasks")).tasks.some((t) => t.id === first.id),
  );
  pass("真实 WebSocket 断开后恢复，任务回执可查询");
  const ip = Object.values(networkInterfaces())
    .flat()
    .find(
      (i) =>
        i?.family === "IPv4" &&
        !i.internal &&
        /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address),
    )?.address;
  if (ip) {
    await new Promise((r, j) => {
      udp.once("error", j);
      udp.bind(9, "0.0.0.0", r);
    });
    let received;
    const packet = new Promise((r) =>
      udp.once("message", (b) => {
        received = b;
        r();
      }),
    );
    const sent = await phone.request("wake_device", {
      mac: "02:11:22:33:44:55",
      broadcast: ip,
    });
    assert.equal(sent.awake, false);
    await Promise.race([
      packet,
      new Promise((_, j) => setTimeout(() => j(Error("no UDP packet")), 3000)),
    ]);
    assert.equal(received.length, 102);
    assert.deepEqual([...received.subarray(6, 12)], [2, 17, 34, 51, 68, 85]);
    pass("真实 UDP 接收器收到 102 字节 Magic Packet，未误报设备已唤醒");
  } else
    evidence.limitations.push(
      "没有可用的私有 IPv4 接口，未进行 UDP 发包接收测试",
    );
  await assert.rejects(
    phone.request("wake_device", {
      mac: "02:11:22:33:44:55",
      broadcast: "8.8.8.8",
    }),
  );
  pass("拒绝向公网地址发送唤醒包");
  const hold = await phone.request("native_run", {
    requestId: randomUUID(),
    agentId: "fixture",
    workspaceId: "project",
    text: "HALT_NOW",
  });
  await until(async () => {
    const { tasks } = await phone.request("native_tasks");
    return tasks.some((t) => t.id === hold.id && t.status === "running");
  }, "running task");
  await phone.request("native_stop", { id: hold.id });
  await until(async () => {
    const { tasks } = await phone.request("native_tasks");
    return tasks.some(
      (t) =>
        t.id === hold.id &&
        !["running", "queued", "approval"].includes(t.status),
    );
  }, "stop task");
  pass("无界面运行中的任务可从手机停止");
  native.kill("SIGKILL");
  await new Promise((r) => native.once("exit", r));
  ready = false;
  native = attach(launch());
  await until(() => ready && starts === 2, "host restart", 90000);
  await until(
    () => phone.state.status === "connected",
    "native restore connection",
    45000,
  );
  const restored = await phone.request("native_tasks");
  assert(
    restored.tasks.some(
      (t) => t.id === first.id && t.result?.text.includes("RECOVERY_COMPLETE"),
    ),
  );
  pass("宿主进程重启后原生恢复配对与任务历史，不依赖前端初始化远程连接");
  if (process.env.LUMO_REMOTE_REAL_AGENT === "1") {
    const real = await phone.request("native_run", {
      requestId: randomUUID(),
      agentId: "codex",
      workspaceId: "project",
      text: "这是隔离的远程连接验收。不要访问文件、不要调用工具。只回复 LUMO_REMOTE_NATIVE_OK。",
    });
    const finished = await until(
      async () => {
        const { tasks } = await phone.request("native_tasks");
        return tasks.find((t) => t.id === real.id && t.result);
      },
      "actual Codex CLI",
      180000,
    );
    assert(
      finished.result.text.includes("LUMO_REMOTE_NATIVE_OK"),
      JSON.stringify(finished),
    );
    pass("实际 Codex CLI 与模型完成原生远程任务");
  } else
    evidence.limitations.push("此轮未启用实际模型调用；子进程为协议验收对端");
  if (process.env.LUMO_REMOTE_MOBILE_UI === "1") {
    phone.setActive(false);
    await until(
      () => !phone.socket || phone.socket.readyState === 3,
      "release phone socket",
    );
    await verifyRemoteMobile({
      link: pairingLink(origin, pairing.room, pairing.mobileToken, pairing.key),
      output,
      pass,
      stopHost: async () => {
        native.kill("SIGKILL");
        await new Promise((r) => native.once("exit", r));
        ready = false;
      },
      startHost: async () => {
        native = attach(launch());
        await until(() => ready, "mobile recovery host");
      },
    });
    phone.setActive(true);
    await until(
      () =>
        phone.state.status === "connected" && phone.socket?.readyState === 1,
      "restore test phone",
    );
  }
  await phone.request("availability_update", { onPower: false });
  await until(
    async () => !(await phone.request("availability_status")).preventingSleep,
    "release assertion",
  );
  pass("关闭远程可用后释放系统电源请求");
  evidence.passed = true;
} finally {
  await phone.forget().catch(() => {});
  native?.kill();
  try {
    udp.close();
  } catch {}
  server.close();
  await api.close();
  await rm(launchAgent, { force: true });
  await rm(temp, { recursive: true, force: true });
  evidence.checkedAt = new Date().toISOString();
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(evidence, null, 2),
  );
}
console.log(JSON.stringify(evidence, null, 2));
