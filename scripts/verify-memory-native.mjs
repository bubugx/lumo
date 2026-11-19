import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/deploy/memory-native");
const identifier = "studio.lumo.qa.memory." + Date.now();
const stateRoot = join(homedir(), ".lumo/instances", identifier);
const temp = await mkdtemp(join(tmpdir(), "lumo-memory-"));
const project = join(temp, "project");
await mkdir(project);
const nativeBinary = resolve("apps/desktop/src-tauri/target/debug/lumo");
let finish;
const result = new Promise((done) => (finish = done));
async function mcp(scope, session, name, args) {
  const peer = spawn(
    nativeBinary,
    ["--memory-mcp", stateRoot, scope, session],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  return new Promise((done, reject) => {
    const timer = setTimeout(() => {
      peer.kill();
      reject(Error("memory MCP timeout"));
    }, 15000);
    const lines = createInterface({ input: peer.stdout });
    lines.on("line", (line) => {
      const v = JSON.parse(line);
      if (v.id === 2) {
        clearTimeout(timer);
        peer.kill();
        done(v.result);
      }
    });
    peer.on("error", reject);
    peer.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "lumo-qa", version: "1" },
        },
      }) + "\n",
    );
    peer.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name, arguments: args },
      }) + "\n",
    );
  });
}
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const part of req) body += part;
  try {
    const data = body ? JSON.parse(body) : {};
    if (req.url === "/result") {
      finish(data);
      res.end("{}");
    } else if (req.url === "/mcp") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          await mcp(data.scope, data.session, data.name, data.args),
        ),
      );
    } else {
      res.statusCode = 404;
      res.end();
    }
  } catch (e) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: e.message }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "记忆验收 Agent",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/acp-memory-peer.mjs")],
  protocol: "acp",
  env: {},
  description: "本地协议夹具",
  color: "#777",
};
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent}from'./lib/store';import{createHostStream}from'./lib/host-stream';import{call}from'./lib/bridge';import{listen}from'@tauri-apps/api/event';import{initializeTheme}from'./lib/theme';import{MemorySettings}from'./components/MemorySettings';import'./styles.css';import'./theme.css';import'./pet.css';import'./onboarding.css';import'./quick-starts.css';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(v,m)=>{if(!v)throw Error(m)},state=()=>useHub.getState();
const until=async(fn,label)=>{for(let i=0;i<300;i++){if(await fn())return;await wait(40);}throw Error('等待超时：'+label)};
const post=async(path,data)=>{const r=await fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});if(!r.ok)throw Error(await r.text());return r.json()};
(async()=>{try{
 const stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:error=>{throw error}});await listen('host-event',event=>stream.receive(event.payload));
 const workspace={version:1,agents:[${JSON.stringify(agent)}],profiles:[],roles:[],resources:[],plugins:[],workspaces:[{id:'project',name:'记忆项目',path:${JSON.stringify(project)}}],sessions:[{id:'session',name:'记忆验收',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'session',activeWorkspace:'project',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,page:'workbench',tool:null};
 await call('save_state',{snapshot:workspace});useHub.setState({...workspace,ready:true,init:async()=>{},detections:[{id:'codex',installed:true}]});
 const root=createRoot(document.getElementById('root'));root.render(<App initialOnboarding={false}/>);await until(()=>document.querySelector('.conversation'),'会话页面');
 const started=performance.now();await state().send('以后默认使用中文回答。项目缓存采用 Redis 保存。');const firstMs=performance.now()-started;
 await until(async()=>{const o=await call('memory_overview');return o.turns.some(t=>t.status!=='pending')},'原生完成事件收录');let overview=await call('memory_overview');check(overview.stats.active===1,'长期偏好没有自动收录');check(overview.turns[0].assistantText.includes('CURRENT_REPLY'),'真实 CLI 输出没有收录');check(overview.turns[0].summaryMethod==='agent'&&overview.turns[0].summary.includes('TTL'),'Agent 整理没有随完成回执发布');
 const turn=overview.turns[0];const proposed=await post('/mcp',{scope:turn.scope,session:'session',name:'memory_remember',args:{sourceRunId:turn.id,content:'项目缓存采用 Redis',type:'episodic',quote:'项目缓存采用 Redis'}});check(proposed.isError,'已完成任务仍可追加伪造来源');
 const searched=await post('/mcp',{scope:turn.scope,session:'session',name:'memory_search',args:{query:'中文'}});check(searched.content[0].text.includes('中文'),'真实 stdio MCP 未检索到记忆');
 const first=state().sessions.find(s=>s.id==='session');state().update({sessions:[...state().sessions,{...first,id:'followup',name:'全新会话召回验收',nativeIds:{},messages:[],status:'idle'}],activeSession:'followup'});await state().save();await state().send('FOLLOWUP_MEMORY_PROBE：继续检查 Redis 项目缓存');await until(async()=>{const o=await call('memory_overview');return o.turns.some(t=>t.sessionId==='followup'&&t.status!=='pending')},'新会话完成');overview=await call('memory_overview');check(overview.turns.some(t=>t.assistantText.includes('MEMORY_APPLIED')&&t.assistantText.includes('SOURCE_READ_OK')),'独立 Agent 没有实际收到并使用记忆或读取来源');check(overview.stats.recalledScenes>0,'历史经验没有自动召回');check(overview.stats.recalls>=2,'新轮次没有召回记忆');check(overview.stats.recallTokens<=overview.settings.recallBudget,'召回超出预算');
 root.render(<div style={{height:'100%',overflow:'auto',padding:30}}><MemorySettings/></div>);await until(()=>document.querySelector('.memory-node.fact'),'图谱节点');
 [...document.querySelectorAll('.memory-node.fact')].find(n=>n.textContent.includes('中文')).dispatchEvent(new MouseEvent('click',{bubbles:true}));await until(()=>document.querySelector('.memory-evidence blockquote'),'原话证据');check(document.querySelector('.memory-evidence').textContent.includes('中文'),'原话显示不正确');
 const pin=[...document.querySelectorAll('button')].find(b=>b.textContent==='固定');pin.click();await until(async()=> (await call('memory_overview')).stats.pinned===1,'固定持久化');
 await until(()=>![...document.querySelectorAll('button')].find(b=>b.textContent==='记忆设置')?.disabled,'记忆操作完成');const settings=[...document.querySelectorAll('button')].find(b=>b.textContent==='记忆设置');settings.click();await until(()=>document.querySelector('.memory-config'),'记忆设置弹窗');const toggles=document.querySelectorAll('.memory-toggle input');toggles[0].click();[...document.querySelectorAll('button')].find(b=>b.textContent==='保存设置').click();await until(async()=>!(await call('memory_overview')).settings.enabled,'关闭收集持久化');
 const oldSettings=(await call('memory_overview')).settings;await call('memory_configure',{settings:{...oldSettings,enabled:true,recallEnabled:false}});const blocked=await post('/mcp',{scope:turn.scope,session:'session',name:'memory_search',args:{query:'中文'}});check(JSON.parse(blocked.content[0].text).results.length===0,'关闭召回后仍泄露记忆');
 await call('memory_configure',{settings:{...oldSettings,enabled:true,recallEnabled:true}});
 const id='fact:'+overview.facts.find(f=>f.state==='active').id;await call('memory_mutate',{id,action:'delete'});check((await call('memory_overview')).stats.active===0,'删除没有持久化');
 await call('memory_prune',{apply:false});const reloaded=await call('load_state');check(reloaded.sessions.reduce((n,s)=>n+s.messages.length,0)>=4,'记忆操作破坏了原会话');
 const report={passed:true,nativeCommands:true,realAgentCapture:true,agentSummaryPersisted:true,freshSessionMemoryApplied:true,deferredToolDiscovery:true,agentSourceRead:true,automaticExperienceRecall:true,stdioMcpRecall:true,lateWriteRejected:true,graphEvidence:true,pinPersistence:true,settingsPersistence:true,recallDisabled:true,deletionPersistence:true,originalConversationPreserved:true,firstTaskMs:Math.round(firstMs),recallTokens:overview.stats.recallTokens,budget:overview.settings.recallBudget};await post('/result',report);
 }catch(error){await post('/result',{passed:false,error:String(error),stack:error.stack,body:document.body.innerText.slice(-1800)});}})();
`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "memory-native-entry",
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
      productName: "Lumo Memory QA",
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo 记忆管理验收",
            width: 1440,
            height: 940,
            titleBarStyle: "Overlay",
            hiddenTitle: true,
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
      {
        cwd: resolve("apps/desktop"),
        stdio: "inherit",
        env: {
          ...process.env,
          CARGO_PROFILE_DEV_DEBUG: "0",
          CARGO_INCREMENTAL: "0",
        },
      },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done() : reject(Error("native build " + code)),
    );
  });
  native = spawn(nativeBinary, [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(
          () => reject(Error("memory native timeout")),
          120000,
        )),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    "work/deploy/memory-native-result.json",
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
  await rm(stateRoot, { recursive: true, force: true });
  await rm(temp, { recursive: true, force: true });
}
