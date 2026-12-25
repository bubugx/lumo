import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "vite";

// Real macOS Tauri/WebKit, host preparation, ACP subprocess, approval and files.
// A deterministic peer replaces model inference; no paid account is used.
if (process.platform !== "darwin") throw Error("This native acceptance currently targets macOS.");
const output = resolve("work/qa/first-task-native");
const identifier = "studio.lumo.qa.firsttask." + Date.now();
const stateRoot = join(homedir(), ".lumo/instances", identifier);
const frontend = join(output, "frontend");
const log = join(output, "peer.jsonl");
await mkdir(output, { recursive: true });
await writeFile(log, "");
let finish;
const result = new Promise((done) => {
  finish = done;
});
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.end("{}");
  if (req.url === "/result") finish(JSON.parse(body));
  else console.log(body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "first-task-fixture",
  name: "本机示例验收 Agent",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/first-task-peer.mjs")],
  protocol: "acp",
  env: { LUMO_FIRST_TASK_QA_LOG: log },
  description: "Deterministic local ACP peer",
  color: "#587963",
};
const entry = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';
import{useHub,handleEvent,patchSession,refreshAgentDetections}from'./lib/store';import{createHostStream}from'./lib/host-stream';
import{call}from'./lib/bridge';import{listen}from'@tauri-apps/api/event';
import{prepareOnboarding,useOnboarding}from'./lib/onboarding';
import'./styles.less';import'./theme.less';import'./onboarding.less';import'./quick-starts.less';import'@lumo/ui/style.less';
localStorage.setItem('lumo.telemetry','false');
const state=()=>useHub.getState(),progress=()=>useOnboarding.getState().progress;
const wait=ms=>new Promise(done=>setTimeout(done,ms));
const check=(value,message)=>{if(!value)throw Error(message)};
const until=async(fn,label)=>{for(let i=0;i<1000;i++){if(await fn())return;await wait(40)}throw Error('等待超时：'+label)};
const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text&&!b.disabled);
const post=(path,value)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});
(async()=>{let stream;const checks=[];try{
 const second=localStorage.getItem('first-task-qa-reloaded')==='yes';
 const initial=await prepareOnboarding();
 const saved=second?await call('load_state'):null;
 useHub.setState({...saved,ready:true,init:async()=>{},agents:[${JSON.stringify(agent)}],detections:[],profiles:[],providerInstances:[],resources:[],roles:[],plugins:[],workspaces:[],sessions:saved?.sessions||[],activeSession:saved?.activeSession||'',activeWorkspace:'',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null,page:'workbench'});
 stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:e=>console.error(e)});
 await listen('host-event',event=>stream.receive(event.payload));stream.startPolling(250);
 createRoot(document.getElementById('root')).render(<App initialOnboarding={initial}/>);
 if(!second){
  await until(()=>button('进入工作台'),'实际检测与引导');
  check(state().sessions.every(s=>!s.messages.length),'引导检测意外发送了任务');
  button('进入工作台').click();
  await until(()=>button('体验示例'),'首次任务卡片');
  button('体验示例').click();button('体验示例')?.click();
  await until(()=>state().sessions.some(s=>s.status==='approval'),'真实原生审批');
  const sample=state().sessions.find(s=>s.id===progress().sampleSessionId);
  check(sample&&sample.permissionMode==='ask','示例未使用请求批准');
  check(!sample.teamRun&&!sample.execution,'示例意外启动团队或持续任务');
  await until(()=>button('允许此次操作'),'可见审批按钮');button('允许此次操作').click();
  await until(()=>!!progress().sampleCompletedAt,'实际文件产物验证');
  check(progress().sampleRunId,'未绑定真实执行记录');
  check(progress().samplePath.endsWith('Lumo-待办清单.md'),'未找到真实示例文件');
  await until(()=>button('打开成果'),'打开成果按钮');button('打开成果').click();
  await until(()=>!!progress().artifactOpenedAt,'真实预览打开记录');
  check(document.body.innerText.includes('整理本周资料'),'未展示文件正文');
  await state().save();
  await post('/progress',{checks:['实际 Agent 检测与引导','真实普通会话及一次主动示例','实际 ACP 权限审批','真实文件清单、读取和工作台预览']});
  localStorage.setItem('first-task-qa-reloaded','yes');
  localStorage.setItem('first-task-qa-session',sample.id);
  stream.stop();location.reload();return;
 }
 await until(()=>useOnboarding.getState().loaded,'原生进度重载');
 const sampleId=localStorage.getItem('first-task-qa-session');
 check(!initial&&!document.querySelector('.setup-guide'),'重载意外重放首次引导');
 check(progress().sampleSessionId===sampleId&&progress().artifactOpenedAt,'原生保存丢失示例进度');
 check(state().sessions.find(s=>s.id===sampleId)?.messages.some(m=>m.role==='assistant'&&m.status==='completed'),'重载丢失原会话');
 await wait(800);
 const stored=await call('load_onboarding_progress');check(stored.sampleSessionId===sampleId,'原生持久记录不一致');
 await refreshAgentDetections();
 const own=state().newSession('single');
 check(own?.agentId===${JSON.stringify(agent.id)},'第二项任务未沿用可用 Agent');
 patchSession(own.id,s=>({...s,name:'自己的第二项任务',renamed:true,titleStatus:'generated'}));
 await state().send('LUMO_QA_OWN_TASK 请用一句话确认这是自己的第二项任务。',[],{sessionId:own.id});
 await until(()=>state().sessions.find(s=>s.id===own.id)?.status==='completed','自己的第二项任务完成');
 check(state().sessions.find(s=>s.id===own.id).messages.some(m=>m.role==='assistant'&&m.blocks?.some(b=>b.type==='text'&&b.text.includes('自己的第二项任务已完成'))),'第二项任务结果不可见');
 check(progress().sampleSessionId===sampleId&&progress().samplePath===stored.samplePath,'普通任务覆盖了示例记录');
 const cancel=state().newSession('single');
 patchSession(cancel.id,s=>({...s,name:'主动停止的任务',renamed:true,titleStatus:'generated'}));
 const cancelling=state().send('LUMO_QA_CANCEL_TASK 等待用户主动停止。',[],{sessionId:cancel.id});
 await until(()=>state().sessions.find(s=>s.id===cancel.id)?.status==='thinking','实际执行中状态');
 await wait(500);await state().stop(cancel.id);await cancelling;
 await until(()=>state().sessions.find(s=>s.id===cancel.id)?.status==='cancelled','生产停止入口');
 checks.push('首次引导进入真实普通会话','双击只发送一项示例任务','真实 ACP 子进程与批准后文件写入','宿主清单与文件正文验证','实际 Markdown 文件预览','重载保留原生进度且不自动重发','新建并完成自己的第二项任务','通过生产停止入口取消实际任务');
 stream.stop();await post('/result',{passed:true,engine:'macOS Tauri/WebKit',model:'deterministic ACP peer, no remote model',checks,sampleId,samplePath:progress().samplePath});
}catch(error){stream?.stop();await post('/result',{passed:false,error:String(error)+'\\n'+String(error.stack||''),checks,body:document.body.innerText.slice(-9000)})}})();
`;
let native;
async function run(command, args, options = {}) {
  await new Promise((done, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error(command + " exited " + code))));
  });
}
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: frontend, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "first-task-native",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return entry;
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      productName: "Lumo First Task QA",
      identifier,
      build: { beforeBuildCommand: "", frontendDist: frontend },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 首次任务验收", width: 1440, height: 940 }] },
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
    { cwd: resolve("apps/desktop"), env: { ...process.env, CARGO_NET_OFFLINE: "true" } },
  );
  const bundle = join(output, "Lumo First Task QA.app");
  const macos = join(bundle, "Contents/MacOS");
  await mkdir(macos, { recursive: true });
  const binary = join(macos, "lumo-first-task-qa");
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), binary);
  await writeFile(
    join(bundle, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleExecutable</key><string>lumo-first-task-qa</string><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleName</key><string>Lumo First Task QA</string><key>CFBundlePackageType</key><string>APPL</string><key>NSHighResolutionCapable</key><true/></dict></plist>`,
  );
  await promisify(execFile)("/usr/bin/codesign", ["--force", "--sign", "-", bundle]);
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
    finish({ passed: false, error: `Native app exited: ${code} ${signal}` }),
  );
  let timer;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Native first-task acceptance timed out")), 150000);
    }),
  ]).finally(() => clearTimeout(timer));
  const prompts = (await readFile(log, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        ...report,
        prompts: prompts.length,
        samplePrompts: prompts.filter((item) => item.kind === "sample").length,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(
    prompts.filter((item) => item.kind === "sample").length,
    1,
    "Double click or reload dispatched another example",
  );
  assert.equal(
    prompts.filter((item) => item.kind === "own").length,
    1,
    "Second task did not dispatch exactly once",
  );
  assert.equal(
    prompts.filter((item) => item.kind === "cancel").length,
    1,
    "Cancellation task did not dispatch exactly once",
  );
  console.log("PASS", JSON.stringify(report, null, 2));
} finally {
  native?.kill();
  server.close();
  if (process.env.LUMO_QA_KEEP_DATA !== "1") await rm(stateRoot, { recursive: true, force: true });
}
