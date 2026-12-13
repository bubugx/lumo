import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/deploy/host-recovery-native");
const temp = await mkdtemp(join(tmpdir(), "lumo-host-recovery-"));
const identifier = "studio.lumo.qa.host-recovery-" + Date.now();
const qaRoot = join(homedir(), ".lumo/instances", identifier);
await rm(qaRoot, { recursive: true, force: true });
const project = join(temp, "project");
await mkdir(project);
const runLog = join(temp, "launches.jsonl");
let phase = 1,
  stageDone,
  finish;
const stage = new Promise((r) => (stageDone = r)),
  result = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/phase") {
    res.end(JSON.stringify({ phase }));
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (req.url === "/corrupt") {
    await writeFile(join(qaRoot, "workspace.json"), "{corrupt fixture bytes");
    res.end("ok");
    return;
  }
  res.end("ok");
  if (req.url === "/stage") {
    console.log("STAGE", raw);
    stageDone(JSON.parse(raw));
  }
  if (req.url === "/result") finish(JSON.parse(raw));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "恢复验收 Agent",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/recovery-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_RUN_LOG: runLog },
  description: "Local recovery peer",
  color: "#777",
};
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent,restoreHostSnapshot}from'./lib/store';import{createHostStream}from'./lib/host-stream';import{call}from'./lib/bridge';import{initial}from'./lib/hub-defaults';import{listen}from'@tauri-apps/api/event';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const wait=ms=>new Promise(r=>setTimeout(r,ms));const check=(value,label)=>{if(!value)throw Error(label)};
const until=async(fn,label)=>{for(let i=0;i<400;i++){if(await fn())return;await wait(30);}throw Error('等待超时：'+label)};
const state=()=>useHub.getState();const capture=()=>Object.fromEntries(Object.keys(initial).map(key=>[key,state()[key]]));
const post=(path,value)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});
(async()=>{try{
 const phase=await(await fetch(${JSON.stringify(endpoint + "/phase")})).json();
 if(phase.phase===1 && sessionStorage.getItem('qa-reload')==='1'){
  useHub.setState({detect:async()=>{},scan:async()=>{}});
  createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
  await until(()=>state().ready && state().sessions[0]?.messages.some(message=>message.status==='thinking'&&message.blocks.some(b=>b.text.includes('RECOVERY_PENDING'))),'WebView 重载后继续在途任务');
  const instance=sessionStorage.getItem('qa-plugin-instance');
  const stale=await call('plugin_surface_diagnostic',{instance}).then(()=>true,()=>false);
  check(instance&&!stale,'重载后旧插件实例仍可用');
  await post('/stage',{ready:true,rendererReloadPreservedRun:true,rendererReloadClosedPlugin:true,cursor:state().hostEventCursor});return;
 }
 if(phase.phase===2){
  useHub.setState({detect:async()=>{},scan:async()=>{}});
  createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
  await until(()=>state().ready,'重启后宿主恢复');
  const session=state().sessions[0];
  await until(()=>state().sessions[0].messages.some(message=>message.role==='assistant'&&message.blocks.some(b=>b.text.includes('RECOVERY_PENDING'))&&message.status==='cancelled'),'中断回执收敛');
  const outputs=state().sessions[0].messages.flatMap(message=>message.blocks).filter(b=>b.text==='RECOVERY_COMPLETE');
  check(outputs.length===2,'重启后历史输出重复或丢失');
  check(state().hostEventCursor===await call('host_event_head'),'重启事件未完整回放');
  check(state().page==='workbench','工作台不可用');
  await state().save();
  await post('/result',{passed:true,checkpointSuffixReplay:true,durableReplayAfterDisconnect:true,staleSaveRejected:true,corruptFileBackup:true,restartInterrupted:true,noReexecution:true,usageExactOnce:true,nativeThreadIdentityPreserved:true,engine:'actual macOS WebKit'});return;
 }
 useHub.setState({...initial,ready:true,init:async()=>{},agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'恢复验收项目',path:${JSON.stringify(project)}}],sessions:[{id:'qa',name:'宿主恢复验收',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'qa',activeWorkspace:'project',petEnabled:false,sidebarCollapsed:true,tool:null});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 let connected=true,restores=0;
 const stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:50}),snapshot:()=>call('host_event_snapshot',{localSnapshot:capture()}),restore:snapshot=>{restores++;restoreHostSnapshot(snapshot)},apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});else if(event.kind==='command.interrupted')handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:'done',data:{status:'cancelled'}});state().update({hostEventCursor:event.sequence});},error:error=>{throw error;}});
 await listen('host-event',event=>{if(connected)stream.receive(event.payload)});stream.startPolling(80);
 const stale=capture();
 await state().send('FIRST');await stream.sync();await state().save();
 const saved=capture(),usage=state().usageRecords;
 check(Object.keys(state().usageRecords).length===1,'CLI 未上报真实协议用量');
 const boundary=await call('host_event_compact',{keepEvents:0});check(boundary>0,'没有清理历史前缀');
 check((await call('host_event_replay',{cursor:0})).snapshotRequired,'旧游标未要求快照');
 connected=false;
 useHub.setState({sessions:stale.sessions,hostEventCursor:0,usageRecords:{}});
 await stream.sync();
 check(restores===1,'没有从持久快照恢复');
 check(Object.values(state().sessions[0].nativeIds).includes('recovery-thread'),'恢复丢失 CLI 原生会话身份');
 check(Object.keys(state().usageRecords).length===Object.keys(usage).length&&Object.entries(usage).every(([key,record])=>Object.entries(record).every(([field,value])=>state().usageRecords[key]?.[field]===value)),'恢复时重复计量');
 check(state().sessions[0].messages.flatMap(m=>m.blocks).filter(b=>b.text==='RECOVERY_COMPLETE').length===1,'快照输出丢失或重复');
 let rejected=false;try{await call('save_state',{snapshot:stale})}catch{rejected=true}check(rejected,'旧 WebView 覆盖了新投影');
 await state().send('SECOND');await stream.sync();await state().save();
 check(state().sessions[0].messages.flatMap(m=>m.blocks).filter(b=>b.text==='RECOVERY_COMPLETE').length===2,'快照后缀输出重复或丢失');
 check(Object.values(state().usageRecords).reduce((sum,r)=>sum+(r.totalTokens||0),0)===120,'快照后用量不准确');
 await call('host_event_compact',{keepEvents:0});
 await post('/corrupt',{});
 const recovered=await call('load_state');check(recovered.recoveryNotice,'损坏文件未恢复');
 check(recovered.sessions[0].messages.length===state().sessions[0].messages.length,'损坏文件恢复丢失会话');
 restoreHostSnapshot(recovered);await state().save();
 void state().send('HALT_NOW');
 await until(()=>state().sessions[0].messages.some(m=>m.blocks.some(b=>b.text==='RECOVERY_PENDING')),'宿主中断前部分输出');
 await stream.sync();await state().save();stream.stop();
 const instance=crypto.randomUUID();
 await call('plugin_surface_open',{instance,document:'<!doctype html><title>Lumo QA</title><p>插件隔离验收</p>',bounds:{x:20,y:100,width:300,height:200}});
 const main=await call('plugin_surface_diagnostic',{instance:null});
 await until(async()=>{const plugin=await call('plugin_surface_diagnostic',{instance});return plugin.webProcessId>0 && plugin.webProcessId!==main.webProcessId;},'插件使用独立 WebContent');
 sessionStorage.setItem('qa-plugin-instance',instance);
 sessionStorage.setItem('qa-reload','1');location.reload();
}catch(error){await post('/result',{passed:false,error:String(error)+' '+String(error.stack||''),body:document.body.innerText.slice(-3000)});}})();`;
let native;
const launch = () =>
  spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
const timeout = (job, label) => {
  let timer;
  return Promise.race([
    job,
    new Promise((_, reject) => (timer = setTimeout(() => reject(Error(label)), 90000))),
  ]).finally(() => clearTimeout(timer));
};
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "recovery-native-entry",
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
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo 宿主恢复原生验收",
            width: 1280,
            height: 860,
            titleBarStyle: "Overlay",
            hiddenTitle: true,
            trafficLightPosition: { x: 12, y: 26 },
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
  native = launch();
  const first = await timeout(Promise.race([stage, result]), "first native recovery stage timeout");
  assert.equal(first.ready, true, JSON.stringify(first));
  const duplicate = launch();
  try {
    const stopped = await timeout(
      new Promise((done, reject) => {
        duplicate.once("error", reject);
        duplicate.once("exit", done);
      }),
      "duplicate native process did not release",
    );
    assert.equal(stopped, 0, "Duplicate process accessed the running data root");
  } finally {
    duplicate.kill();
  }
  const exited = new Promise((r) => native.once("exit", r));
  native.kill("SIGKILL");
  await exited;
  phase = 2;
  native = launch();
  const report = await timeout(result, "restart native recovery timeout");
  const launches = (await readFile(runLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(launches.length, 3, "Recovery relaunched a command");
  const backups = (await readdir(qaRoot)).filter((name) => name.includes("recovery-"));
  assert.ok(
    backups.some((name) => name.includes("recovery-ui-")),
    "Missing stale UI backup",
  );
  const originals = await Promise.all(backups.map((name) => readFile(join(qaRoot, name), "utf8")));
  assert.ok(
    originals.includes("{corrupt fixture bytes"),
    "Corrupt original was overwritten without backup",
  );
  const final = {
    ...report,
    rendererReloadPreservedRun: first.rendererReloadPreservedRun,
    rendererReloadClosedPlugin: first.rendererReloadClosedPlugin,
    sameDataRootRejected: true,
    launchCount: launches.length,
    backups: backups.length,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/agent-install-research/host-recovery-native-result.json",
    JSON.stringify(final, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", final);
} finally {
  if (native && native.exitCode === null) {
    const stopped = new Promise((done) => native.once("exit", done));
    native.kill();
    await stopped;
  }
  server.close();
  await rm(temp, { recursive: true, force: true });
  await rm(qaRoot, { recursive: true, force: true });
}
