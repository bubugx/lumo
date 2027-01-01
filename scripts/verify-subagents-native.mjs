import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";

// Real App, store, durable event stream, native providers and separate CLI pipes.
// The four deterministic peers supply model output; no model account is used.
const output = resolve(process.env.LUMO_QA_SUBAGENTS_OUTPUT || "work/deploy/subagents-native");
const project = await mkdtemp(join(tmpdir(), "lumo-subagents-"));
let finish;
const result = new Promise((done) => {
  finish = done;
});
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/running") {
    const protocol = JSON.parse(body);
    if (agents.some((agent) => agent.id === protocol)) await writeFile(runningMarker(protocol), "");
  }
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(body));
  else if (req.url === "/progress") console.log(body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const protocols = ["codex", "claude", "acp", "zcode"];
const runningMarker = (protocol) => join(project, protocol + ".running");
const agents = protocols.map((protocol) => ({
  id: protocol,
  name: protocol + " 验收",
  protocol,
  command: "python3",
  args: [resolve("apps/desktop/tests/fixtures/subagents-peer.py"), protocol],
  env: { LUMO_QA_RUNNING_MARKER: runningMarker(protocol) },
  color: "#777",
  description: "Isolated protocol peer",
}));
agents.push({
  ...agents[0],
  id: "codex-index",
  name: "Codex 原生索引验收",
  env: { LUMO_QA_RUNNING_MARKER: runningMarker("codex-index") },
  args: [...agents[0].args, "index-only"],
});
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';
import{useHub,handleEvent}from'./lib/store';import{createHostStream}from'./lib/host-stream';
import{call}from'./lib/bridge';import{sessionSubagents}from'./lib/subagents';import{useToolDock}from'./lib/tool-dock';
import{setLanguagePreference}from'./lib/i18n';
import{listen}from'@tauri-apps/api/event';import{getCurrentWindow}from'@tauri-apps/api/window';import{LogicalSize}from'@tauri-apps/api/dpi';
import'./styles.less';import'./theme.less';import'./onboarding.less';import'./quick-starts.less';import'@lumo/ui/style.less';
const state=()=>useHub.getState(),checks=[];
const wait=ms=>new Promise(r=>setTimeout(r,ms));const check=(v,m)=>{if(!v)throw Error(m)};
const until=async(fn,label)=>{for(let i=0;i<300;i++){if(await fn())return;await wait(40)}throw Error('等待超时：'+label)};
const shown=e=>!!e&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=='none';
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const trigger=()=>document.querySelector('.subagents-trigger');
const entry=()=>document.querySelector('.header-tools [aria-label^="查看子智能体（"]');
const viewer=()=>document.querySelector('#workbench-tools .tool-pane:not([hidden]) .subagents-viewer');
const panel=()=>document.querySelector('#workbench-tools .tool-pane:not([hidden]) .subagents-panel');
const detail=()=>viewer()?.querySelector('.subagent-execution');
const hasTaskCard=()=>[...detail().querySelectorAll('h3')].some(h=>h.textContent==='任务');
const chat=()=>document.querySelector('.workbench > .conversation');
const rows=()=>[...panel()?.querySelectorAll('.subagent-row')||[]];
const tab=()=>useToolDock.getState().tabs.find(t=>t.id===useToolDock.getState().activeId);
const click=async(label)=>{const button=document.querySelector('[aria-label="'+label+'"]');check(button,'找不到按钮 '+label);button.click();await wait(100)};
const collapse=async()=>{await click('收起工具面板');await until(()=>!panel()&&!detail(),'工具面板收起');await until(()=>shown(trigger()),'浮窗入口恢复')};
localStorage.setItem('lumo.telemetry','false');
(async()=>{let stream;try{
 await setLanguagePreference('zh-CN');
 stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:e=>console.error(e)});
 await listen('host-event',e=>stream.receive(e.payload));stream.startPolling(300);
 const agents=${JSON.stringify(agents)};
 const sessions=agents.map(a=>({id:'qa-'+a.id,name:a.name,workspaceId:'project',agentId:a.id,mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}));
 useHub.setState({ready:true,init:async()=>{},agents,detections:agents.map(a=>({id:a.id,installed:true})),resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'隔离验收项目',path:${JSON.stringify(project)}}],sessions,activeSession:sessions[0].id,activeWorkspace:'project',petEnabled:false,activityFloatEnabled:true,sidebarCollapsed:true,toolWidth:760,tool:null,page:'workbench'});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>shown(document.querySelector('.conversation')),'会话');await wait(200);
 check(!trigger(),'无派工时出现入口');
 for(const protocol of ${JSON.stringify(protocols)}){
  const id='qa-'+protocol;state().update({activeSession:id});await wait(100);
  const task=state().send('运行三个独立子任务，其中两个成功、一个失败。');
  await until(()=>shown(trigger()),protocol+' 实时入口');
  check(trigger().textContent.includes('执行中'),protocol+' 运行中摘要没有更新');
  await post('/running',protocol);
  const parentChat=chat();
  trigger().click();await until(()=>shown(panel()),protocol+' 右侧工具标签页');
  check(tab()?.kind==='subagents'&&tab()?.sessionId===id,protocol+' 没有打开当前会话的子智能体标签');
  await until(()=>shown(detail())&&rows().some(row=>row.getAttribute('aria-pressed')==='true'),protocol+' 默认选中子智能体');
  check(viewer().contains(detail())&&viewer().contains(panel())&&shown(chat())&&!chat().inert,protocol+' 列表与详情应在查看器中，主会话应保持可用');
  await task;
  const session=state().sessions.find(s=>s.id===id),agents=sessionSubagents(session);
  check(agents.length===3,protocol+' 子智能体数量不正确');
  check(agents.filter(a=>a.state==='completed').length===2&&agents.filter(a=>a.state==='error').length===1,protocol+' 完成/失败状态不正确');
  check(session.messages.filter(m=>m.role==='assistant').flatMap(m=>m.blocks).some(b=>b.type==='text'&&b.text.includes('PARENT_OK')),protocol+' 主回复丢失');
  if(protocol==='claude'){
    check(!session.messages.flatMap(m=>m.blocks).some(b=>b.type==='text'&&b.text.includes('CLAUDE_CHILD_STEP')),'Claude 子回复混入主回复');
    check(agents[0].activity?.some(b=>b.text==='CLAUDE_CHILD_STEP'),'Claude 子回复缺失');
  }
  await until(()=>rows().length===3&&panel().textContent.includes('执行失败'),protocol+' 实时状态');
  check(rows().map(row=>row.querySelector('.subagent-avatar')?.dataset.role).join(',')==='explore,review,test',protocol+' 列表子智能体类型图标不正确');
  const currentTab=tab().id,tabs=useToolDock.getState().tabs.map(tab=>tab.id).join(',');
  rows()[0].focus();rows()[0].click();await until(()=>detail()?.textContent.includes('CLI_CHILD_OK_0'),protocol+' 左侧返回结果');
  const frame=viewer().getBoundingClientRect(),chatWidth=chat().getBoundingClientRect().width;
  check(chat().getBoundingClientRect().right<=frame.left+1&&detail().getBoundingClientRect().left>=frame.left-1&&detail().getBoundingClientRect().right<=panel().getBoundingClientRect().left+1&&panel().getBoundingClientRect().right<=frame.right+1,protocol+' 两列越出查看器或覆盖会话');
  check(rows().length===3&&rows()[0].getAttribute('aria-pressed')==='true'&&document.activeElement===rows()[0],protocol+' 右侧选中态或键盘焦点错误');
  check(!hasTaskCard(),protocol+' 执行详情仍显示任务卡片');
  check(rows()[0].textContent.includes('验证恢复状态 1'),protocol+' 列表任务摘要丢失');
  window.dispatchEvent(new CustomEvent('lumo:compose',{detail:'主会话未发送草稿'}));
  await until(()=>chat()?.querySelector('[contenteditable="true"]')?.textContent.includes('主会话未发送草稿'),protocol+' 查看器打开时可以编辑主会话草稿');
  rows()[2].click();await until(()=>detail()?.textContent.includes('CLI_CHILD_ERROR'),protocol+' 不退出详情直接切换');
  check(chat()===parentChat&&shown(chat())&&Math.abs(chat().getBoundingClientRect().width-chatWidth)<2,protocol+' 切换子智能体改变了主会话布局');
  rows()[0].click();await until(()=>detail()?.textContent.includes('CLI_CHILD_OK_0'),protocol+' 重新查看子智能体');
  check(useToolDock.getState().tabs.map(tab=>tab.id).join(',')===tabs,protocol+' 详情导航重复创建标签');
  await collapse();trigger().click();await until(()=>shown(panel()),protocol+' 重开工具面板');
  check(tab().id===currentTab&&useToolDock.getState().tabs.filter(t=>t.kind==='subagents'&&t.sessionId===id).length===1,protocol+' 重复打开未复用标签');
  await until(()=>detail()?.textContent.includes('CLI_CHILD_OK_0'),protocol+' 重开保留已选子智能体');
  document.getElementById('tab-'+currentTab).closest('.dock-tab').querySelector('.dock-tab-close').click();await until(()=>!panel()&&!detail()&&shown(chat()),protocol+' 关闭工具标签');
  check(chat().querySelector('[contenteditable="true"]')?.textContent.includes('主会话未发送草稿'),protocol+' 返回时草稿丢失');
  if(state().tool)await click('收起工具面板');await until(()=>shown(trigger()),protocol+' 关闭后恢复浮窗');
  check([...trigger().querySelectorAll('.subagent-avatars [data-role]')].map(item=>item.dataset.role).join(',')==='explore,review,test',protocol+' 概览未堆叠三种类型图标');
  checks.push(protocol+' 查看器内双栏、实时状态、直接切换、主会话编辑和标签复用通过');await post('/progress',{passed:checks.at(-1)});
 }
 state().update({activeSession:'qa-codex-index',activityFloatEnabled:false});await wait(100);
 const indexTask=state().send('通过子线程索引恢复任务。');
 const indexEntry=()=>document.querySelector('[aria-label="查看子智能体（1）"]');
 await until(()=>shown(indexEntry()),'隐藏概览时聊天栏可打开子智能体');
 indexEntry().click();await until(()=>rows().length===1,'原生索引恢复一个子线程');
 check(rows()[0].textContent.includes('执行中'),'原生子线程运行状态');
 await until(()=>detail()?.textContent.includes('read_session_index'),'打开原生子线程活动');
 await post('/running','codex-index');
 check(!hasTaskCard()&&!detail().textContent.includes('Message Type: NEW_TASK'),'原生子线程详情显示了内部派工消息');
 await indexTask;
 await until(()=>detail()?.textContent.includes('任务与执行结果均可从原生记录恢复')&&detail().textContent.includes('已完成'),'读取原生子线程结果和结束状态');
 check(detail().querySelector('.subagent-profile [data-role]')?.dataset.role==='review','原生索引角色图标');
 const activity=detail().querySelector('.subagent-activity');
 check(activity?.textContent.includes('read_session_index'),'读取子线程活动');
 if(activity.open)activity.querySelector('summary').click();
 activity.querySelector('summary').click();check(activity.open,'近期执行记录不能展开');
 activity.querySelector('summary').click();check(!activity.open,'近期执行记录不能收起');
 check(!detail().textContent.includes('INHERITED_PARENT')&&!detail().textContent.includes('INDEX_PARENT_OK'),'父会话内容混入详情');
 const unrelated=await call('read_codex_subagents',{sessionId:'qa-codex',childId:rows()[0]?.dataset.subagentId || '00000000-0000-4000-8000-000000000002'});
 check(unrelated.length===0,'其他会话能够读取索引中的子线程');
 state().update({activityFloatEnabled:true});
 if(state().tool) await click('收起工具面板');
 checks.push('Codex 索引补读、隐藏内部派工卡片、子线程结果与活动和父会话隔离、隐藏概览时入口通过');await post('/progress',{passed:checks.at(-1)});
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
 await until(()=>trigger()?.textContent.includes('45 已完成'),'归档后保留全部数量');
 check(trigger().querySelector('.subagent-avatars-more')?.textContent==='+42','大量子智能体堆叠超量提示');
 trigger().click();await until(()=>rows().length===45,'45 个子任务列表');
 await until(()=>detail()?.textContent.includes('FULL_RESULT_END'),'原生按需读取完整结果');
 check(!hasTaskCard()&&!detail().textContent.includes('FULL_TASK_END'),'归档子智能体详情显示了任务卡片');
 await state().save();const snapshot=await call('load_state');check(sessionSubagents(snapshot.sessions.find(s=>s.id===original.id)).length===45,'持久化丢失子智能体');
 checks.push('45 个子智能体归档后数量完整，左侧详情读取全文，原生持久化重载通过');
 state().update({activityFloatEnabled:false});await wait(100);check(shown(panel()),'隐藏摘要错误关闭工具详情');state().update({activityFloatEnabled:true});
 state().update({activeSession:'qa-claude'});await until(()=>!panel(),'切换会话隔离内容');await until(()=>shown(entry()),'新会话入口');entry().click();await until(()=>rows().length===3,'当前会话三个子智能体');
 check(!detail()?.textContent.includes('FULL_RESULT_END'),'会话间内容泄漏');
 await setLanguagePreference('en');
 await until(()=>rows().some(row=>row.querySelector('.subagent-state')?.textContent==='Failed'),'English child state after live language change');
 await setLanguagePreference('zh-CN');
 await until(()=>rows().some(row=>row.querySelector('.subagent-state')?.textContent==='执行失败'),'子智能体状态切回中文');
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await wait(100);check(shown(panel()),'Escape 意外关闭持久工具面板');
 state().update({page:'settings'});await until(()=>!panel(),'工具内容随页面隐藏');state().update({page:'workbench'});await until(()=>shown(panel()),'返回会话恢复工具标签');
 checks.push('工具内容按会话隔离、跨页恢复，打开的工具标签响应中英文切换');
 document.documentElement.dataset.theme='dark';await wait(100);check(getComputedStyle(panel()).backgroundColor!=='rgb(255, 255, 255)','深色主题未适配');
 const selected=tab().subagentId;
 state().update({toolWidth:420});
 await until(()=>shown(detail())&&shown(detail().querySelector('.subagent-back'))&&!shown(panel()),'大窗口内缩窄查看器也切为单列');
 detail().querySelector('.subagent-back').click();await until(()=>shown(panel())&&!shown(detail()),'窄查看器返回列表');
 check(tab().subagentId===selected&&rows().some(row=>row.dataset.subagentId===selected&&row.getAttribute('aria-pressed')==='true'),'返回列表丢失已选项');
 rows()[2].click();await until(()=>shown(detail())&&detail().textContent.includes('CLI_CHILD_ERROR'),'窄查看器选择详情');
 state().update({sidebarCollapsed:false,toolWidth:1200});
 await getCurrentWindow().setSize(new LogicalSize(800,650));
 await until(()=>shown(detail())&&!shown(panel())&&shown(chat())&&viewer().getBoundingClientRect().width<300,'窄窗口单列详情和聊天共存');
 const box=detail().getBoundingClientRect();
 check(box.left>=0&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,'窄窗口详情越界');
 check(detail().scrollWidth<=detail().clientWidth+1&&shown(chat().querySelector('[contenteditable="true"]'))&&chat().getBoundingClientRect().right<=viewer().getBoundingClientRect().left+1,'窄窗口详情溢出或覆盖聊天输入');
 document.documentElement.dataset.theme='light';
 state().update({toolWidth:760});
 await getCurrentWindow().setSize(new LogicalSize(1600,940));
 await until(()=>shown(panel())&&shown(detail())&&detail().textContent.includes('CLI_CHILD_ERROR')&&shown(chat()),'恢复查看器双栏并保留选中');
 checks.push('按查看器宽度切换、800×650 单列、聊天不被覆盖、恢复双栏保留选中通过');
 stream.stop();await post('/result',{passed:true,engine:'actual macOS Tauri WebKit',viewer:'detail and roster contained in the tool viewer',model:'deterministic CLI peers; no model API',protocols:${JSON.stringify(protocols)},checks});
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
      LUMO_HOST_DATA_ROOT: join(project, "host"),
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
