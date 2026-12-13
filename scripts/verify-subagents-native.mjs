import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";

// Real App, store, durable event stream, native providers and separate CLI pipes.
// The four deterministic peers supply model output; no model account is used.
const output = resolve("work/deploy/subagents-native");
const project = await mkdtemp(join(tmpdir(), "lumo-subagents-"));
let finish;
const result = new Promise((done) => {
  finish = done;
});
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(body));
  else if (req.url === "/progress") console.log(body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const protocols = ["codex", "claude", "acp", "zcode"];
const agents = protocols.map((protocol) => ({
  id: protocol,
  name: protocol + " 验收",
  protocol,
  command: "python3",
  args: [resolve("apps/desktop/tests/fixtures/subagents-peer.py"), protocol],
  env: {},
  color: "#777",
  description: "Isolated protocol peer",
}));
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';
import{useHub,handleEvent}from'./lib/store';import{createHostStream}from'./lib/host-stream';
import{call}from'./lib/bridge';import{sessionSubagents}from'./lib/subagents';import{useToolDock}from'./lib/tool-dock';
import{listen}from'@tauri-apps/api/event';import{getCurrentWindow}from'@tauri-apps/api/window';import{LogicalSize}from'@tauri-apps/api/dpi';
import'./styles.less';import'./theme.less';import'./onboarding.less';import'./quick-starts.less';import'@lumo/ui/style.less';
const state=()=>useHub.getState(),checks=[];
const wait=ms=>new Promise(r=>setTimeout(r,ms));const check=(v,m)=>{if(!v)throw Error(m)};
const until=async(fn,label)=>{for(let i=0;i<300;i++){if(await fn())return;await wait(40)}throw Error('等待超时：'+label)};
const shown=e=>!!e&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=='none';
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const trigger=()=>document.querySelector('.subagents-trigger');
const panel=()=>document.querySelector('#workbench-tools .tool-pane:not([hidden]) .subagents-panel');
const rows=()=>[...panel()?.querySelectorAll('.subagent-row')||[]];
const tab=()=>useToolDock.getState().tabs.find(t=>t.id===useToolDock.getState().activeId);
const click=async(label)=>{const button=document.querySelector('[aria-label="'+label+'"]');check(button,'找不到按钮 '+label);button.click();await wait(100)};
const collapse=async()=>{await click('收起工具面板');await until(()=>!panel(),'工具面板收起');await until(()=>shown(trigger()),'浮窗入口恢复')};
localStorage.setItem('lumo.telemetry','false');
(async()=>{let stream;try{
 stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:e=>console.error(e)});
 await listen('host-event',e=>stream.receive(e.payload));stream.startPolling(300);
 const agents=${JSON.stringify(agents)};
 const sessions=agents.map(a=>({id:'qa-'+a.id,name:a.name,workspaceId:'project',agentId:a.id,mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}));
 useHub.setState({ready:true,init:async()=>{},agents,detections:agents.map(a=>({id:a.id,installed:true})),resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'隔离验收项目',path:${JSON.stringify(project)}}],sessions,activeSession:sessions[0].id,activeWorkspace:'project',petEnabled:false,activityFloatEnabled:true,sidebarCollapsed:true,tool:null,page:'workbench'});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>shown(document.querySelector('.conversation')),'会话');await wait(200);
 check(!trigger(),'无派工时出现入口');
 for(const protocol of ${JSON.stringify(protocols)}){
  const id='qa-'+protocol;state().update({activeSession:id});await wait(100);
  const task=state().send('运行三个独立子任务，其中两个成功、一个失败。');
  await until(()=>shown(trigger()),protocol+' 实时入口');
  check(trigger().textContent.includes('执行中'),protocol+' 运行中摘要没有更新');
  trigger().click();await until(()=>shown(panel()),protocol+' 右侧工具标签页');
  check(tab()?.kind==='subagents'&&tab()?.sessionId===id,protocol+' 没有打开当前会话的子智能体标签');
  check(!document.querySelector('.subagents-popover'),protocol+' 仍然使用弹层');
  await task;
  const session=state().sessions.find(s=>s.id===id),agents=sessionSubagents(session);
  check(agents.length===3,protocol+' 子智能体数量不正确');
  check(agents.filter(a=>a.state==='completed').length===2&&agents.filter(a=>a.state==='error').length===1,protocol+' 完成/失败状态不正确');
  check(session.messages.filter(m=>m.role==='assistant').flatMap(m=>m.blocks).some(b=>b.type==='text'&&b.text.includes('PARENT_OK')),protocol+' 主回复丢失');
  await until(()=>rows().length===3&&panel().textContent.includes('执行失败'),protocol+' 实时状态');
  const currentTab=tab().id,tabs=JSON.stringify(useToolDock.getState().tabs);
  rows()[0].click();await until(()=>panel()?.textContent.includes('CLI_CHILD_OK_0'),protocol+' 返回结果');
  check(document.activeElement?.getAttribute('aria-label')==='返回子智能体列表',protocol+' 详情焦点');
  check(panel().querySelector('.subagent-task').textContent.includes('验证恢复状态 1'),protocol+' 任务内容丢失');
  await click('返回子智能体列表');check(document.activeElement===rows()[0],protocol+' 返回列表焦点');
  rows()[2].click();await until(()=>panel()?.textContent.includes('CLI_CHILD_ERROR'),protocol+' 失败结果');
  check(JSON.stringify(useToolDock.getState().tabs)===tabs,protocol+' 详情导航重复创建标签');
  await collapse();trigger().click();await until(()=>shown(panel()),protocol+' 重开工具面板');
  check(tab().id===currentTab&&useToolDock.getState().tabs.filter(t=>t.kind==='subagents'&&t.sessionId===id).length===1,protocol+' 重复打开未复用标签');
  check(panel().textContent.includes('CLI_CHILD_ERROR'),protocol+' 重开丢失详情位置');
  document.getElementById('tab-'+currentTab).closest('.dock-tab').querySelector('.dock-tab-close').click();await until(()=>!panel(),protocol+' 关闭工具标签');
  if(state().tool)await click('收起工具面板');await until(()=>shown(trigger()),protocol+' 关闭后恢复浮窗');
  checks.push(protocol+' 原生 CLI → 宿主事件 → 右侧工具标签：运行/完成/失败、任务结果、焦点与标签复用通过');await post('/progress',{passed:checks.at(-1)});
 }
 const original=state().sessions.find(s=>s.id==='qa-codex');
 const plain={...original,id:'qa-plain',name:'没有子智能体',messages:[{id:'plain-reply',role:'assistant',name:'Codex',status:'completed',time:1,blocks:[{id:'ordinary',type:'tool',status:'completed',text:JSON.stringify({name:'Task',input:{prompt:'普通任务管理'}})}]}]};
 state().update({activeSession:plain.id,sessions:[...state().sessions,plain]});await until(()=>shown(document.querySelector('.execution-float')),'普通会话概览');await wait(150);
 check(!trigger()&&!panel(),'普通会话出现子智能体入口');
 check(![...document.querySelectorAll('.browser-tool-grid button')].some(b=>b.textContent.includes('子智能体')),'工具栏新增了常驻入口');
 checks.push('普通会话隐藏入口，工具启动器没有子智能体常驻按钮');
 state().update({activeSession:original.id});await until(()=>shown(trigger()),'原会话浮窗');
 const ids=Array.from({length:45},(_,i)=>'archived-'+i),states=Object.fromEntries(ids.map(id=>[id,{status:'completed',message:'完整结果 '.repeat(1000)+'FULL_RESULT_END'}]));
 const archived=await call('archive_transcript_message',{message:{id:'archived',role:'assistant',name:'Codex',status:'completed',time:1,blocks:[{id:'many',type:'tool',status:'completed',text:JSON.stringify({type:'collabAgentToolCall',tool:'spawnAgent',prompt:'完整任务 '.repeat(1000)+'FULL_TASK_END',receiverThreadIds:ids,agentsStates:states})}]}});
 check(!!archived.blocks[0].textSource,'记录未进行真实归档');
 state().update({sessions:state().sessions.map(s=>s.id===original.id?{...s,messages:[archived]}:s)});
 await until(()=>trigger()?.textContent.includes('45 已完成'),'归档后保留全部数量');trigger().click();await until(()=>rows().length===45,'45 个子任务列表');
 rows()[0].click();await until(()=>panel()?.textContent.includes('FULL_TASK_END')&&panel()?.textContent.includes('FULL_RESULT_END'),'原生按需读取全文');
 await state().save();const snapshot=await call('load_state');check(sessionSubagents(snapshot.sessions.find(s=>s.id===original.id)).length===45,'持久化丢失子智能体');
 checks.push('45 个子智能体归档后数量完整，右侧详情读取全文，原生持久化重载通过');
 state().update({activityFloatEnabled:false});await wait(100);check(shown(panel()),'隐藏摘要错误关闭工具详情');state().update({activityFloatEnabled:true});
 state().update({activeSession:'qa-claude'});await until(()=>!panel(),'切换会话隔离内容');await until(()=>shown(trigger()),'新会话入口');trigger().click();await until(()=>rows().length===3,'当前会话三个子智能体');
 check(!panel().textContent.includes('FULL_TASK_END'),'会话间内容泄漏');
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await wait(100);check(shown(panel()),'Escape 意外关闭持久工具面板');
 state().update({page:'settings'});await until(()=>!panel(),'工具内容随页面隐藏');state().update({page:'workbench'});await until(()=>shown(panel()),'返回会话恢复工具标签');
 checks.push('工具内容按会话隔离、跨页恢复，隐藏浮窗不影响已打开的工具标签');
 document.documentElement.dataset.theme='dark';await wait(100);check(getComputedStyle(panel()).backgroundColor!=='rgb(255, 255, 255)','深色主题未适配');
 await getCurrentWindow().setSize(new LogicalSize(800,650));await wait(250);await until(()=>shown(panel()),'窄窗口右侧工具');const box=panel().getBoundingClientRect();
 check(box.left>=0&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,'右侧详情越过窗口边界');
 checks.push('深色主题和 800×650 窄窗口右侧工具布局通过');
 document.documentElement.dataset.theme='light';await getCurrentWindow().setSize(new LogicalSize(1600,940));state().update({activeSession:original.id,sessions:state().sessions.map(s=>s.id===original.id?original:s)});await until(()=>shown(panel()),'最终右侧面板');
 stream.stop();await post('/result',{passed:true,engine:'actual macOS Tauri WebKit',viewer:'existing right tool panel',model:'deterministic CLI peers; no model API',protocols:${JSON.stringify(protocols)},checks});
}catch(error){stream?.stop();await post('/result',{passed:false,error:[String(error),String(error.stack||'')].join(String.fromCharCode(10)),body:document.body.innerText.slice(-6000),checks})}})();
`;
let native;
try {
  await mkdir(output, { recursive: true });
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    logLevel: "warn",
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "subagents-acceptance",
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
      productName: "Lumo Subagents QA",
      identifier: "studio.lumo.qa.subagents",
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 子智能体验收", width: 1600, height: 940 }] },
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
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let timer;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("subagents acceptance timeout")), 120000);
    }),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    join(output, "result.json"),
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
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
