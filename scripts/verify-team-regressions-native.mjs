// Production App, store, protocol adapters and host scheduler in an isolated
// native instance. Synthetic logs contain no user prompts or credentials.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, rm, copyFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir, homedir } from "node:os";
import assert from "node:assert/strict";
const output = resolve("work/team-regressions-2026-11-24");
await mkdir(output, { recursive: true });
const identifier = "studio.lumo.qa.team-regressions." + Date.now(),
  root = join(homedir(), ".lumo/instances", identifier);
const temp = await mkdtemp(join(tmpdir(), "lumo-regressions-")),
  project = join(temp, "project"),
  log = join(temp, "turns.jsonl");
await mkdir(project);
await writeFile(log, "");
let native, finish;
const done = new Promise((r) => (finish = r)),
  progress = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const value = JSON.parse(raw || "{}");
  res.end("{}");
  if (req.url === "/done") finish(value);
  else {
    progress.push(value);
    console.log("PROGRESS", JSON.stringify(value));
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const agent = {
  id: "codex",
  name: "回归验收 Agent",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/team-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_TEAM_PROJECT: project, LUMO_QA_TEAM_LOG: log },
  color: "#777",
};
const source = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{initial}from'./lib/hub-defaults';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import{initializeTheme}from'./lib/theme';import{visibleTeamText}from'./lib/team-control';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
const wait=ms=>new Promise(r=>setTimeout(r,ms)),post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)}),check=(v,m)=>{if(!v)throw Error(m)};
const state=()=>useHub.getState(),chat=id=>state().sessions.find(s=>s.id===id),until=async(fn,label)=>{for(let i=0;i<4500;i++){if(await fn())return;await wait(40)}throw Error(label+' / '+state().notice)};
const create=id=>{const session={id,name:id,workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},permissionMode:'full',created:Date.now(),status:'completed',messages:[{id:id+'-old-u',role:'user',name:'你',time:1,blocks:[{id:'old-text',type:'text',text:'此前普通对话，只作为背景。'}]},{id:id+'-old-a',role:'assistant',name:'Agent',time:2,status:'completed',blocks:[{id:'old-reply',type:'text',text:'之前的回答会保留。'}]}]};state().update({sessions:[...state().sessions,session],activeSession:id});};
(async()=>{try{
localStorage.setItem('lumo.telemetry','false');initializeTheme();
if(localStorage.getItem('seeded-root')!==${JSON.stringify(project)}){
 const tool=JSON.stringify({type:'commandExecution',status:'completed',command:'verify synthetic transcript',aggregatedOutput:'日志甲乙丙丁0123456789'.repeat(110000)});
 const history=Array.from({length:60},(_,i)=>({id:'old-'+i,role:'assistant',name:'Agent',time:i+1,status:'completed',blocks:[{id:'log-'+i,type:'tool',text:tool,title:'synthetic record'},{id:'text-'+i,type:'text',text:'真实公开回答 '+i}]}));
 const snapshot={...initial,agents:[${JSON.stringify(agent)}],roles:[['产品负责人','统筹分工'],['实现工程师','实际实现'],['验证工程师','运行测试'],['独立复核员','独立验收']].map(([name,identity],i)=>({id:'role'+i,name,identity,agentId:'codex',profileId:'',color:'#777'})),workspaces:[{id:'project',name:'隔离项目',path:${JSON.stringify(project)}}],sessions:[{id:'large',name:'大型历史',mode:'single',agentId:'codex',profileId:'',workspaceId:'project',roleIds:[],nativeIds:{},status:'completed',created:1,messages:history}],activeSession:'large',activeWorkspace:'project',petEnabled:false,hostEventCursor:0};
 await call('save_state',{snapshot});localStorage.setItem('seeded-root',${JSON.stringify(project)});localStorage.setItem('boot-count','0');location.reload();return;
}
const boots=Number(localStorage.getItem('boot-count')||0)+1;localStorage.setItem('boot-count',String(boots));check(boots===1,'native frontend unexpectedly reloaded');
useHub.setState({detect:async()=>useHub.setState({detections:[{id:'codex',installed:true}],detecting:false}),scan:async()=>{}});
createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);await until(()=>state().ready,'native init');
const compactChars=chat('large').messages.reduce((n,m)=>n+m.blocks.reduce((v,b)=>v+b.text.length,0),0);check(compactChars<200000,'large tool bodies were sent into renderer');
const block=chat('large').messages[0].blocks[0];check(block.textSource,'missing immutable log source');const full=await call('read_transcript_text',{hash:block.textSource});check(JSON.parse(full).aggregatedOutput.length>1000000,'full process log lost');
await post('/progress',{largeHistory:true,compactChars,sourceChars:full.length*60,losslessRecall:true});
for(const variant of ['formatplan','formatxml','formatjson']){
 create(variant);await state().send('@team CASE:'+variant+' 请实际执行并验证');
 await until(()=>chat(variant)?.teamRun?.status==='complete',variant+' complete');
 const s=chat(variant);check(s.mode==='team'&&s.messages[0].id===variant+'-old-u','existing conversation not promoted or history lost');
 check(new Set(s.teamRun.tasks.filter(t=>t.phase==='work').map(t=>t.roleId)).size===3,'only manager planned instead of dispatching workers');
 check(s.teamRun.tasks.some(t=>t.phase==='deliver')&&s.teamRun.review?.verdict==='pass','missing independent review and final delivery');
 const rendered=document.querySelector('.messages')?.textContent||'';check(!/<lumo-|<workflow>|"workflow"\\s*:/.test(rendered),'control text leaked to chat');
 await post('/progress',{variant,completed:true,tasks:s.teamRun.tasks.length,participants:s.teamRun.memberIds.length});
}
// During an actual long model turn, a new message must appear before native
// context preparation/persistence and then receive its authoritative queue ack.
create('queued');const startJob=state().send('CASE:guide TEAM_TASK_HOLD');await until(()=>chat('queued').messages.some(m=>m.role==='assistant'&&m.status==='thinking'),'active ordinary turn');
const enqueueStart=performance.now();const enqueue=state().send('CASE:guide TEAM_TASK_DIRECT 补充消息');
check(chat('queued').queuedMessages?.[0]?.queuePending,'message acceptance waited for preparation');const queueVisibleMs=performance.now()-enqueueStart;
await enqueue;await until(()=>!chat('queued').queuedMessages?.length&&chat('queued').status==='completed','queue executed');
check(chat('queued').messages.some(m=>m.role==='assistant'&&m.blocks.some(b=>b.type==='text'&&b.text.includes('TEAM_RESULT'))),'ordinary Agent never replied');
const sampleStart=performance.now();let saves=0,maxFrameGapMs=0,last=performance.now(),watch=true;const frame=()=>{const at=performance.now();maxFrameGapMs=Math.max(maxFrameGapMs,at-last);last=at;if(watch)requestAnimationFrame(frame)};requestAnimationFrame(frame);
while(performance.now()-sampleStart<125000){state().update({sessions:state().sessions.map(s=>s.id==='queued'?{...s,name:'运行记录 '+saves}:s)});await state().save();saves++;await wait(1000);}
watch=false;check(Number(localStorage.getItem('boot-count'))===1,'frontend reloaded during sustained saves');
await state().save();const reloaded=await call('load_state');const persisted=reloaded.sessions.find(s=>s.id==='large');check(persisted.messages[0].blocks[0].textSource,'reload inflated tool logs again');check(await call('read_transcript_text',{hash:persisted.messages[0].blocks[0].textSource})===full,'save/reload changed original transcript');
await post('/done',{passed:true,engine:'actual macOS WebKit + production App/store/native scheduler and deterministic stdio agents',variants:['lumo-plan','sibling XML','fenced JSON'],existingSingleConversationPromoted:true,priorHistoryPreserved:true,actualWorkers:3,independentReviewAndDelivery:true,largeHistorySourceChars:full.length*60,compactChars,losslessRecall:true,queueVisibleMs,queueExecuted:true,sustainedSaveMs:performance.now()-sampleStart,saves,maxFrameGapMs,unexpectedReloads:boots-1});
}catch(error){await post('/done',{passed:false,error:String(error),stack:String(error.stack),notice:state().notice,sessions:state().sessions.map(s=>({id:s.id,status:s.status,team:s.teamRun&&{status:s.teamRun.status,detail:s.teamRun.detail,tasks:s.teamRun.tasks.map(t=>({title:t.title,status:t.status,phase:t.phase}))}}))});}})();`;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: false },
    plugins: [
      {
        name: "team-regression-entry",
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
      app: { windows: [{ label: "main", title: "Lumo 协作回归验证", width: 1280, height: 900 }] },
    }),
  );
  await new Promise((done, reject) => {
    const p = spawn(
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
    p.on("error", reject);
    p.on("exit", (c) => (c === 0 ? done() : reject(Error("build " + c))));
  });
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), join(output, "native-lumo"));
  native = spawn(join(output, "native-lumo"), [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "localhost,127.0.0.1,::1" },
  });
  let timer;
  const report = await Promise.race([
    done,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(() => reject(Error("native regressions timeout")), 600000)),
    ),
  ]).finally(() => clearTimeout(timer));
  const turns = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const { prompt, ...row } = JSON.parse(l);
      return row;
    });
  await writeFile(
    join(output, "result.json"),
    JSON.stringify({ ...report, turns, progress, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS NATIVE_TEAM_REGRESSIONS", JSON.stringify(report));
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
}
