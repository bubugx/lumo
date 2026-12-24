// Production desktop UI + SQLite scheduler + encrypted relay + production Expo UI.
import { build } from "vite";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { tmpdir, homedir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createApp } from "../apps/server/src/app.ts";
import { pairingLink } from "../packages/protocol/index.ts";

const output = resolve(process.env.LUMO_QA_OUTPUT || "work/qa/task-center"),
  temp = await mkdtemp(join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "lumo-task-center-"));
await mkdir(output, { recursive: true });
await mkdir(join(temp, "project"));
const project = await realpath(join(temp, "project"));
for (const args of [
  ["init", "-b", "qa/mobile-git"],
  [
    "-c",
    "user.name=Lumo QA",
    "-c",
    "user.email=qa@lumo.test",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "--allow-empty",
    "-m",
    "Initialize the mobile Git fixture",
  ],
])
  execFileSync("git", args, { cwd: project, stdio: "ignore" });
await mkdir(join(project, ".agents/skills/mobile-qa"), { recursive: true });
await mkdir(join(project, ".agents/commands"), { recursive: true });
await writeFile(
  join(project, ".agents/skills/mobile-qa/SKILL.md"),
  "---\nname: mobile-qa\ndescription: Mobile reference validation\n---\nMOBILE_SKILL_PRIVATE_BODY\n",
);
await writeFile(
  join(project, ".agents/commands/mobile-check.md"),
  "MOBILE_COMMAND_PRIVATE_BODY $ARGUMENTS\n",
);
await writeFile(
  join(project, ".mcp.json"),
  JSON.stringify({
    mcpServers: {
      "mobile-mcp": { command: process.execPath, args: ["-e", "process.stdin.resume()"] },
    },
  }),
);
const log = join(output, "turns.jsonl");
await writeFile(log, "");
const api = await createApp({
  database: join(temp, "relay.sqlite"),
  admin: { email: "inbox-qa@lumo.test", password: randomUUID() },
});
await api.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${api.server.address().port}`;
const response = await api.inject({ method: "POST", url: "/v1/pairings" });
assert.equal(response.statusCode, 200);
const pairing = {
  ...response.json(),
  server: origin,
  key: randomBytes(32).toString("base64"),
  trusted: true,
  expires: 0,
};
const identifier = "studio.lumo.qa.task-center-" + Date.now();
let ready = false,
  failure = "",
  native,
  browser,
  mobilePage;
const checks = [],
  pending = [],
  receipts = new Map();
const agent = {
  id: "codex",
  name: "隔离验收执行器",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/task-center-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_QUEUE_LOG: log, LUMO_QA_QUEUE_PROJECT: project },
  description: "隔离验收",
  color: "#777777",
};
const broker = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  const path = new URL(req.url, "http://local").pathname;
  if (path === "/bootstrap") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ pairing, agent, project }));
    return;
  }
  if (path === "/ready") ready = true;
  if (path === "/error") failure = body;
  if (path === "/poll") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(pending.splice(0)));
    return;
  }
  if (path.startsWith("/reply/")) {
    const id = path.slice(7),
      done = receipts.get(id);
    if (done) {
      receipts.delete(id);
      done(JSON.parse(body));
    }
  }
  res.end("ok");
});
await new Promise((r) => broker.listen(0, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${broker.address().port}`;
const until = async (fn, label, timeout = 40000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (failure) throw Error(failure);
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error("等待超时：" + label);
};
const rpc = (kind, args = {}) =>
  new Promise((resolve, reject) => {
    const id = randomUUID();
    pending.push({ id, kind, args });
    const timer = setTimeout(() => {
      receipts.delete(id);
      reject(Error("RPC timeout " + kind));
    }, 30000);
    receipts.set(id, (value) => {
      clearTimeout(timer);
      if (value.error) reject(Error(value.error));
      else resolve(value.result);
    });
  });
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';import{TaskInboxPage}from'./components/TaskInbox';import{initTaskInbox,taskInbox}from'./lib/task-inbox';import{initRemote,mobileRemote,startRemoteAccess}from'./lib/remote';import{manageTaskCenter}from'./lib/task-center';import{runDueSchedules}from'./lib/schedules';import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const post=(path,value)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{try{const{pairing,agent,project}=await(await fetch(${JSON.stringify(endpoint + "/bootstrap")})).json();const prior=await call('load_state');
const firstStart=!prior?.agents?.some(a=>a.name==='隔离验收执行器');
if(firstStart){await call('save_state',{snapshot:{...initial,agents:[agent],profiles:[],roles:[{id:'task-reviewer',name:'验收评审',agentId:'codex',profileId:'',automaticPaused:true,identity:'核对交付'}],resources:[],plugins:[],workspaces:[{id:'project',name:'隔离验收项目',path:project}],sessions:[],schedules:[],petEnabled:false,hostEventCursor:0,hostSessionRevision:0}});}
await useHub.getState().init();useHub.getState().update({detections:[{id:'codex',installed:true}],page:'inbox'});await initTaskInbox();
if(firstStart){await mobileRemote.rememberRemote(pairing);await startRemoteAccess();}
await initRemote();
const send=useHub.getState().send;useHub.setState({send:async(...args)=>{if(args[0]==='TASK_MOBILE_QUEUED')await wait(1500);return send(...args);}});
createRoot(document.getElementById('root')).render(<div style={{height:'100vh',display:'flex'}}><TaskInboxPage/></div>);setInterval(()=>void runDueSchedules(),1000);
let polling=false;setInterval(async()=>{if(polling)return;polling=true;try{const jobs=await(await fetch(${JSON.stringify(endpoint + "/poll")})).json();for(const job of jobs){let result;try{if(job.kind==='call')result=await call(job.args.command,job.args.args);else if(job.kind==='call_many'){
 const calls=job.args.map(({command,args})=>call(command,args));
 result=(await Promise.allSettled(calls)).map(outcome=>
   outcome.status==='fulfilled' ? {value:outcome.value} : {error:String(outcome.reason)});
}else if(job.kind==='remote')result=await manageTaskCenter(job.args.method,job.args.args||{});else if(job.kind==='state')result={sessions:useHub.getState().sessions,schedules:useHub.getState().schedules};else if(job.kind==='desktop-ui'){
 const until=async f=>{for(let i=0;i<200;i++){const v=f();if(v)return v;await wait(30);}throw Error('桌面 UI timeout');};
 const click=async label=>{const b=await until(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label&&!b.disabled));b.focus();b.click();await wait(60);};
 const fill=async(label,text)=>{const el=await until(()=>document.querySelector('[aria-label="'+label+'"]'));Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,text);el.dispatchEvent(new Event('input',{bubbles:true}));await wait(30);};
 await click('新建任务');await fill('任务名称','桌面创建与清理验收');await fill('任务说明','TASK_DESKTOP');await click('创建任务');const created=(await taskInbox.listAll()).items.find(item=>item.title==='桌面创建与清理验收');if(!created||created.state!=='pending'||created.sessionId)throw Error('桌面创建必须仅保存待执行任务');result={passed:true};
}else if(job.kind==='run-scheduled-proposal'){
 void manageTaskCenter('schedule_action',job.args).catch(error=>post('/error',String(error)));
 result=true;
}else if(job.kind==='approve-scheduled-proposal'){
 const hub=useHub.getState();
 const session=hub.sessions.find(session=>session.scheduleId===job.args.scheduleId);
 const message=session?.messages.find(message=>message.status==='approval'
   && message.approval?.input?.tool==='task_inbox_propose'
   && message.approval.input.arguments?.requestId==='scheduled-finding');
 if(message) await hub.approve(message,true);
 result=Boolean(message);
}else throw Error('Unknown QA command');await post('/reply/'+job.id,{result});}catch(e){await post('/reply/'+job.id,{error:String(e)});}}}finally{polling=false;}},70);
await post('/ready',{ready:true});}catch(e){await post('/error',String(e));}})();`;
const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".ttf": "font/ttf",
  ".png": "image/png",
};
const mobileServer = createServer(async (req, res) => {
  try {
    const root = resolve("apps/mobile/dist");
    let file = resolve(root, "." + new URL(req.url, "http://local").pathname);
    if (file === root) file = join(root, "index.html");
    if (!file.startsWith(root + "/")) throw Error();
    res.setHeader("Content-Type", mime[extname(file)] || "application/octet-stream");
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => mobileServer.listen(0, "127.0.0.1", r));
const run = (command, args, cwd) =>
  new Promise((done, reject) => {
    const child = spawn(command, args, { cwd, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error(command + " exited " + code))));
  });
const launch = () =>
  spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    define: { "import.meta.env.VITE_LUMO_API": JSON.stringify(origin) },
    build: { outDir: join(output, "desktop"), emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "task-center-qa",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: join(output, "desktop") },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo 任务中心验收",
            width: 1100,
            height: 860,
            backgroundThrottling: "disabled",
          },
        ],
      },
    }),
  );
  await run(
    process.execPath,
    [
      resolve("node_modules/@tauri-apps/cli/tauri.js"),
      "build",
      "--debug",
      "--no-bundle",
      "--config",
      config,
    ],
    resolve("apps/desktop"),
  );
  native = launch();
  await until(() => ready, "native host ready", 60000);
  await rpc("desktop-ui");
  checks.push("桌面真实组件新建任务并保存待执行提案，不直接创建执行会话");
  const draft = {
    title: "手机补充与执行验收",
    instruction: "TASK_MOBILE",
    note: "",
    workspaceId: "",
    agentId: "codex",
    profileId: "",
    permissionMode: "ask",
    parameters: {},
  };
  const entry = await rpc("call", {
    command: "task_inbox_submit",
    args: {
      proposal: {
        idempotencyKey: "mobile-" + randomUUID(),
        draft,
        projectRequired: true,
        requiredParameters: [],
      },
    },
  });
  const plan = await rpc("remote", {
    method: "schedule_action",
    args: {
      action: "create",
      id: randomUUID(),
      draft: {
        name: "手机管理的例行检查",
        prompt: "TASK_SCHEDULE",
        workspaceId: "project",
        agentId: "codex",
        profileId: "",
        permissionMode: "ask",
        frequency: "daily",
        time: "09:00",
        intervalMinutes: 60,
      },
    },
  });
  const portProbe = createServer();
  await new Promise((r) => portProbe.listen(0, "127.0.0.1", r));
  const controlPort = portProbe.address().port;
  await new Promise((r) => portProbe.close(r));
  const externalEndpoint = await rpc("call", {
    command: "control_mcp_toggle",
    args: { enabled: true, port: controlPort },
  });
  assert.match(externalEndpoint, /mcp$/);
  const channelTest = await rpc("call", {
    command: "control_mcp_test_proposal",
    args: { projectId: "project" },
  });
  assert.equal(channelTest.state, "pending");
  assert.equal(channelTest.steps.length, 4);
  const received = await rpc("call", { command: "task_inbox_get", args: { id: channelTest.id } });
  assert.equal(received.source.kind, "mcp");
  assert.equal(received.sessionId, undefined);
  checks.push("外部通道通过真实 PKCE 鉴权、HTTP MCP、HTTP 提案和幂等重投，只生成待确认任务");
  const taskDefaults = await rpc("call", { command: "task_defaults_settings" });
  const savedDefaults = await rpc("call", {
    command: "task_defaults_save",
    args: {
      settings: {
        ...taskDefaults,
        permissionMode: "full",
        roleMode: "specified",
        roleId: "task-reviewer",
      },
    },
  });
  assert.equal(savedDefaults.permissionMode, "full");
  const inspectPlan = await rpc("remote", {
    method: "schedule_action",
    args: {
      action: "create",
      id: randomUUID(),
      draft: {
        name: "真实定时检查提案通道",
        prompt: "TASK_PROPOSAL",
        outputTarget: "task-inbox",
        workspaceId: "project",
        agentId: "codex",
        profileId: "",
        permissionMode: "ask",
        frequency: "daily",
        time: "09:00",
        intervalMinutes: 60,
      },
    },
  });
  await rpc("run-scheduled-proposal", {
    id: inspectPlan.id,
    revision: inspectPlan.revision,
    action: "run",
  });
  await until(
    () => rpc("approve-scheduled-proposal", { scheduleId: inspectPlan.id }),
    "scheduled proposal approval",
  );
  const finding = await until(async () => {
    const list = await rpc("call", { command: "task_inbox_list", args: { state: "pending" } });
    return list.items.find(
      (i) => i.title === "定时检查真实工具提案" && i.source.kind === "schedule",
    );
  }, "scheduled proposal through production MCP");
  assert.equal(finding.permissionMode, "default");
  assert.equal(finding.sessionId, undefined);
  assert.equal(finding.automation.roleMode, "specified");
  assert.equal(finding.automation.roleId, "task-reviewer");
  const inherited = await rpc("remote", {
    method: "task_inbox_start",
    args: {
      id: finding.id,
      revision: finding.revision,
      draft: {
        ...draft,
        title: finding.title,
        instruction: "TASK_FOLLOWUP",
        workspaceId: finding.workspaceId,
        agentId: finding.agentId,
        permissionMode: finding.permissionMode,
        automation: finding.automation,
      },
    },
  });
  await until(async () => {
    const task = await rpc("call", { command: "task_inbox_get", args: { id: finding.id } });
    return task.stage === "review";
  }, "scheduled proposal ran with inherited permissions");
  const execution = (await rpc("state")).sessions.find(
    (session) => session.id === inherited.sessionId,
  );
  assert.equal(execution.permissionMode, "full");
  assert.deepEqual(execution.roleIds, ["task-reviewer"]);
  await rpc("call", {
    command: "task_defaults_save",
    args: {
      settings: {
        ...taskDefaults,
        roleMode: taskDefaults.roleMode || "auto",
        revision: savedDefaults.revision,
      },
    },
  });
  checks.push("定时检查通过真实工具网关提交提案，启动后执行会话使用全局权限和指定的默认角色");
  browser = await chromium.launch({ headless: true, channel: "chrome" });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });
  await context.addInitScript(
    (link) => {
      localStorage.setItem("lumo.telemetry", "false");
      localStorage.setItem("lumo.pairing", link);
    },
    pairingLink(origin, pairing.room, pairing.mobileToken, pairing.key),
  );
  const page = await context.newPage(),
    errors = [];
  mobilePage = page;
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(30000);
  await page.goto(`http://127.0.0.1:${mobileServer.address().port}/`);
  await page.getByRole("tab", { name: "任务", exact: true }).click();
  await page.getByRole("button", { name: "查看任务：手机补充与执行验收", exact: true }).waitFor();
  const sectionTrack = await page.getByTestId("task-center-section-track").boundingBox();
  assert(sectionTrack.height <= 30, "mobile section switch must remain compact");
  const scheduleTab = await page.getByRole("tab", { name: "定时任务", exact: true }).boundingBox();
  const inboxTab = await page.getByRole("tab", { name: "收件箱", exact: true }).boundingBox();
  assert(scheduleTab.x < inboxTab.x);
  assert(scheduleTab.height >= 44 && inboxTab.height >= 44);
  const taskNav = page.getByRole("tab", { name: "任务", exact: true });
  const badge = await page.getByTestId("task-pending-badge").boundingBox();
  const taskNavBox = await taskNav.boundingBox();
  assert(badge.x > taskNavBox.x + taskNavBox.width / 2 && badge.y < taskNavBox.y + 12);
  assert(!(await taskNav.textContent()).includes("·"));
  await page.screenshot({ path: join(output, "mobile-inbox.png") });
  await page.getByRole("button", { name: "接入说明", exact: true }).click();
  await page.getByText("任务如何进入收件箱", { exact: true }).waitFor();
  await page.getByText("外部 MCP / HTTP", { exact: true }).waitFor();
  await page.screenshot({ path: join(output, "mobile-integration.png") });
  await page.getByRole("button", { name: "返回列表", exact: true }).click();
  checks.push(
    "手机切换器视觉高度 30px、触摸高度 44px，定时任务在收件箱前，待处理数量显示为图标右上角徽标，接入说明可访问",
  );
  const desktopRow = page
    .getByRole("button", { name: "查看任务：桌面创建与清理验收", exact: true })
    .locator("..");
  await desktopRow.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("button", { name: "归档任务", exact: true }).click();
  await page.getByRole("button", { name: "确认归档", exact: true }).click();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await page.getByRole("button", { name: "查看任务：桌面创建与清理验收", exact: true }).waitFor();
  checks.push("手机确认归档后首屏出现撤销，撤销后任务重新显示");
  await page.getByRole("button", { name: "查看任务：手机补充与执行验收", exact: true }).click();
  await page.getByRole("button", { name: "执行项目 · 必选", exact: true }).click();
  await page.getByRole("radio", { name: "隔离验收项目" }).click();
  await page
    .getByRole("textbox", { name: "补充说明", exact: true })
    .fill("只处理连接反馈，保留现有行为。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("任务已保存。", { exact: true }).waitFor();
  await page.screenshot({ path: join(output, "mobile-detail.png") });
  await page.getByRole("button", { name: "开始执行", exact: true }).click();
  await page.getByRole("button", { name: "查看执行会话", exact: true }).waitFor();
  await until(async () => {
    const item = await rpc("call", { command: "task_inbox_get", args: { id: entry.id } });
    return item.executionStatus === "completed";
  }, "native mobile task completion");
  const launched = await rpc("call", { command: "task_inbox_get", args: { id: entry.id } });
  assert.equal(launched.workspaceId, "project");
  assert.match(launched.note, /只处理连接反馈/);
  checks.push("移动端生产页面通过真实加密中继读取任务、补充项目和说明，原生执行器完成运行");
  await page.getByRole("button", { name: "查看执行会话", exact: true }).click();
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("button", { name: "项目 Git", exact: true }).click();
  await page.getByText("分支 · qa/mobile-git", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "关闭选择", exact: true })
    .click({ position: { x: 15, y: 100 } });
  checks.push("移动端项目 Git 通过中继读取执行电脑上真实仓库的当前分支");
  await page.getByText("NATIVE_QUEUE_RESULT_TASK_MOBILE", { exact: false }).first().waitFor();
  await page.getByRole("img", { name: "Mermaid 流程图" }).locator("svg").waitFor();
  assert.equal(
    await page
      .getByRole("img", { name: "Mermaid 流程图" })
      .locator(".node rect")
      .first()
      .evaluate((node) => getComputedStyle(node).fill),
    "rgb(250, 250, 250)",
  );
  assert.equal(
    await page
      .getByRole("img", { name: "Mermaid 流程图" })
      .locator(".node rect")
      .first()
      .evaluate((node) => getComputedStyle(node).rx),
    "8px",
  );
  await page.screenshot({ path: join(output, "mobile-mermaid.png") });
  await page.getByRole("img", { name: "Mermaid 流程图" }).evaluate((diagram) => {
    diagram.style.setProperty("--soft", "#202020");
    diagram.style.setProperty("--text", "#eeeeee");
    if (
      getComputedStyle(diagram.querySelector(".node rect")).fill !== "rgb(32, 32, 32)" ||
      getComputedStyle(diagram.querySelector(".node .nodeLabel, .node text")).fill !==
        "rgb(238, 238, 238)"
    )
      throw Error("Diagram labels must follow the app theme");
    diagram.style.removeProperty("--soft");
    diagram.style.removeProperty("--text");
  });
  checks.push("发起后进入真实会话并渲染 Mermaid 流程图，节点样式可读");
  const composer = page.getByRole("textbox", { name: "任务消息", exact: true });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const input = await composer.boundingBox();
    const mode = await page.getByRole("button", { name: "会话模式", exact: true }).boundingBox();
    assert(
      await page
        .getByRole("button", { name: "会话模式", exact: true })
        .getByText("单 Agent", { exact: true })
        .evaluate((label) => label.scrollWidth <= label.clientWidth + 1),
      "mode label should remain readable at narrow widths",
    );
    let right = mode.x + mode.width;
    for (const name of ["添加文件或图片", "引用内容或电脑", "插入命令"]) {
      const button = await page.getByRole("button", { name, exact: true }).boundingBox();
      assert(
        Math.abs(button.y - mode.y) < 2 &&
          button.x >= right - 1 &&
          button.y + button.height <= input.y + 1,
      );
      right = button.x + button.width;
    }
    const row = await composer.locator("..").boundingBox();
    const voice = await page.getByRole("button", { name: "语音输入", exact: true }).boundingBox();
    const sendButton = await page
      .getByRole("button", { name: "发送消息", exact: true })
      .boundingBox();
    assert(
      input.width >= row.width - voice.width - sendButton.width - 20 &&
        input.x + input.width <= voice.x + 1 &&
        voice.x + voice.width <= sendButton.x + 1,
      "composer should fill the space beside voice and send",
    );
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: join(output, `mobile-composer-${width}.png`) });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  checks.push(
    "手机附件、引用和命令按钮跟随模式选择器横排，320px / 390px 输入框占满语音与发送按钮以外的空间且无横向溢出",
  );
  await composer.fill("@mobile-qa");
  await page.getByRole("button", { name: "选择引用：mobile-qa", exact: true }).click();
  await page.getByRole("button", { name: "移除引用：mobile-qa", exact: true }).waitFor();
  await composer.fill("@mobile-qa @mobile-mcp");
  await page.getByRole("button", { name: "选择引用：mobile-mcp", exact: true }).click();
  await composer.fill("@mobile-qa @mobile-mcp TASK_MOBILE_REFERENCE");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await until(
    async () => (await readFile(log, "utf8")).includes('"task":"TASK_MOBILE_REFERENCE"'),
    "selected mobile references reach real agent",
  );
  const referenceTurn = (await readFile(log, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse)
    .find((turn) => turn.task === "TASK_MOBILE_REFERENCE");
  const referenceSetup = (await readFile(log, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse)
    .findLast((event) => event.kind.startsWith("thread/") && event.pid === referenceTurn.pid);
  assert.match(referenceSetup.instructions, /MOBILE_SKILL_PRIVATE_BODY/);
  assert(referenceSetup.mcpServers.includes("mobile-mcp"));
  await until(async () => !(await composer.inputValue()), "mobile references accepted");
  await composer.fill("/mobile-check");
  await page.getByRole("button", { name: "选择命令：mobile-check", exact: true }).click();
  await until(async () => (await composer.inputValue()) === "/mobile-check ", "command inserted");
  await composer.press("End");
  await composer.pressSequentially("TASK_MOBILE_COMMAND");
  assert.equal(await composer.inputValue(), "/mobile-check TASK_MOBILE_COMMAND");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await until(
    async () => (await readFile(log, "utf8")).includes('"task":"TASK_MOBILE_COMMAND"'),
    "project command expansion reaches real agent",
  );
  const commandTurn = (await readFile(log, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse)
    .find((turn) => turn.task === "TASK_MOBILE_COMMAND");
  assert.match(commandTurn.prompt, /MOBILE_COMMAND_PRIVATE_BODY TASK_MOBILE_COMMAND/);
  await until(async () => !(await composer.inputValue()), "project command accepted");
  checks.push(
    "手机通过真实原生扫描选择 Skill / MCP，并由宿主验证引用和展开项目命令；受控 CLI 确认正文生效",
  );
  await composer.fill("TASK_HOLD");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await page.getByText("NATIVE_QUEUE_RESULT_TASK_HOLD", { exact: false }).first().waitFor();
  await until(async () => !(await composer.inputValue()), "hold turn accepted");
  const runningSessions = () => rpc("call", { command: "client_update_active_sessions" });
  assert.deepEqual(await runningSessions(), [launched.sessionId]);
  await composer.fill("TASK_MOBILE_QUEUED");
  // The host fixture delays admission so this frame is observed before the durable receipt.
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  const pendingRow = page.getByLabel("正在加入待执行队列", { exact: true });
  await pendingRow.waitFor();
  assert.equal(await pendingRow.getByText("TASK_MOBILE_QUEUED", { exact: true }).count(), 1);
  assert.equal(
    await page
      .getByTestId("conversation-message-history")
      .getByText("TASK_MOBILE_QUEUED", { exact: true })
      .count(),
    0,
    "queued send must not flash in message history",
  );
  await page.screenshot({ path: join(output, "mobile-pending-queue.png") });
  await until(async () => {
    const sessions = (await rpc("state")).sessions;
    return sessions
      .find((session) => session.id === launched.sessionId)
      ?.queuedMessages?.some((message) =>
        message.blocks?.some((block) => block.text === "TASK_MOBILE_QUEUED"),
      );
  }, "queued send persisted after admission delay");
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await until(
    async () =>
      !(await rpc("state")).sessions
        .find((session) => session.id === launched.sessionId)
        ?.messages.some((message) =>
          ["thinking", "approval", "streaming"].includes(message.status),
        ),
    "held run stopped",
  );
  await until(async () => !(await runningSessions()).length, "update check after task stop");
  checks.push("更新检查能识别本机正在执行的会话，停止任务后自动解除阻塞");
  checks.push("运行中发送的消息第一帧只显示在待执行区，延迟受理后由正式队列接替，不闪入正文");
  await page.getByRole("tab", { name: /^任务/ }).click();
  for (
    let i = 0;
    i < 3 && (await page.getByRole("button", { name: "返回列表", exact: true }).count());
    i++
  )
    await page.getByRole("button", { name: "返回列表", exact: true }).click();
  await page.getByRole("tab", { name: "定时任务", exact: true }).click();
  await page.getByRole("button", { name: "查看定时任务：手机管理的例行检查", exact: true }).click();
  await page.getByRole("textbox", { name: "计划名称", exact: true }).fill("手机调整后的例行检查");
  await page.getByRole("button", { name: "输出目标", exact: true }).click();
  await page.getByRole("radio", { name: "任务收件箱", exact: true }).click();
  await page.getByRole("button", { name: "保存计划", exact: true }).click();
  await page.getByText("定时计划已保存。", { exact: true }).waitFor();
  await until(
    async () =>
      (await rpc("remote", { method: "schedule_get", args: { id: plan.id } })).outputTarget ===
      "task-inbox",
    "save mobile output target",
  );
  await page.screenshot({ path: join(output, "mobile-schedule-output.png") });
  await page.getByRole("button", { name: "输出目标", exact: true }).click();
  await page.getByRole("radio", { name: "执行结果", exact: true }).click();
  await page.getByRole("button", { name: "保存计划", exact: true }).click();
  await until(
    async () =>
      (await rpc("remote", { method: "schedule_get", args: { id: plan.id } })).outputTarget ===
      "result",
    "reset mobile output target",
  );
  await until(
    async () => !(await page.getByRole("button", { name: "暂停计划", exact: true }).isDisabled()),
    "mobile settings saved",
  );
  const promptField = page.getByRole("textbox", { name: "任务指令", exact: true });
  await promptField.fill("TASK_SCHEDULE\n手机尚未保存的补充");
  assert(await page.getByRole("button", { name: "立即运行", exact: true }).isDisabled());
  assert(await page.getByRole("button", { name: "暂停计划", exact: true }).isDisabled());
  await page.getByRole("button", { name: "刷新", exact: true }).last().click();
  assert.equal(await promptField.inputValue(), "TASK_SCHEDULE\n手机尚未保存的补充");
  const desktopPlan = await rpc("remote", { method: "schedule_get", args: { id: plan.id } });
  const desktopSettings = Object.fromEntries(
    [
      "name",
      "prompt",
      "outputTarget",
      "workspaceId",
      "agentId",
      "profileId",
      "permissionMode",
      "frequency",
      "time",
      "intervalMinutes",
      "weekdays",
      "monthDay",
    ]
      .filter((key) => desktopPlan[key] !== undefined)
      .map((key) => [key, desktopPlan[key]]),
  );
  await rpc("remote", {
    method: "schedule_action",
    args: {
      id: plan.id,
      revision: desktopPlan.revision,
      action: "save",
      draft: { ...desktopSettings, name: "电脑调整后的例行检查" },
    },
  });
  await page
    .getByText("电脑上的计划已更新，当前草稿已保留。重新载入将使用电脑上的最新计划。", {
      exact: true,
    })
    .waitFor();
  assert.equal(await promptField.inputValue(), "TASK_SCHEDULE\n手机尚未保存的补充");
  await page.getByRole("button", { name: "保存计划", exact: true }).click();
  await page.getByText("计划已更新，请重新打开后操作", { exact: false }).waitFor();
  const protectedPlan = await rpc("remote", { method: "schedule_get", args: { id: plan.id } });
  assert.equal(protectedPlan.name, "电脑调整后的例行检查");
  assert.equal(protectedPlan.prompt, desktopPlan.prompt);
  await page.screenshot({ path: join(output, "mobile-schedule-conflict.png") });
  await page.getByRole("button", { name: "重新载入计划", exact: true }).click();
  await until(
    async () => (await promptField.inputValue()) === desktopPlan.prompt,
    "reload latest plan",
  );
  checks.push("手机未保存草稿阻止旧指令运行与启停；刷新保留草稿，多端冲突不会覆盖电脑修改");
  await page.getByRole("button", { name: "暂停计划", exact: true }).click();
  await page.getByRole("button", { name: "启用计划", exact: true }).waitFor();
  await page.getByRole("button", { name: "启用计划", exact: true }).click();
  await page.getByRole("button", { name: "立即运行", exact: true }).click();
  await until(async () => {
    const next = await rpc("remote", { method: "schedule_get", args: { id: plan.id } });
    return next.runs[0]?.status === "completed";
  }, "schedule finished");
  await page.getByRole("button", { name: "刷新", exact: true }).last().click();
  await page.getByRole("button", { name: "查看交付", exact: true }).first().click();
  await page.getByText("NATIVE_QUEUE_RESULT_TASK_SCHEDULE", { exact: false }).first().waitFor();
  await page.screenshot({ path: join(output, "mobile-schedule-result.png") });
  checks.push("手机编辑定时计划、暂停/启用、立即运行并查看真实交付");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: join(output, "mobile-320.png") });
  assert.deepEqual(errors, []);
  checks.push("390px 和 320px 手机布局无水平溢出、页面无脚本异常");
  const stale = await rpc("call", {
    command: "task_inbox_submit",
    args: {
      proposal: {
        idempotencyKey: randomUUID(),
        draft: {
          ...draft,
          title: "重复启动验收",
          workspaceId: "project",
          instruction: "TASK_DEDUPE",
        },
        projectRequired: true,
        requiredParameters: [],
      },
    },
  });
  const clean = Object.fromEntries(
    [
      "title",
      "instruction",
      "note",
      "workspaceId",
      "agentId",
      "profileId",
      "permissionMode",
      "parameters",
    ].map((k) => [k, stale[k]]),
  );
  const starts = await rpc("call_many", [
    { command: "task_inbox_start", args: { id: stale.id, revision: stale.revision, draft: clean } },
    { command: "task_inbox_start", args: { id: stale.id, revision: stale.revision, draft: clean } },
  ]);
  const accepted = starts.flatMap((start) => (start.value ? [start.value] : []));
  assert(accepted.length > 0, "至少有一次启动请求被接受");
  assert(accepted.every((item) => item.runId && item.runId === accepted[0].runId));
  for (const start of starts) {
    if (start.error) assert.match(start.error, /任务已更新或归档/);
  }
  await until(
    async () =>
      (await rpc("call", { command: "task_inbox_get", args: { id: stale.id } })).executionStatus ===
      "completed",
    "dedupe run",
  );
  const turns = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((x) => JSON.parse(x))
    .filter((x) => x.kind === "turn");
  assert.equal(turns.filter((x) => x.task === "TASK_DEDUPE").length, 1);
  checks.push("并发执行请求只产生一次真实进程运行");
  const beforeRestart = (await readFile(log, "utf8"))
    .split("\n")
    .filter((x) => x.includes('"kind":"turn"')).length;
  await page.getByRole("tab", { name: /^任务/ }).click();
  for (
    let i = 0;
    i < 3 && (await page.getByRole("button", { name: "返回列表", exact: true }).count());
    i++
  )
    await page.getByRole("button", { name: "返回列表", exact: true }).click();
  const stopped = native;
  await new Promise((done) => {
    stopped.once("exit", done);
    stopped.kill();
  });
  await page
    .getByText("电脑已离线 · 当前内容为上次读取结果，连接后可操作", { exact: true })
    .waitFor();
  assert(await page.getByRole("button", { name: "新建", exact: true }).isDisabled());
  ready = false;
  native = launch();
  await until(() => ready, "host restart ready", 60000);
  await page.getByRole("button", { name: "新建", exact: true }).waitFor();
  await until(
    async () => !(await page.getByRole("button", { name: "新建", exact: true }).isDisabled()),
    "mobile reconnect",
  );
  const persisted = await rpc("call", { command: "task_inbox_get", args: { id: entry.id } });
  assert.equal(persisted.state, "started");
  assert.equal(
    (await readFile(log, "utf8")).split("\n").filter((x) => x.includes('"kind":"turn"')).length,
    beforeRestart,
  );
  checks.push("电脑离线时手机禁用操作，重启后恢复连接、持久化任务和执行结果，未重复启动");
  const result = { passed: true, checks, errors, checkedAt: new Date().toISOString() };
  await writeFile(join(output, "result.json"), JSON.stringify(result, null, 2));
  await rm(join(output, "failure.json"), { force: true });
  console.log("PASS", result);
} catch (error) {
  if (mobilePage) {
    await mobilePage.screenshot({ path: join(output, "failure.png") }).catch(() => {});
    await writeFile(
      join(output, "failure.txt"),
      await mobilePage.locator("body").innerText(),
    ).catch(() => {});
  }
  await writeFile(
    join(output, "failure.json"),
    JSON.stringify(
      { passed: false, checks, error: String(error), checkedAt: new Date().toISOString() },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser?.close();
  if (native?.pid && native.exitCode === null && native.signalCode === null) {
    await new Promise((done) => {
      native.once("exit", done);
      native.kill();
    });
  }
  broker.close();
  mobileServer.close();
  await api.close();
  await rm(join(homedir(), ".lumo/instances", identifier), { recursive: true, force: true });
  await rm(temp, { recursive: true, force: true });
}
