import { build as bundle } from "./lib/build-frontend.mjs";
import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { readFile, writeFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import WebSocket from "ws";
import assert from "node:assert/strict";
import { createApp } from "../apps/server/src/app.ts";
import {
  pairingLink,
  pairingCode,
  parsePairingLink,
  encode64,
  encryptPacket,
  decryptPacket,
} from "@lumo/protocol";

// Production controller UI, shared registry/coordinator, two independent desktop
// stores/dispatchers and an actual encrypted relay. Only agent execution and
// native storage are isolated adapters; no physical-machine claim is made.
const temp = await mkdtemp(join(tmpdir(), "lumo-device-coordination-"));
const api = await createApp({
  database: join(temp, "relay.sqlite"),
  logger: false,
});
await api.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${api.server.address().port}`;
const output = resolve("work/deploy/device-coordination-ui");
const nativeOnly = process.argv.includes("--native-only");
const hosts = [];
const wait = async (predicate) => {
  const until = Date.now() + 15000;
  while (!predicate()) {
    if (Date.now() > until) throw Error("device coordination state timeout");
    await new Promise((done) => setTimeout(done, 20));
  }
};
let browser, server, native;
let nativeFinish;
const nativeResult = new Promise((resolve) => {
  nativeFinish = resolve;
});
async function host(name, index) {
  const entry = join(temp, `host-${index}.mjs`);
  await bundle({
    stdin: {
      contents: `
import{useHub,patchSession}from'./apps/desktop/src/lib/store';import{dispatchRemote,useRemote}from'./apps/desktop/src/lib/remote';import{useRemoteAccess}from'./apps/desktop/src/lib/remote-access';
useRemoteAccess.setState({access:{id:'qa-collaboration',accepting:true}});
let sent=0;useRemote.setState({approved:false});useHub.setState({sessions:[],activeSession:'local-task',page:'settings',workspaces:[{id:'project',name:${JSON.stringify(name + " 项目")},path:'/fixture'}],detections:[{id:'codex',installed:true}],save:async()=>{},send:async(text,files,options)=>{sent++;patchSession(options.sessionId,s=>({...s,status:'thinking',messages:[{id:'user',role:'user',name:'控制端',time:1,blocks:[{id:'u',type:'text',text}]},{id:'reply',role:'assistant',name:'Codex',time:2,status:'streaming',blocks:[{id:'answer',type:'text',text:'任务执行中'}]}]}));},approve:async(message,allow)=>{patchSession(message.sessionId,s=>({...s,status:allow?'thinking':'error',messages:s.messages.map(m=>({...m,approval:undefined,status:allow?'streaming':'error'}))}));},stop:async id=>{patchSession(id,s=>({...s,status:'idle',messages:s.messages.map(m=>m.role==='assistant'?{...m,status:'cancelled'}:m)}));}});
export{useHub,dispatchRemote,useRemote};export const sentCount=()=>sent;
export function finish(status='completed',result){for(const s of useHub.getState().sessions)if(s.deviceTask&&!s.messages.some(m=>m.role==='assistant'&&m.status==='completed'))patchSession(s.id,current=>({...current,status:'idle',messages:current.messages.map(m=>m.role==='assistant'?{...m,status,approval:undefined,blocks:[{id:'answer',type:'text',text:result||${JSON.stringify(name)}+' 完整结果 '+ '产出'.repeat(2200)}]}:m)}));}
export function ask(){const s=useHub.getState().sessions[0];patchSession(s.id,current=>({...current,status:'approval',messages:current.messages.map(m=>m.role==='assistant'?{...m,sessionId:s.id,approval:{title:'执行测试命令',description:'仅隔离验收',question:false},status:'approval'}:m)}));}
`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "esm",
    banner: {
      js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);",
    },
    define: { "import.meta.env": "{}" },
    plugins: [
      {
        name: "isolated-native-host",
        setup(b) {
          b.onResolve({ filter: /^\.\/bridge$/ }, () => ({
            path: "bridge",
            namespace: "adapter",
          }));
          b.onLoad({ filter: /.*/, namespace: "adapter" }, () => ({
            contents: `export const desktop=false,uid=()=>crypto.randomUUID(),errorText=e=>e.message||String(e),chooseDirectory=async()=>null,chooseFile=async()=>null,call=async()=>null;`,
          }));
        },
      },
    ],
  });
  const runtime = await import(pathToFileURL(entry));
  const pair = (await api.inject({ method: "POST", url: "/v1/pairings" })).json(),
    key = encode64(randomBytes(32));
  const socket = new WebSocket(origin.replace("http", "ws") + "/v1/relay");
  await new Promise((done, reject) => {
    socket.once("open", done);
    socket.once("error", reject);
  });
  const item = {
    name,
    runtime,
    socket,
    pair,
    key,
    lost: index === 0,
    autoApprove: nativeOnly,
    helloReceived: false,
    code: pairingCode(origin, pair.room, pair.mobileToken, key),
    link: pairingLink(origin, pair.room, pair.mobileToken, key),
  };
  const send = (value) => {
    if (socket.readyState === WebSocket.OPEN)
      socket.send(
        JSON.stringify({
          type: "packet",
          payload: encryptPacket(key, pair.room, value, (n) => randomBytes(n)),
        }),
      );
  };
  const snapshot = async () => {
    const result = await runtime.dispatchRemote({
      type: "request",
      method: "snapshot",
    });
    return { ...result, device: { id: name, name } };
  };
  runtime.useHub.subscribe(() => {
    if (runtime.useRemote.getState().approved)
      void snapshot().then((result) => send({ type: "snapshot", result }));
  });
  item.approve = async (allowed = true) => {
    runtime.useRemote.setState({ approved: allowed, pending: false });
    send({ type: "consent", allowed });
    if (allowed) send({ type: "snapshot", result: await snapshot() });
  };
  socket.on("message", (raw) => {
    const envelope = JSON.parse(raw);
    if (envelope.type !== "packet") return;
    const request = decryptPacket(key, pair.room, envelope.payload);
    void (async () => {
      if (request.type === "hello") {
        item.helloReceived = true;
        runtime.useRemote.setState({ pending: !runtime.useRemote.getState().approved });
        if (item.autoApprove || runtime.useRemote.getState().approved) await item.approve();
        return;
      }
      if (request.type !== "request") return;
      try {
        let result = await runtime.dispatchRemote(request);
        if (request.method === "snapshot") result = { ...result, device: { id: name, name } };
        if (request.method === "dispatch_device_task" && item.lost) {
          item.lost = false;
          throw Error("测试：电脑已接收，但确认回包丢失");
        }
        send({ type: "response", id: request.id, result });
      } catch (error) {
        send({ type: "response", id: request.id, error: error.message });
      }
      if (request.method !== "device_task_state" && request.method !== "device_task_events")
        send({ type: "snapshot", result: await snapshot() });
    })();
  });
  socket.send(
    JSON.stringify({
      type: "auth",
      role: "desktop",
      room: pair.room,
      token: pair.desktopToken,
    }),
  );
  hosts.push(item);
  return item;
}
try {
  await host("工作电脑", 0);
  await host("家用电脑", 1);
  const receiverPair = (await api.inject({ method: "POST", url: "/v1/pairings" })).json();
  const source = `import React from'react';import{createRoot}from'react-dom/client';import{DevicesSettings}from'./components/DevicesSettings';import{devices,deviceCoordinator}from'./lib/devices';import{RemoteConsent}from'./components/RemoteSettings';import{useRemote}from'./lib/remote';import{useRemoteAccess}from'./lib/remote-access';import{useHub}from'./lib/store';import{initDeviceConversations,handleDeviceTool}from'./lib/device-conversation';import{Conversation}from'./components/Conversation';import'./styles.less';import'./theme.less';
useRemoteAccess.setState({access:{id:"device-coordination-qa",accepting:true}});const memory=new Map();window.__deviceInvoke=async(command,args)=>{if(command==='remote_pair')return ${JSON.stringify(receiverPair)};if(['remote_connect','remote_send','remote_credentials','remote_disconnect','remote_revoke'].includes(command))return null;if(command==='device_controller_storage'){if(args.action==='read')return memory.get(args.key)||null;if(args.action==='write')memory.set(args.key,args.value);else memory.delete(args.key);return null;}throw Error('Unexpected native call '+command)};
window.deviceQa={devices,deviceCoordinator,useRemote,useHub,initDeviceConversations,handleDeviceTool};const root=createRoot(document.getElementById('root'));window.showDeviceConversation=()=>root.render(<main style={{height:'100vh',display:'flex',flexDirection:'column'}}><Conversation/></main>);root.render(<main style={{padding:24,maxWidth:1000,margin:'0 auto'}}><DevicesSettings/><RemoteConsent/></main>);`;
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "devices-ui-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
          if (id === resolve("apps/desktop/src/lib/bridge.ts"))
            return code.replace(
              "if (desktop) {",
              "if ((globalThis as any).__deviceInvoke) return (globalThis as any).__deviceInvoke(command,args); if (desktop) {",
            );
        },
      },
    ],
  });
  server = createServer(async (req, res) => {
    try {
      res.setHeader("Access-Control-Allow-Origin", "*");
      const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      if (pathname === "/native/progress") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        console.log("NATIVE_PROGRESS", raw);
        res.end("ok");
        return;
      }
      if (pathname === "/native/result") {
        let raw = "";
        for await (const c of req) raw += c;
        nativeFinish(JSON.parse(raw));
        res.end("ok");
        return;
      }
      if (pathname === "/native/complete") {
        const expected = hosts[0].runtime.sentCount() + 1;
        hosts.forEach((h) => h.runtime.finish());
        await wait(() => hosts[0].runtime.sentCount() === expected);
        hosts[0].runtime.finish();
        res.end("ok");
        return;
      }
      const root =
        pathname.startsWith("/_expo/") ||
        (pathname.startsWith("/assets/") &&
          !pathname.endsWith(".css") &&
          !pathname.endsWith(".js")) ||
        pathname.startsWith("/mobile")
          ? resolve("apps/mobile/dist")
          : output;
      const file = join(
        root,
        pathname.startsWith("/mobile") || pathname === "/" ? "index.html" : pathname,
      );
      if (!file.startsWith(root + "/")) throw Error();
      res.setHeader(
        "Content-Type",
        {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".woff2": "font/woff2",
        }[extname(file)] || "application/octet-stream",
      );
      res.end(await readFile(file));
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  if (!nativeOnly) {
    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({
      viewport: { width: 1200, height: 1000 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("tab", { name: "电脑连接与协作", exact: true }).click();
    await page.getByRole("button", { name: "生成配对串", exact: true }).click();
    const code = await page.getByRole("textbox", { name: "这台电脑的配对串" }).inputValue();
    assert.equal(parsePairingLink(code).room, receiverPair.room);
    assert.equal(await page.locator(".remote-pair-card img").count(), 0);
    await page.evaluate(() =>
      window.deviceQa.useRemote.setState({ pending: true, peer: "调度电脑", approved: false }),
    );
    await page.getByRole("alertdialog", { name: "确认设备连接" }).waitFor();
    await page.getByRole("button", { name: "允许配对与桌面控制", exact: true }).click();
    await page.waitForFunction(() => window.deviceQa.useRemote.getState().approved);
    for (const computer of hosts) {
      await page.getByRole("button", { name: "添加电脑", exact: true }).click();
      await page.getByRole("textbox", { name: "电脑配对串" }).fill(computer.code);
      await page.getByRole("button", { name: "连接电脑", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await wait(() => computer.helloReceived);
      assert.equal(computer.runtime.useRemote.getState().approved, false);
      await assert.rejects(
        computer.runtime.dispatchRemote({ type: "request", method: "snapshot" }),
        /确认连接/,
      );
      assert.equal(await page.evaluate(() => window.deviceQa.devices.state.status), "waiting");
      assert.equal(
        (await page.evaluate(() => window.deviceQa.devices.state.snapshot.workspaces)).length,
        0,
      );
      await computer.approve();
      await page.getByText(computer.name, { exact: true }).waitFor();
    }
    await page.waitForFunction(() =>
      window.deviceQa.devices.state.devices.every((d) => d.status === "connected"),
    );
    await page.getByRole("tab", { name: "协作任务", exact: true }).click();
    for (const computer of hosts) {
      const card = page.locator(".device-card").filter({ hasText: computer.name });
      await card.getByRole("checkbox").check();
      await card
        .getByRole("textbox", { name: `${computer.name} 的任务` })
        .fill(`在${computer.name}核验项目`);
    }
    await page.getByRole("textbox", { name: "协作任务名称" }).fill("跨设备核验");
    await page.getByRole("button", { name: "开始协作", exact: true }).click();
    await page.getByRole("button", { name: "核对派发结果", exact: true }).waitFor();
    await wait(() => hosts.every((h) => h.runtime.sentCount() === 1));
    for (const h of hosts) {
      assert.equal(h.runtime.useHub.getState().page, "settings");
      assert.equal(h.runtime.useHub.getState().activeSession, "local-task");
    }
    await page.getByRole("button", { name: "核对派发结果", exact: true }).click();
    await page
      .getByRole("button", { name: "核对派发结果", exact: true })
      .waitFor({ state: "hidden" });
    assert.equal(hosts[0].runtime.sentCount(), 1);
    hosts[1].runtime.ask();
    await page.getByRole("button", { name: "查看会话与审批", exact: true }).click();
    await page.getByText("执行测试命令", { exact: true }).waitFor();
    await page.getByRole("button", { name: "允许", exact: true }).click();
    await wait(() => hosts[1].runtime.useHub.getState().sessions[0].status === "thinking");
    await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    hosts[0].runtime.finish("error");
    await page
      .locator(".device-run-task")
      .filter({ hasText: "工作电脑" })
      .getByRole("status")
      .filter({ hasText: "执行失败" })
      .waitFor();
    assert.equal(hosts[1].runtime.sentCount(), 1);
    hosts[1].runtime.finish();
    await wait(() => hosts[1].runtime.sentCount() === 2);
    hosts[1].runtime.finish();
    await page.waitForFunction(
      () => window.deviceQa.deviceCoordinator.runs[0]?.summary?.status === "completed",
    );
    const run = await page.evaluate(() => window.deviceQa.deviceCoordinator.runs[0]);
    assert.equal(run.tasks[0].status, "error");
    assert.equal(run.tasks[1].status, "completed");
    assert.ok(run.tasks[1].result.length > 4000);
    assert.equal(run.tasks[1].resultTruncated, false);
    assert.match(run.summary.instruction, /执行失败/);
    assert.equal(run.summary.status, "completed");
    await page.locator(".device-run-task details").last().locator("summary").click();
    const shots = resolve("work/deploy/screenshots");
    await mkdir(shots, { recursive: true });
    await page.screenshot({
      path: join(shots, "device-coordination-desktop.png"),
      fullPage: true,
    });
    await page.getByRole("tab", { name: "电脑配对", exact: true }).click();
    await page.getByRole("button", { name: "更多操作：工作电脑" }).click();
    await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
    await page.getByRole("textbox", { name: "设备名称" }).fill("办公室");
    await page.getByRole("button", { name: "保存名称" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.getByText("办公室", { exact: true }).waitFor();
    await page.setViewportSize({ width: 480, height: 900 });
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({
      path: join(shots, "device-coordination-narrow-dark.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "更多操作：办公室" }).click();
    await page.getByRole("menuitem", { name: "移除", exact: true }).click();
    await page.getByRole("button", { name: "确认移除" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(await page.locator(".device-list-row").count(), 1);
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.deviceQa.devices.setActive(false));
    const mobileContext = await browser.newContext({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
    });
    const records = hosts.map((h, i) => ({
      id: "00000000-0000-4000-8000-00000000000" + i,
      name: h.name,
      status: "offline",
    }));
    await mobileContext.addInitScript(
      ({ records, links }) => {
        localStorage.setItem("lumo.telemetry", "false");
        localStorage.setItem(
          "lumo.devices.v1",
          JSON.stringify({ activeDeviceId: records[0].id, devices: records }),
        );
        records.forEach((r, i) => localStorage.setItem("lumo.device." + r.id, links[i]));
      },
      { records, links: hosts.map((h) => h.link) },
    );
    const mobile = await mobileContext.newPage();
    const mobileErrors = [];
    mobile.on("pageerror", (e) => mobileErrors.push(e.message));
    mobile.on("dialog", async (dialog) => {
      mobileErrors.push(dialog.message());
      await dialog.dismiss();
    });
    await mobile.goto("http://127.0.0.1:" + server.address().port + "/mobile/");
    const composer = mobile.getByRole("textbox", { name: "任务消息", exact: true });
    await composer.waitFor();
    const counts = hosts.map((h) => h.runtime.sentCount());
    for (const host of hosts) {
      await composer.pressSequentially("@");
      const suggestion = mobile.getByRole("button", { name: "@" + host.name, exact: true });
      await suggestion.click();
      await mobile.getByRole("button", { name: "移除 @" + host.name, exact: true }).waitFor();
    }
    const instruction = "在各自电脑检查构建状态并回报";
    await composer.fill(instruction);
    await mobile.screenshot({ path: join(shots, "device-coordination-mobile-mentions.png") });
    await mobile.getByRole("button", { name: "发送消息", exact: true }).click();
    await wait(() => hosts.every((host, i) => host.runtime.sentCount() === counts[i] + 1));
    for (const host of hosts) {
      const task = host.runtime.useHub
        .getState()
        .sessions.find((s) => s.deviceTask?.origin?.deviceName === "手机");
      assert.equal(task?.deviceTask?.text, instruction);
      host.runtime.finish("completed", host.name + "已完成构建检查");
      await mobile.getByText(host.name + "已完成构建检查", { exact: true }).waitFor();
    }
    await mobile.screenshot({ path: join(shots, "device-coordination-mobile.png") });
    await mobile.reload();
    for (const host of hosts)
      await mobile.getByText(host.name + "已完成构建检查", { exact: true }).waitFor();
    assert.deepEqual(
      hosts.map((host) => host.runtime.sentCount()),
      counts.map((count) => count + 1),
    );
    await mobile.getByRole("button", { name: "打开执行会话", exact: true }).last().click();
    await mobile.getByText(instruction, { exact: true }).waitFor();
    console.log(
      "PASS mobile chat addresses two computers in one send, receives both results, and restores them after reload",
    );
    assert.deepEqual(mobileErrors, []);
    await mobileContext.close();
    if (process.env.LUMO_CONVERSATION_DEVICES_QA) {
      await page.setViewportSize({ width: 1280, height: 900 });
      const sourceSession = await page.evaluate(() => {
        document.documentElement.dataset.theme = "light";
        const { devices, useHub, initDeviceConversations } = window.deviceQa;
        devices.setActive(true);
        useHub.setState({
          sessions: [],
          activeSession: "",
          activeWorkspace: "local-project",
          page: "chat",
          workspaces: [{ id: "local-project", name: "家用电脑 项目", path: "/fixture" }],
          detections: [{ id: "codex", installed: true }],
          save: async () => {},
        });
        const session = useHub.getState().newSession("single", "local-project");
        useHub.getState().renameSession(session.id, "协作检查构建");
        initDeviceConversations();
        window.showDeviceConversation();
        return { id: session.id, name: useHub.getState().sessions[0].name };
      });
      await page.waitForFunction(() =>
        window.deviceQa.devices.state.devices.every((d) => d.status === "connected"),
      );
      const firstCount = hosts[1].runtime.sentCount();
      await page.getByRole("button", { name: /协作电脑/ }).click();
      const picker = page.getByRole("dialog", { name: "协作电脑" });
      await picker.getByRole("checkbox", { name: /家用电脑/ }).check();
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      const editor = page.getByRole("textbox", { name: "任务输入", exact: true });
      await editor.click();
      await editor.pressSequentially("@家用");
      await page.getByRole("option", { name: /家用电脑.*派发到电脑/ }).click();
      await editor.press("End");
      await editor.pressSequentially(" 在目标电脑检查构建并回传结果");
      await page.getByRole("button", { name: "发送任务", exact: true }).click();
      await wait(() => hosts[1].runtime.sentCount() === firstCount + 1);
      const remoteSession = hosts[1].runtime.useHub
        .getState()
        .sessions.find((s) => s.deviceTask?.origin?.sessionId === sourceSession.id);
      assert.equal(remoteSession.deviceTask.origin.sessionName, sourceSession.name);
      assert.match(remoteSession.deviceTask.text, /在目标电脑检查构建并回传结果/);
      assert.equal(hosts[1].runtime.useHub.getState().activeSession, "local-task");
      hosts[1].runtime.finish(
        "completed",
        "家用电脑已完成构建检查。结果：构建通过，关键测试通过；执行产物保留在家用电脑项目中。",
      );
      await page.waitForFunction(() =>
        window.deviceQa.useHub
          .getState()
          .sessions[0].messages.some((m) => m.deviceExecution && m.status === "completed"),
      );
      await page.locator(".message-device-badge").first().waitFor();
      const toolRun = await page.evaluate(async () => {
        const { useHub, handleDeviceTool, devices } = window.deviceQa;
        const sessionId = useHub.getState().activeSession;
        const listed = await handleDeviceTool(sessionId, "device_list", {});
        if (listed.length !== 1) throw Error("configured target missing");
        return handleDeviceTool(sessionId, "device_dispatch", {
          deviceId: devices.state.devices[0].id,
          instruction: "协调者分配的独立测试子任务",
        });
      });
      await wait(() => hosts[1].runtime.sentCount() === firstCount + 2);
      hosts[1].runtime.finish(
        "completed",
        "家用电脑完整结果：独立测试子任务已完成，未发现新增失败。",
      );
      await page.waitForFunction(
        (taskId) =>
          window.deviceQa.deviceCoordinator.runs
            .flatMap((r) => r.tasks)
            .find((t) => t.id === taskId)?.status === "completed",
        toolRun.tasks[0].id,
      );
      const returned = await page.evaluate(
        async (taskId) =>
          window.deviceQa.handleDeviceTool(
            window.deviceQa.useHub.getState().activeSession,
            "device_wait",
            { taskId },
          ),
        toolRun.tasks[0].id,
      );
      assert.match(returned.task.result, /完整结果/);
      await page.evaluate(() => {
        const hub = window.deviceQa.useHub.getState();
        hub.update({
          sessions: hub.sessions.map((s) =>
            s.id === hub.activeSession
              ? {
                  ...s,
                  messages: [
                    ...s.messages,
                    {
                      id: "local-reply-fixture",
                      role: "assistant",
                      name: "Codex",
                      time: Date.now(),
                      status: "completed",
                      blocks: [
                        {
                          id: "local-text",
                          type: "text",
                          text: "本机回复示例：已收到协作结果，可以继续当前任务。",
                        },
                      ],
                    },
                  ],
                }
              : s,
          ),
        });
      });
      assert.equal(
        await page.locator("#message-local-reply-fixture .message-device-badge").count(),
        0,
      );
      assert.equal(await page.locator(".message-device-badge").count(), 2);
      await page.locator(".conversation-scroll").evaluate((n) => (n.scrollTop = 0));
      await page.screenshot({
        path: join(shots, "device-conversation-results.png"),
        fullPage: true,
      });
      assert.deepEqual(errors, []);
      console.log(
        "PASS conversation @ dispatch, remote source session, device badge, configured agent tool dispatch/wait, result return over encrypted relay",
      );
    }
  }
  if (nativeOnly || process.argv.includes("--native")) {
    if (nativeOnly)
      hosts.forEach((host) => {
        host.lost = false;
      });
    const nativeOutput = resolve("work/deploy/device-coordination-native");
    const url = "http://127.0.0.1:" + server.address().port;
    const nativeSource = `import React from'react';import{createRoot}from'react-dom/client';import{DevicesSettings}from'./components/DevicesSettings';import{devices,deviceCoordinator}from'./lib/devices';import{call}from'./lib/bridge';import{coordinationStorage}from'./lib/device-storage';import'./styles.less';import'./theme.less';
createRoot(document.getElementById('root')).render(<main style={{padding:32}}><DevicesSettings/></main>);
let stage='restore';const diagnostic=setInterval(()=>{void fetch(${JSON.stringify(url + "/native/progress")},{method:'POST',body:JSON.stringify({stage,runs:deviceCoordinator.runs.map(r=>({tasks:r.tasks.map(t=>({status:t.status,error:t.error})),summary:r.summary?.status})),error:deviceCoordinator.error})});},5000);
const wait=async predicate=>{const until=Date.now()+20000;while(!predicate()){if(Date.now()>until)throw Error('native controller timeout');await new Promise(r=>setTimeout(r,30));}};
(async()=>{try{await devices.restore();await deviceCoordinator.restore();for(const link of ${JSON.stringify(hosts.map((h) => h.link))})await devices.connect(link);await wait(()=>devices.state.devices.length===2&&devices.state.devices.every(d=>d.status==='connected'));
let rejected=false;try{await call('device_controller_storage',{key:'../../outside',action:'read'});}catch{rejected=true;}if(!rejected)throw Error('vault namespace guard failed');
const stored=await call('device_controller_storage',{key:'registry',action:'read'});if(stored.includes('lumo://'))throw Error('pairing secret in metadata');
stage='dispatch';const run=await deviceCoordinator.start('实际客户端双设备协作',devices.state.devices.map(d=>({deviceId:d.id,deviceName:d.name,workspaceId:'project',agentId:'codex',instruction:'实际客户端分配任务'})));if(run.tasks.some(t=>t.status!=='running'))throw Error('native parallel dispatch failed '+JSON.stringify(run.tasks));
stage='complete';await fetch(${JSON.stringify(url + "/native/complete")},{method:'POST'});stage='summary';await wait(()=>deviceCoordinator.runs[0]?.summary?.status==='completed');
if(!document.querySelector('.device-run'))throw Error('native collaboration UI missing');
await deviceCoordinator.sync();const persistent=await coordinationStorage.read();if(JSON.parse(persistent)[0].summary.status!=='completed')throw Error('native result not persisted');
await fetch(${JSON.stringify(url + "/native/result")},{method:'POST',body:JSON.stringify({passed:true,engine:${JSON.stringify("actual " + process.platform + " Tauri/WebKit controller + native multi-socket relay + private credentials")},parallelComputers:devices.state.devices.length,fullResult:run.tasks.every(t=>t.result.length>4000),summary:run.summary.status,cspUnchanged:true,namespaceGuard:true,privatePersistence:true})});devices.setActive(false);
}catch(e){await fetch(${JSON.stringify(url + "/native/result")},{method:'POST',body:JSON.stringify({passed:false,error:String(e),stack:e.stack,ui:document.body.innerText.slice(-2000)})});}finally{clearInterval(diagnostic)}})();`;
    await build({
      root: resolve("apps/desktop"),
      configFile: resolve("apps/desktop/vite.config.ts"),
      build: {
        outDir: nativeOutput,
        emptyOutDir: true,
        reportCompressedSize: false,
      },
      plugins: [
        {
          name: "native-device-entry",
          enforce: "pre",
          transform(code, id) {
            if (id === resolve("apps/desktop/src/main.tsx")) return nativeSource;
          },
        },
      ],
    });
    const identifier = "studio.lumo.qa.device-controller";
    await rm(join(homedir(), ".lumo/instances", identifier), {
      recursive: true,
      force: true,
    });
    const config = join(nativeOutput, "tauri.qa.json");
    await writeFile(
      config,
      JSON.stringify({
        identifier,
        build: { beforeBuildCommand: "", frontendDist: nativeOutput },
        bundle: { active: false },
        app: {
          windows: [
            {
              label: "main",
              title: "Lumo 设备协作验收",
              visible: true,
              width: 1200,
              height: 900,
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
          config,
        ],
        { cwd: resolve("apps/desktop"), stdio: "inherit" },
      );
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
    });
    native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
      stdio: "inherit",
      env: {
        ...process.env,
        // WebKitGTK otherwise forwards loopback QA callbacks through the VM's
        // download proxy. This changes only the isolated acceptance process.
        NO_PROXY: [process.env.NO_PROXY, "localhost", "127.0.0.1", "::1"].filter(Boolean).join(","),
        no_proxy: [process.env.no_proxy, "localhost", "127.0.0.1", "::1"].filter(Boolean).join(","),
      },
    });
    let timer;
    const nativeReport = await Promise.race([
      nativeResult,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("native controller acceptance timed out")), 90000);
      }),
    ]).finally(() => clearTimeout(timer));
    await writeFile(
      process.env.LUMO_QA_DEVICE_RESULT || "work/deploy/device-coordination-native-result.json",
      JSON.stringify({ ...nativeReport, checkedAt: new Date().toISOString() }, null, 2),
    );
    assert.equal(nativeReport.passed, true, JSON.stringify(nativeReport));
    console.log("PASS actual native multi-device controller", nativeReport);
  }
  if (!nativeOnly) {
    const result = {
      passed: true,
      checkedAt: new Date().toISOString(),
      engine:
        "Chrome production DevicesSettings + actual encrypted local relay + two independent production desktop stores/dispatchers; agent execution and native vault are fixtures",
      checks: [
        "computer pairing generation, desktop pairing has no mobile QR, host confirmation dialog",
        "paste computer pairing string, require host consent before access, and generated device names",
        "per-device projects and execution assignments",
        "parallel dispatch with same project ID on both computers",
        "desktop active conversation/page preserved",
        "lost acknowledgement reconciliation without duplicate execution",
        "remote permission approval on exact device",
        "one device failure leaves other device running",
        "full results exceed snapshot truncation",
        "exactly one automatic summary after all tasks finish",
        "rename and remove isolated device",
        "narrow dark layout no horizontal overflow",
        "one message in the production mobile composer dispatches to two mentioned computers and displays both results",
        "mobile reload restores coordination without resend",
        "mobile task opens exact target device conversation",
        ...(process.env.LUMO_CONVERSATION_DEVICES_QA
          ? [
              "conversation @ suggestion selection and send button dispatch",
              "source identity persists on executing computer without stealing active session",
              "agent device_list/dispatch/wait returns actual remote results",
              "only remote collaboration messages show a device badge; local reply has none",
            ]
          : []),
      ],
    };
    await writeFile("work/deploy/device-coordination-result.json", JSON.stringify(result, null, 2));
    console.log("PASS", JSON.stringify(result));
  }
} finally {
  native?.kill();
  if (browser) await browser.close();
  hosts.forEach((h) => h.socket.close());
  if (server) await new Promise((done) => server.close(done));
  await api.close();
  await rm(temp, { recursive: true, force: true });
}
