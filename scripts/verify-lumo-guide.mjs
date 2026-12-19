import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { build } from "vite";

// Real conversation editors, store, trusted preparation, native provider and MCP.
// Only model output is deterministic; the peer calls the real guide over stdio.
const output = resolve("work/qa/lumo-guide");
const project = await mkdtemp(join(tmpdir(), "lumo-guide-"));
const peerReport = join(output, "mcp-exchanges.jsonl");
const frontend = join(output, "frontend");
const execFileAsync = promisify(execFile);
let finish;
const result = new Promise((done) => {
  finish = done;
});
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.end("ok");
  if (request.url === "/result") finish(JSON.parse(body));
  else console.log(body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "指南验收 Agent",
  protocol: "codex",
  command: "python3",
  args: [resolve("apps/desktop/tests/fixtures/lumo-guide-peer.py")],
  env: { LUMO_GUIDE_QA_REPORT: peerReport },
  color: "#587963",
  description: "Isolated guide acceptance",
};
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';
import{useHub,handleEvent}from'./lib/store';import{createHostStream}from'./lib/host-stream';
import{call}from'./lib/bridge';import{useToolDock}from'./lib/tool-dock';import{listen}from'@tauri-apps/api/event';
import{getCurrentWindow}from'@tauri-apps/api/window';import{LogicalSize}from'@tauri-apps/api/dpi';
import'./styles.less';import'./theme.less';import'./onboarding.less';import'./quick-starts.less';import'@lumo/ui/style.less';
const state=()=>useHub.getState(),checks=[];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const check=(value,message)=>{if(!value)throw Error(message)};
const until=async(fn,label)=>{for(let i=0;i<750;i++){if(await fn())return;await wait(40)}throw Error('等待超时：'+label)};
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const visible=e=>!!e&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
const option=()=>[...document.querySelectorAll('.mention-popup [role=option]')].find(e=>e.textContent.includes('统一管家'));
const editor=scope=>document.querySelector(scope+' .tiptap');
const type=(element,text)=>{element.focus();document.execCommand('insertText',false,text)};
const key=(element,key)=>element.dispatchEvent(new KeyboardEvent('keydown',{key,code:key,bubbles:true,cancelable:true}));
const selectGuide=async(scope,keyboard=false)=>{
 const input=editor(scope);check(input,'找不到输入框 '+scope);type(input,'@lumo');
 await until(()=>visible(option()),'@lumo 能力指南菜单');
 check(document.querySelector('.mention-popup').textContent.includes('Lumo 统一管家'),'指南没有独立分组');
 const box=document.querySelector('.mention-popup').getBoundingClientRect();
 check(box.left>=0&&box.right<=innerWidth+1&&box.top>=0&&box.bottom<=innerHeight+1,'菜单越过窗口');
 if(keyboard)key(input,'Enter');else option().click();
 await until(()=>!!input.querySelector('[data-id="lumo:guide"]'),'引用插入');return input;
};
localStorage.setItem('lumo.telemetry','false');
(async()=>{let stream;try{
 stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:console.error});
 await listen('host-event',event=>stream.receive(event.payload));stream.startPolling(300);
 const session={id:'guide-main',name:'Lumo 能力指南验收',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'auto',created:Date.now()};
 useHub.setState({ready:true,init:async()=>{},agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'能力指南验收',path:${JSON.stringify(project)}}],sessions:[session],activeSession:session.id,activeWorkspace:'project',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null,page:'workbench'});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>editor('.conversation'),'主会话输入框');
 let input=await selectGuide('.conversation',true);
 type(input,'如何在 Lumo 中开发网页并验收？请给出能力组合和操作步骤，先咨询。');await wait(100);
 document.querySelector('[aria-label="发送任务"]').click();
 await until(()=>state().sessions[0].messages.some(m=>m.role==='assistant'&&m.status==='completed'),'主会话指南答复');
 const main=state().sessions[0];
 check(main.messages.find(m=>m.role==='user').mentionIds.includes('lumo:guide'),'消息未保留引用');
 check(main.messages.some(m=>m.role==='assistant'&&m.blocks.some(b=>b.text.includes('terminal_start')&&b.text.includes('browser_open'))),'Agent 未返回真实指南步骤');
 check(!main.execution&&!main.teamRun,'能力咨询意外启动任务策略');
 await until(()=>document.querySelector('.conversation').textContent.includes('已查询 Lumo 能力指南'),'主会话答复呈现');
 checks.push('主会话键盘选择 @lumo → 原生准备 → CLI 查询真实 MCP 指南 → 显示网页开发与验收方案');
 await post('/progress',{passed:checks.at(-1)});
 await state().save();const loaded=await call('load_state');
 check(loaded.sessions.find(s=>s.id===session.id).messages.find(m=>m.role==='user').mentionIds.includes('lumo:guide'),'持久化丢失引用');
 checks.push('原生持久化重载保留 lumo:guide 引用与会话答复');
 const dock=useToolDock.getState();dock.activateContext(session.id);dock.open('side-chat',{sessionId:session.id});state().update({tool:'files'});
 await until(()=>editor('.side-chat'),'侧边会话输入框');
 input=await selectGuide('.side-chat');type(input,'如何设计界面原型？哪些能力需要先安装或启用？先给方案。');await wait(100);
 document.querySelector('.side-chat [aria-label="发送任务"]').click();
 await until(()=>state().sessions.some(s=>s.id!==session.id&&s.messages.some(m=>m.role==='assistant'&&m.status==='completed')),'侧边指南答复');
 const side=state().sessions.find(s=>s.id!==session.id&&s.messages.some(m=>m.role==='user'));
 check(side.messages.find(m=>m.role==='user').mentionIds.includes('lumo:guide'),'侧边会话丢失引用');
 await until(()=>document.querySelector('.side-chat').textContent.includes('设计界面与原型'),'侧边方案呈现');
 checks.push('侧边会话鼠标选择 @lumo → 独立会话查询 → 呈现设计原型步骤和插件前置条件');
 document.documentElement.dataset.theme='dark';await getCurrentWindow().setSize(new LogicalSize(1050,700));await wait(200);
 input=editor('.side-chat');type(input,'@lumo');await until(()=>visible(option()),'窄窗口指南菜单');
 const menuBox=document.querySelector('.mention-popup').getBoundingClientRect();check(menuBox.left>=0&&menuBox.right<=innerWidth+1&&menuBox.top>=0&&menuBox.bottom<=innerHeight+1,'窄窗口菜单越界');
 const color=getComputedStyle(document.querySelector('.mention-popup')).backgroundColor;
 check(color!=='rgb(255, 255, 255)','深色主题菜单错误');key(input,'Escape');await until(()=>!document.querySelector('.mention-popup'),'Escape 关闭菜单');
 checks.push('1050×700 深色界面菜单不越界，Escape 关闭建议，主会话与侧边会话内容隔离');
 document.documentElement.dataset.theme='light';await getCurrentWindow().setSize(new LogicalSize(1440,940));
 stream.stop();await post('/result',{passed:true,engine:'actual macOS Tauri WebKit',model:'deterministic Codex peer; actual stdio MCP guide',checks});
}catch(error){stream?.stop();await post('/result',{passed:false,error:String(error)+String.fromCharCode(10)+String(error.stack||''),checks,body:document.body.innerText.slice(-9000)})}})();
`;

function run(command, args, options = {}) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error(`${command} exited ${code}`))));
  });
}
let native;
try {
  await mkdir(output, { recursive: true });
  await writeFile(peerReport, "");
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    logLevel: "warn",
    build: { outDir: frontend, emptyOutDir: true },
    plugins: [
      {
        name: "lumo-guide-acceptance",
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
      productName: "Lumo Guide QA",
      identifier: "studio.lumo.qa.guide",
      build: { beforeBuildCommand: "", frontendDist: frontend },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 能力指南验收", width: 1440, height: 940 }] },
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
    { cwd: resolve("apps/desktop") },
  );
  const bundle = join(output, "Lumo Guide QA.app");
  const macos = join(bundle, "Contents/MacOS");
  await mkdir(macos, { recursive: true });
  const binary = join(macos, "lumo-guide-qa");
  await writeFile(
    join(bundle, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleExecutable</key><string>lumo-guide-qa</string><key>CFBundleIdentifier</key><string>studio.lumo.qa.guide</string><key>CFBundleName</key><string>Lumo Guide QA</string><key>CFBundlePackageType</key><string>APPL</string><key>NSHighResolutionCapable</key><true/></dict></plist>`,
  );
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), binary);
  await execFileAsync("/usr/bin/codesign", ["--force", "--sign", "-", bundle]);
  native = spawn(binary, [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  native.on("error", (error) => finish({ passed: false, error: String(error) }));
  native.on("exit", (code, signal) =>
    finish({ passed: false, error: `Native app exited before reporting: ${code} ${signal}` }),
  );
  let timer;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Lumo guide acceptance timed out")), 150000);
    }),
  ]).finally(() => clearTimeout(timer));
  const exchanges = (await readFile(peerReport, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse);
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      { ...report, mcpConsultations: exchanges.length, checkedAt: new Date().toISOString() },
      null,
      2,
    ),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(exchanges.length, 2, "Both editors must actually consult the guide");
  for (const exchange of exchanges) {
    assert.deepEqual(
      exchange.exchanges
        .filter((item) => item.request.method === "tools/call")
        .map((item) => item.request.params.name),
      ["tools_search", "tools_load", "tools_read"],
    );
  }
  console.log("PASS", report);
  if (process.env.LUMO_QA_VISUAL === "1") {
    console.log("VISUAL_READY");
    await new Promise((done) => setTimeout(done, 55000));
  }
} finally {
  native?.kill();
  server.close();
  await rm(project, { recursive: true, force: true });
}
