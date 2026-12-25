import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join } from "node:path";

const output = resolve(process.env.LUMO_CONCIERGE_QA_OUTPUT || "work/qa/lumo");
await mkdir(output, { recursive: true });
const temp = await mkdtemp(
  join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "lumo-concierge-native-"),
);
const project = join(temp, "project");
await mkdir(project);
const organizeAmbiguous = join(project, "ambiguous");
await mkdir(organizeAmbiguous);
const continuationOnly = process.argv.includes("--continuation-only");
const organizeOnly = process.argv.includes("--organize-only");
const personalOnly = process.argv.includes("--personal-only");
const pluginPushOnly = process.argv.includes("--plugin-push-only");
const pluginDirs = ["1.0.0", "2.0.0"].map((version) => join(temp, "plugin-" + version));
if (personalOnly) {
  for (const [index, directory] of pluginDirs.entries()) {
    await mkdir(directory);
    await writeFile(join(directory, "index.js"), "console.log('qa fixture');");
    await writeFile(
      join(directory, "lumo.plugin.json"),
      JSON.stringify({
        id: "qa.personal",
        apiVersion: 1,
        name: "QA personal",
        version: index === 0 ? "1.0.0" : "2.0.0",
        entry: "index.js",
        permissions: [],
      }),
    );
  }
}
const continuationDirs = [join(temp, "created-project"), join(temp, "existing-project")];
const taskBoardInput = resolve("scripts/fixtures/task-board-input.swift");
const captures = [];
const captureErrors = {};
if (continuationOnly) {
  await Promise.all(continuationDirs.map((directory) => mkdir(directory)));
}
const identifier = "studio.lumo.qa.concierge." + Date.now();
const stateRoot = join(homedir(), ".lumo/instances", identifier);
let finish;
const largeCatalog = !pluginPushOnly && process.env.LUMO_CONCIERGE_LARGE_CATALOG_QA === "1";
const closureOnly = process.argv.includes("--closure-only");
const a2aRequests = [];
const personalNotices = [];
const result = new Promise((done) => {
  finish = done;
});
const server = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/result") {
    finish(JSON.parse(body));
    res.end("{}");
  } else if (req.url === "/broken-goal" && req.method === "POST") {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"));
    try {
      db.exec(`
        PRAGMA busy_timeout=3000;
        BEGIN IMMEDIATE;
        INSERT INTO lumo_goals VALUES('qa-broken-goal','qa-old-manager','active',1,'{"sessionId":"qa-old-manager"}',0);
        INSERT INTO lumo_steps VALUES('qa-broken-goal','missing','qa-missing-task','qa','[]');
        COMMIT;
      `);
      res.end("{}");
    } catch (error) {
      res.statusCode = 500;
      res.end(String(error));
    } finally {
      db.close();
    }
  } else if (personalOnly && req.url === "/qa-webhook") {
    personalNotices.push(JSON.parse(body));
    res.end("{}");
  } else if (continuationOnly && req.url === "/input") {
    const { key } = JSON.parse(body);
    if (!["activate", "key-enter"].includes(key) || !native?.pid) {
      res.statusCode = 400;
    } else {
      try {
        execFileSync("swift", [taskBoardInput, String(native.pid), `--${key}`], { timeout: 20000 });
      } catch {
        res.statusCode = 500;
      }
    }
    res.end("{}");
  } else if (continuationOnly && req.url === "/capture") {
    const { name } = JSON.parse(body);
    assert(["project-setup", "team-plan", "deleted-task"].includes(name));
    try {
      const id = execFileSync("swift", [taskBoardInput, String(native.pid), "--window"], {
        encoding: "utf8",
        timeout: 20000,
      }).trim();
      assert.match(id, /^\d+$/);
      execFileSync("screencapture", ["-x", `-l${id}`, join(output, `${name}.png`)], {
        timeout: 10000,
      });
      captures.push(`${name}.png`);
    } catch (error) {
      captureErrors[name] = String(error);
    }
    res.end("{}");
  } else if (largeCatalog && req.url === "/a2a") {
    const { id, method, params } = JSON.parse(body);
    a2aRequests.push({ method, text: params?.message?.parts?.[0]?.text });
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: {
          kind: "message",
          role: "agent",
          messageId: "qa-a2a-reply",
          contextId: "qa-a2a-context",
          parts: [{ kind: "text", text: "QA_A2A_REPLY 已完成指定执行" }],
        },
      }),
    );
  } else {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}/result`;
const realModel = !pluginPushOnly && process.env.LUMO_CONCIERGE_REAL_MODEL === "1";
const reuseOnly = realModel && process.env.LUMO_CONCIERGE_REUSE_EVAL === "1";
const routingOnly = realModel && process.env.LUMO_CONCIERGE_ROUTING_EVAL === "1";
const implementationOnly = realModel && process.env.LUMO_CONCIERGE_IMPLEMENTATION_EVAL === "1";
const dependencyOnly = realModel && process.env.LUMO_CONCIERGE_DEPENDENCY_EVAL === "1";
const agent = {
  id: "codex",
  name: "Lumo 验收执行器",
  command: realModel ? "codex" : process.execPath,
  args: realModel ? [] : [resolve("apps/desktop/tests/fixtures/acp-lumo-peer.mjs")],
  protocol: realModel ? "codex" : "acp",
  env: {},
  description: "确定性协议夹具",
  color: "#777",
};
let source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent}from'./lib/store';import{call}from'./lib/bridge';import{listen}from'@tauri-apps/api/event';import{createHostStream}from'./lib/host-stream';import{initializeTheme}from'./lib/theme';import{openLumo}from'./lib/lumo';import{PluginDispatcher}from'./lib/plugins/dispatcher';import{refreshTaskInbox}from'./lib/task-inbox';import{projectQueue}from'./lib/host-queue';import{projectTeam}from'./lib/host-team';import{projectHostSessions}from'./lib/host-sessions';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';import'./motion.less';import'@lumo/ui/style.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const state=()=>useHub.getState(),wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(v,m)=>{if(!v)throw Error(m)};
const until=async(fn,label)=>{const started=Date.now();while(Date.now()-started<180000){if(await fn())return;const s=state().sessions.find(s=>s.id===state().activeSession);const last=s?.messages.filter(m=>m.role==='assistant').at(-1);if(last?.status==='error')throw Error(label+': '+JSON.stringify(last));await wait(80)}throw Error('等待超时：'+label)};
const report=data=>fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify(data)});
(async()=>{try{
 const stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind==='session.changed'){state().update(projectHostSessions(state(),event));return}if(event.kind.startsWith('queue.'))state().update({sessions:projectQueue(state().sessions,event)});else if(event.kind.startsWith('team.'))state().update({sessions:projectTeam(state().sessions,event)});else if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),at:event.at,data:event.data});state().update({hostEventCursor:event.sequence})},error:error=>console.error(error)});
 await listen('host-event', event => stream.receive(event.payload));
 await listen('host-record', event => stream.receiveRecord(event.payload));
 const workspace={version:1,agents:[${JSON.stringify(agent)},${JSON.stringify({ ...agent, id: "qa-worker", name: "专职项目分析" })}],profiles:[],roles:[{id:'qa-reviewer',name:'项目评审',identity:'擅长一次性项目检查与解释',agentId:'qa-worker',profileId:'',color:'#587963'}],resources:[],plugins:[],workspaces:[{id:'qa-project',name:'验收项目',path:${JSON.stringify(project)}}],sessions:[],activeSession:'',activeWorkspace:'',defaultPermissionMode:'full',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:false,page:'workbench',tool:null,hostEventCursor:0,hostSessionRevision:0};
 if (${continuationOnly}) workspace.roles.push({id:'qa-implementer',name:'项目实施',identity:'实现代码与验证交付',agentId:'codex',profileId:'',color:'#5278a0'});
 if (${personalOnly}) {
   const history={id:'personal-history',name:'项目公开历史',agentId:'codex',profileId:'',permissionMode:'ask', workspaceId:'qa-project',mode:'single',status:'idle',nativeIds:{},roleIds:[],created:Date.now(),messages:[
     {id:'personal-history-message',role:'user',name:'你',time:Date.now(),blocks:[{id:'history-body',type:'text',text:'验收来源正文，检查真实项目流水线。'},{id:'private-thought',type:'thought',text:'NEVER_RETURN_PRIVATE_BLOCK'}]}
   ]};
   workspace.sessions.push(history,{...history,id:'personal-topic',name:'验收项目的验收记录',workspaceId:'',messages:[]});
   workspace.plugins.push(
     {id:'lumo.workflow-studio',enabled:true,manifest:{id:'lumo.workflow-studio',apiVersion:1,version:'1.0.0',name:'工作流',permissions:['storage']}},
     {id:'qa.gateway-reader',enabled:true,manifest:{id:'qa.gateway-reader',apiVersion:1,version:'1.0.0',name:'网关验收',permissions:['tools.read']}},
     {id:'qa.session-reader',enabled:true,manifest:{id:'qa.session-reader',apiVersion:1,version:'1.0.0',name:'会话网关验收',permissions:['tools.read','session.read']}},
   );
 }
 if (${pluginPushOnly}) {
   workspace.defaultPermissionMode='ask';
   workspace.plugins.push({id:'qa.concierge-push',enabled:true,manifest:{id:'qa.concierge-push',name:'构建集成',version:'1.0.0',apiVersion:1,permissions:['concierge.push']}});
 }
 await call('save_state',{snapshot:workspace});useHub.setState({...workspace,ready:true,init:async()=>{},detections:[{id:'codex',installed:true}]});
 if (${pluginPushOnly}) {
   createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
   const dispatcher = new PluginDispatcher('qa.concierge-push',false,{
     call,getState:state,syncState:async()=>state().save(),activeJob:()=>null,
   });
   const push = (mode,key,text,extra={})=>dispatcher.invoke('concierge.push',{
     idempotencyKey:key,mode,text,desktopNotify:false,...extra,
   });
   const rejected = await push('wake','wake','PLUGIN_PUSH_NATIVE_QA').then(()=>'',String);
   check(rejected.includes('允许插件唤醒'),'插件唤醒默认应关闭：'+rejected);
   const first=await push('notify','build','**构建成功**',{
     title:'流水线状态',sourceRef:{label:'查看构建',url:'https://example.com/build/qa'},
   });
   check(first.status==='delivered' && !first.runId,'静默卡片触发了执行');
   await until(()=>state().sessions.some(s=>s.id===first.sessionId && s.messages.some(m=>m.id===first.messageId)),'宿主推送卡片');
   openLumo();
   const card=()=>document.querySelector('[data-message-id="'+first.messageId+'"]');
   await until(()=>card()?.textContent.includes('构建成功'),'渲染静默推送');
   check(card().textContent.includes('构建集成') && card().textContent.includes('流水线状态') && card().textContent.includes('插件推送'),'插件卡片缺少来源、标题或标签');
   check(card().querySelector('a.plugin-push-source')?.href==='https://example.com/build/qa','来源链接缺失');
   check(card().querySelector('strong') && state().sessions.find(s=>s.id===first.sessionId).permissionMode==='ask','默认权限未继承');
   const replay=await push('notify','build','**构建成功**',{
     title:'流水线状态',sourceRef:{label:'查看构建',url:'https://example.com/build/qa'},
   });
   check(replay.deduplicated && replay.messageId===first.messageId,'静默推送没有去重');
   document.querySelector('nav[aria-label="主导航"] button[aria-label="设置"]')?.click();
   const category=()=>Array.from(document.querySelectorAll('nav[aria-label="设置分类"] button')).find(button=>button.textContent.trim()==='Lumo 管家');
   await until(category,'管家设置入口');
   category().click();
   const toggle=()=>Array.from(document.querySelectorAll('.lumo-settings-panel label')).find(label=>label.textContent.includes('允许插件唤醒'))?.querySelector('input');
   await until(toggle,'插件唤醒开关');
   check(!toggle().checked,'设置开关默认应关闭');
   check(document.querySelector('.lumo-settings-panel').textContent.includes('已授权插件：构建集成'),'设置未显示获授权插件');
   toggle().click();
   document.querySelector('.lumo-settings-save button[type="submit"]').click();
   await until(async()=>(await call('load_state')).lumoSettings?.allowPluginWake===true,'保存唤醒授权');
   openLumo();
   const wake=await push('wake','wake','PLUGIN_PUSH_NATIVE_QA');
   check(wake.status==='queued' && wake.runId && wake.sessionId===first.sessionId,'插件唤醒未在同一管家会话排队');
   await until(()=>state().sessions.find(s=>s.id===wake.sessionId)?.messages.some(m=>m.runId===wake.runId && m.status==='completed' && m.blocks.some(b=>b.text?.includes('PLUGIN_PUSH_NATIVE_OK'))),'原生队列完成插件唤醒');
   await until(()=>document.querySelector('[data-message-id="'+wake.messageId+'"]')?.textContent.includes('事件唤醒'),'渲染唤醒卡片');
   check(document.querySelector('[data-message-id="'+wake.messageId+'"]').textContent.includes('PLUGIN_PUSH_NATIVE_QA'),'唤醒卡片缺少原始正文');
   const persisted=await call('load_state');
   check(persisted.sessions.find(s=>s.id===wake.sessionId).messages.filter(m=>m.id===first.messageId).length===1,'重载后出现重复推送');
   await call('host_queue_control',{commandId:'qa-pause-push',sessionId:wake.sessionId,action:'pause'});
   const revoked=await push('wake','revoked','PLUGIN_PUSH_MUST_NOT_RUN');
   const queued=(await call('host_queue_snapshot')).entries.find(entry=>entry.messageId===revoked.messageId && entry.status==='queued');
   check(queued,'暂停期间插件事件应保持排队');
   document.querySelector('nav[aria-label="主导航"] button[aria-label="设置"]').click();
   await until(category,'重新打开管家设置');
   category().click();
   await until(toggle,'读取已授权状态');
   check(toggle().checked,'唤醒开关没有保存');
   toggle().click();
   document.querySelector('.lumo-settings-save button[type="submit"]').click();
   await until(async()=>(await call('load_state')).lumoSettings?.allowPluginWake===false,'关闭插件唤醒');
   await call('host_queue_control',{commandId:'qa-resume-push',sessionId:wake.sessionId,action:'resume',messageId:queued.messageId,revision:queued.revision});
   await until(async()=>(await call('host_queue_snapshot')).entries.some(entry=>entry.messageId===revoked.messageId && entry.status==='removed'),'撤回授权后取消待执行唤醒');
   dispatcher.dispose();
   await report({passed:true,notifyId:first.messageId,wakeRunId:wake.runId,revokedRunId:revoked.runId,defaultOff:true,settingsSaved:true,cardsRendered:true,nativeQueue:true});
   return;
 }
 if (${personalOnly}) {
   openLumo();
   const id=state().activeSession;
   await state().save();
   const seen=new Set();
   let approvals=0;
   let approvalsWithoutCredential=true;
   let pluginCommand=0;
   const pluginGateway = (method,args,pluginId='qa.gateway-reader',sessionId=id) =>
     call('plugin_tool_gateway',{pluginId,sessionId,method,args:{...args,commandId:'personal-plugin-probe-'+(++pluginCommand)}});
   const checkPluginGateway = async (...request) => {
     const result=await pluginGateway(...request);
     check(result?.isError!==true,'插件网关错误 '+JSON.stringify(result));
     return JSON.parse(result.content[0].text);
   };
   try {
     await checkPluginGateway('tools_load',{module:'activity'});
     const payload=await checkPluginGateway('tools_read',{module:'activity',tool:'activity_list',arguments:{}});
     check(Array.isArray(payload.items),'插件无法读取主管活动');
     const loadSearch={module:'sessions',tools:['session_search']};
     const search=(sessionId)=>({module:'sessions',tool:'session_search',arguments:{query:'验收来源正文',sessionId}});
     await checkPluginGateway('tools_load',loadSearch);
     const denied=await pluginGateway('tools_read',search('personal-history'));
     check(denied.isError===true && JSON.stringify(denied).includes('session.read'),'无会话权限的插件可以读取正文');
     await checkPluginGateway('tools_load',loadSearch,'qa.session-reader',id);
     check((await checkPluginGateway('tools_read',search('personal-history'),'qa.session-reader',id)).total===0,'插件可以搜索绑定会话之外的正文');
     check((await checkPluginGateway('tools_read',search(undefined),'qa.session-reader',id)).total===0,'插件省略会话筛选后可以跨会话搜索');
     await checkPluginGateway('tools_load',loadSearch,'qa.session-reader','personal-history');
     const local=await checkPluginGateway('tools_read',search('current'),'qa.session-reader','personal-history');
     check(local.total===1 && local.items[0].messageId==='personal-history-message','插件不能搜索绑定会话的公开正文');
   } catch (e) {
     console.error('插件网关回执',e);
     throw e;
   }
   for (const mode of ['management','outbound']) {
     const info={mode,root:${JSON.stringify(project)},pluginV1:${JSON.stringify(pluginDirs[0])},pluginV2:${JSON.stringify(pluginDirs[1])},webhook:${JSON.stringify(new URL("/qa-webhook", endpoint).href)}};
     const sending=state().send('PERSONAL_TOOLS_QA '+JSON.stringify(info));
     const marker=mode==='management'?'PERSONAL_MANAGEMENT_OK':'PERSONAL_OUTBOUND_OK';
     await until(async()=>{
       const chat=state().sessions.find(s=>s.id===id);
       const approval=chat.messages.find(m=>m.status==='approval'&&m.approval&&!seen.has(m.approval.id));
       if (approval) {
         seen.add(approval.approval.id);
         approvals++;
         approvalsWithoutCredential&&=!JSON.stringify(approval.approval).includes(info.webhook);
         await state().approve(approval,true);
       }
       return chat.messages.some(m=>m.role==='assistant'&&m.blocks.some(b=>b.text?.includes(marker)));
     },marker);
     await sending;
     if (mode==='management') {
       const schedule=(await call('load_state')).schedules.find(plan=>plan.name==='自动核对');
       check(schedule?.enabled===false,'停用的原生计划未重新载入');
       check(schedule.createdBySessionId===id,'原生计划创建者未在停用和重载后保留');
       const [ownWork,otherWork]=await Promise.all([
         call('lumo_work_list',{parentId:id}),
         call('lumo_work_list',{parentId:'personal-history'}),
       ]);
       check(typeof schedule.createdAt==='number' && ownWork.legacyScheduleCreations?.[schedule.id]===schedule.createdAt,'同一会话未读取到计划的已提交创建记录');
       check(!Object.hasOwn(otherWork.legacyScheduleCreations??{},schedule.id),'其他会话读到了管家的创建记录');
     }
   }
   const fromDisk=await call('load_state');
   check(fromDisk.sessions.find(s=>s.id==='personal-topic')?.workspaceId==='qa-project','主题关联没有持久化');
   check(fromDisk.plugins.find(p=>p.id==='qa.personal')?.manifest.version==='2.0.0','插件版本没有持久化');
   check(fromDisk.plugins.find(p=>p.id==='qa.personal')?.enabled===false,'插件停用没有持久化');
   check(!fromDisk.workspaces.some(p=>p.id==='personal-project'),'项目删除没有持久化');
   check(!fromDisk.sessions.some(s=>s.id==='personal-chat'),'会话删除没有持久化');
   check(approvalsWithoutCredential,'确认消息回显了通知凭据');
   await report({passed:true,personal:true,hasRendererBridge:false,pluginGatewayRead:true,pluginSearchScope:true,scheduleCreatorPersisted:true,scheduleReceiptScoped:true,approvals,approvalsWithoutCredential});
   return;
 }
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>document.querySelector('[aria-label="Lumo 统一管家"]'),'Lumo 入口');
 document.querySelector('[aria-label="Lumo 统一管家"]').click();await until(()=>state().sessions.some(s=>s.kind==='lumo'),'固定管家会话');
 const id=state().activeSession;openLumo();check(state().sessions.filter(s=>s.kind==='lumo').length===1,'入口重复创建会话');
 if (${organizeOnly}) {await report(await verifyOrganize({state,until,check,project:${JSON.stringify(project)},ambiguousDirectory:${JSON.stringify(organizeAmbiguous)},managerId:id}));return}
 if (${continuationOnly}) {
   await until(()=>document.querySelector('.conversation[data-session-id="'+id+'"] .welcome-mascot [aria-label="和 Lumo 打个招呼"]')?.getClientRects().length,'管家空态显示 Lumo 形象');
   const capture=async(name)=>{
     // WKWebView can suspend animation frames when another app has focus.
     await Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),wait(350)]);
     return fetch(${JSON.stringify(new URL("/capture", endpoint).href)},{method:'POST',body:JSON.stringify({name})});
   };
   const input=async(key)=>{
     const result=await fetch(${JSON.stringify(new URL("/input", endpoint).href)},{method:'POST',body:JSON.stringify({key})});
     check(result.ok,'隔离窗口输入失败 '+key);
   };
   const details=await verifyContinuation({ state, until, check, capture, input, project:${JSON.stringify(project)}, newDirectory:${JSON.stringify(continuationDirs[0])}, editDirectory:${JSON.stringify(continuationDirs[1])} });
   await report({...details,emptyMascot:true});return
 }
 if (${closureOnly}) {await report({passed:true,closure:await verifyClosure({state,until,check})});return}
 await state().save();await state().send('DIRECT_LUMO_SETUP：直接创建一个日常助手角色，不创建任务或独立会话。');
 await until(()=>state().sessions.find(s=>s.id===id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('DIRECT_LUMO_OK'))),'直接管理角色');
 check((await call('task_inbox_list',{offset:0,limit:20})).total===0,'直接操作错误地创建了任务');check(!state().sessions.some(s=>s.lumoDelegation),'直接操作错误地创建了子会话');
 await state().save();await state().send('LUMO_ORCHESTRATE：选择验收项目执行任务，验证去重、成功与失败结果，再汇总。');
 await until(()=>state().sessions.find(s=>s.id===id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('LUMO_NATIVE_OK'))),'管家执行完成');
 let manager=state().sessions.find(s=>s.id===id);check(manager.messages.some(m=>m.blocks.some(b=>b.text?.includes('LUMO_NATIVE_OK'))),'真实执行链路没有通过：'+JSON.stringify(manager.messages.at(-1)));
 const tasks=await call('task_inbox_list',{offset:0,limit:20});check(tasks.total===2,'重复派发或遗漏任务');check(tasks.items.every(t=>t.workspaceId==='qa-project'),'项目分配错误');
 const saved=await call('load_state');state().update({sessions:saved.sessions,hostSessionRevision:saved.hostSessionRevision,hostEventCursor:saved.hostEventCursor});
 manager=state().sessions.find(s=>s.id===id);const old=Array.from({length:24},(_,i)=>({id:'old-'+i,role:i%2?'assistant':'user',name:i%2?'Lumo':'你',status:i%2?'completed':undefined,time:Date.now()-10000+i,blocks:[{id:'old-block-'+i,type:'text',text:(i===0?'OMITTED_LUMO_MARKER：早期约定。':'历史消息 '+i+'。')+'上下文验证。'.repeat(1000)}]}));
 state().update({sessions:state().sessions.map(s=>s.id===id?{...s,messages:[...old,...s.messages]}:s)});await state().save();
 await state().send('CURRENT_LUMO_LONG_PROBE：验证有限上下文、历史按需读取和已有任务恢复。');
 await until(()=>state().sessions.find(s=>s.id===id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('LUMO_LONG_OK'))),'长会话执行完成');
 manager=state().sessions.find(s=>s.id===id);check(manager.messages.some(m=>m.blocks.some(b=>b.text?.includes('LUMO_LONG_OK'))),'长会话验证未通过：'+JSON.stringify(manager.messages.at(-1)));
 const taskCard=(sessionId,title)=>Array.from(document.querySelectorAll('.conversation[data-session-id="'+sessionId+'"] .lumo-message-work .lumo-work-row'))
   .find(node=>node.querySelector('strong')?.textContent===title&&node.getClientRects().length);
 await refreshTaskInbox();await until(()=>taskCard(id,'验证项目任务'),'管家回复中的任务跟踪入口');
 check(!document.querySelector('.composer-wrap .lumo-tasks'),'输入框上方仍显示任务列表');
 openLumo();check(state().activeSession===id,'再次打开未回到原管家');
 const brokenGoal=await fetch(${JSON.stringify(new URL("/broken-goal", endpoint).href)},{method:'POST'});
 check(brokenGoal.ok,'未能写入隔离故障目标');
 for(const [prompt,marker] of [['ONEOFF_LUMO：由项目评审角色执行一次性项目检查。','ONEOFF_LUMO_OK'],['ONEOFF_LUMO_REPLAY：查询刚才项目检查的结果，复用原会话。','ONEOFF_REPLAY_OK']]) {
   await state().send(prompt);await until(()=>state().sessions.find(s=>s.id===id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes(marker))),marker);
 }
 check((await call('task_inbox_list',{offset:0,limit:20})).total===2,'一次性会话错误地创建了任务卡片');
 const children=state().sessions.filter(s=>s.lumoDelegation?.parentSessionId===id&&s.lumoDelegation.kind==='session');check(children.length===1,'重试创建重复子会话');check(children[0].agentId==='qa-worker','角色执行器选择无效');
 const oneOffCard=()=>Array.from(document.querySelectorAll('.message.assistant .lumo-work-row')).find(node=>node.getAttribute('aria-label')?.startsWith('查看会话，'+children[0].name+'，')&&node.getClientRects().length);
 await until(oneOffCard,'一次性执行会话入口');oneOffCard().click();
 await until(()=>document.querySelector('.side-chat [data-session-id="'+children[0].id+'"]')?.getClientRects().length,'右侧打开原执行会话');
 check(state().activeSession===id,'查看一次性会话切换了主管家会话');

 const projectSession=state().newSession('single','qa-project');check(projectSession,'项目会话创建失败');await state().save();
 await state().send('PROJECT_LUMO_ORCHESTRATE：在当前项目完成独立工作并汇总。',[],{mentionIds:['lumo:guide']});
 await until(()=>state().sessions.find(s=>s.id===projectSession.id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('PROJECT_LUMO_OK'))),'项目内管家执行完成');
 check(state().sessions.find(s=>s.id===projectSession.id).messages.some(m=>m.blocks.some(b=>b.text?.includes('PROJECT_LUMO_OK'))),'项目内管家链路未通过：'+JSON.stringify(state().sessions.find(s=>s.id===projectSession.id).messages.at(-1)));
 const projectTasks=await call('task_inbox_list',{offset:0,limit:20});check(projectTasks.total===4,'跨会话去重或项目内派发错误');
 check(projectTasks.items.filter(t=>t.source.id==='lumo:'+projectSession.id).length===2,'项目内任务归属错误');
 await refreshTaskInbox();
 const projectTaskTitle=projectTasks.items.find(t=>t.source.id==='lumo:'+projectSession.id&&t.executionStatus==='completed')?.title;
 check(projectTaskTitle,'项目内缺少已完成的任务');
 await until(()=>taskCard(projectSession.id,projectTaskTitle),'项目会话回复中的任务跟踪入口');
 const stopSession=state().newSession('single','qa-project');await state().save();await state().send('STOP_LUMO_PARENT：验证手动停止。',[],{mentionIds:['lumo:guide']});
 await until(()=>state().sessions.find(s=>s.id===stopSession.id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('STOP_LUMO_QUEUED'))),'停止场景受理');
 await until(async()=>{const p=await call('task_inbox_list',{offset:0,limit:100});return p.items.some(t=>t.source.id==='lumo:'+stopSession.id&&t.executionStatus==='running')},'子任务进入真实执行');
 const parent=state().sessions.find(s=>s.id===stopSession.id).messages.filter(m=>m.role==='assistant').at(-1);await call('stop_agent',{runId:parent.runId});
 await until(async()=>{const p=await call('task_inbox_list',{offset:0,limit:100});return p.items.some(t=>t.source.id==='lumo:'+stopSession.id&&['cancelled','error','interrupted'].includes(t.executionStatus))},'手动停止执行');
 await wait(5500);
 state().update({lumoSettings:{confirmDispatch:true}});
 for (const allow of [false,true]) {
   const manager=state().newSession('single','qa-project',{kind:'lumo'});await state().save();
   const count=(await call('task_inbox_list',{offset:0,limit:100})).total;
   const sending=state().send(allow?'CONFIRM_LUMO_ALLOW：先确认，再执行项目任务。':'CONFIRM_LUMO_DENY：拒绝本次项目派发。');
   await until(()=>state().sessions.find(s=>s.id===manager.id)?.messages.some(m=>m.status==='approval'&&m.approval),'实际派发确认');
   check((await call('task_inbox_list',{offset:0,limit:100})).total===count,'确认前已创建任务');
   const approval=state().sessions.find(s=>s.id===manager.id).messages.find(m=>m.status==='approval'&&m.approval);
   await state().approve(approval,allow);
   await sending;
   await until(()=>state().sessions.find(s=>s.id===manager.id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes(allow?'CONFIRM_LUMO_APPROVED':'CONFIRM_LUMO_DECLINED'))),'派发确认结果');
   check((await call('task_inbox_list',{offset:0,limit:100})).total===count+(allow?1:0),'允许/拒绝后的任务数错误');
 }
 state().update({lumoSettings:{confirmDispatch:false}});
 const failedDependency=state().newSession('single','qa-project',{kind:'lumo'});await state().save();
 await state().send('FAILED_DEP_LUMO：验证前置失败不得启动下游，汇报真实失败。');
 await until(()=>state().sessions.find(s=>s.id===failedDependency.id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('FAILED_DEP_LUMO_OK'))),'失败依赖阻止执行并自动汇总');
 const continuous=state().newSession('single','qa-project');
 state().update({lumoSettings:{maxTasks:1,maxElapsedMs:1,maxTokens:1,maxToolCalls:1,maxContinuations:1}});await state().save();
 await state().send('CONTINUOUS_LUMO_PARENT：持续派发并检测22轮，超过旧数量和自动续接上限后仍继续。',[],{mentionIds:['lumo:guide']});
 await until(()=>state().sessions.find(s=>s.id===continuous.id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('CONTINUOUS_LUMO_OK'))),'22轮持续执行与自动续接');
 const finalTasks=await call('task_inbox_list',{offset:0,limit:100});check(finalTasks.total===30,'持续派发任务数不符');
 const continuousTasks=finalTasks.items.filter(t=>t.source.id==='lumo:'+continuous.id);check(continuousTasks.length===22&&continuousTasks.every(t=>t.executionStatus==='completed'),'持续派发未全部完成');
 const work=await call('lumo_work_list',{parentId:continuous.id});check(work.items.length===22,'子任务不能独立管理查看');
 const closure=await verifyClosure({ state, until, check });
 await report({passed:true,directRoleWithoutTask:true,oneOffSessionWithoutTask:true,oneOffSessionId:children[0].id,oneOffSideChat:true,roleExecutorSelection:true,automaticRolesEnabledByDefault:true,oneOffReplaySuppressed:true,realNativeQueue:true,dispatchConfirmationAccepted:true,dispatchConfirmationRejectedWithoutOrphan:true,failedDependencyNeverStarted:true,deferredMcpDispatch:true,projectAssignment:true,duplicateSuppressed:true,failedReplayDoesNotRestart:true,ordinaryTaskDenied:true,realCompletionAndFailure:true,boundedProviderContext:true,originalHistoryReadable:true,taskLedgerRestored:true,persistentEntry:true,projectMentionDispatch:true,projectInherited:true,sessionLedgerIsolated:true,automaticResultContinuation:true,dependencyDispatch:true,workingCheckpointRestored:true,directoryYieldWithoutDeadlock:true,crossTurnStepDedupe:true,parentStopCancelsChild:true,legacyLimitsIgnored:true,continuousDispatches:22,childWorkIndividuallyVisible:true,continuousSessionId:continuous.id,taskCount:finalTasks.total,closure});
 }catch(error){await report({passed:false,error:String(error),stack:error.stack,body:document.body.innerText.slice(-2500)})}})();`;
if (!realModel && !largeCatalog) {
  const fixture = organizeOnly
    ? "lumo-organize-qa.ts"
    : continuationOnly
      ? "lumo-continuation-qa.ts"
      : "lumo-closure-qa.ts";
  source = `${await readFile(resolve("scripts/fixtures", fixture), "utf8")}\n${source}`;
}
if (largeCatalog) {
  const executor = {
    id: "merlin-a2a",
    name: "Merlin A2A 验收夹具",
    command: "",
    args: [],
    protocol: "a2a",
    env: {},
    description: "",
    color: "#777",
    a2a: {
      url: new URL("/a2a", endpoint).href,
      version: "0.3",
      binding: "JSONRPC",
      streaming: false,
    },
  };
  source = source
    .replace("resources:[],plugins:[]", "resources,plugins:[]")
    .replace(
      " const workspace={",
      `
 const resources=Array.from({length:18},(_,i)=>({id:'qa-skill-'+i,name:'qa-skill-'+i,kind:'skill',enabled:true,path:${JSON.stringify(join(stateRoot, "skills"))}+'/qa-skill-'+i+'/SKILL.md',content:'x'.repeat(1024*1024)}));
 const catalogBytes=new TextEncoder().encode(JSON.stringify(resources)).length;
 const workspace={`,
    )
    .replace(
      " await call('save_state'",
      ` workspace.agents.push(${JSON.stringify(executor)});
 await call('save_state'`,
    )
    .replace(
      / await state\(\)\.save\(\);await state\(\)\.send\('DIRECT_LUMO_SETUP[\s\S]*?(?= \}catch\(error\))/,
      `
 const finished=id=>state().sessions.find(s=>s.id===id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('LARGE_CATALOG_DONE')));
 await state().save();
 await state().send('LARGE_CATALOG_LUMO：检查默认执行器任务和明确指定的 A2A 一次性会话。');
 await until(()=>finished(id),'独立管家派发与回传');
 const projectSession=state().newSession('single','qa-project');
 await state().save();
 await state().send('LARGE_CATALOG_LUMO_PROJECT：指定 A2A 执行器安排任务。',[],{mentionIds:['lumo:guide']});
 await until(()=>finished(projectSession.id),'项目 @lumo 派发与回传');
 const direct=state().newSession('single','qa-project');
 await state().save();
 await state().send('QA_LARGE_CATALOG_DIRECT_A2A',[],{mentionIds:['a2a:merlin-a2a']});
 await until(()=>state().sessions.find(s=>s.id===direct.id)?.messages.some(m=>m.role==='assistant'&&m.agentId==='merlin-a2a'&&m.status==='completed'&&m.blocks.some(b=>b.text?.includes('QA_A2A_REPLY'))),'普通会话直接 @ A2A');
 const tasks=await call('task_inbox_list',{offset:0,limit:20});
 check(tasks.total===2,'任务去重或一次性会话边界失效');
 check(tasks.items.every(t=>t.executionStatus==='completed'),'执行结果未回传');
 const work=await call('lumo_work_list',{parentId:id});
 check(work.items.some(t=>t.kind==='session'&&t.agentId==='merlin-a2a'&&t.status==='succeeded'),'指定 A2A 子会话没有成功回执');
 await report({passed:true,catalogBytes,defaultDispatch:true,namedA2aTask:true,namedA2aSession:true,projectMention:true,directA2aMention:true,automaticContinuation:true,replaySuppressed:true,taskCount:tasks.total});
`,
    );
} else if (realModel) {
  await writeFile(join(project, "seed.txt"), "42\n");
  if (implementationOnly)
    await writeFile(join(project, "greeting.mjs"), 'export const greet = (name) => "Hello";\n');
  source = (await readFile(resolve("scripts/fixtures/lumo-real-eval-main.tsx"), "utf8"))
    .replaceAll("__QA_ENDPOINT__", JSON.stringify(endpoint))
    .replaceAll("__QA_AGENT__", JSON.stringify(agent))
    .replaceAll("__QA_PROJECT__", JSON.stringify(project))
    .replaceAll("__QA_REUSE_ONLY__", JSON.stringify(reuseOnly))
    .replaceAll("__QA_ROUTING_ONLY__", JSON.stringify(routingOnly))
    .replaceAll("__QA_DEPENDENCY_ONLY__", JSON.stringify(dependencyOnly))
    .replaceAll("__QA_IMPLEMENTATION_ONLY__", JSON.stringify(implementationOnly));
}
let native;
let receivedReport;
try {
  const frontend = join(temp, "frontend");
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: frontend, emptyOutDir: true },
    plugins: [
      {
        name: "lumo-native-qa",
        enforce: "pre",
        transform(_code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(temp, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      productName: "Lumo Concierge QA",
      identifier,
      build: { beforeBuildCommand: "", frontendDist: frontend },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo 管家验收",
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
        env: { ...process.env, CARGO_INCREMENTAL: "0" },
      },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  const target = process.env.CARGO_TARGET_DIR || "apps/desktop/src-tauri/target";
  native = spawn(resolve(target, "debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  native.once("exit", (code, signal) =>
    finish({ passed: false, error: `Native QA exited (${signal || code})` }),
  );
  let timer;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Lumo native timeout")), realModel ? 600000 : 300000);
    }),
  ]).finally(() => clearTimeout(timer));
  receivedReport = report;
  if (report.passed && pluginPushOnly) {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT count(*) AS n FROM lumo_plugin_pushes").get().n, 3);
      assert.equal(db.prepare("SELECT count(*) AS n FROM host_queue").get().n, 2);
      assert.equal(
        db.prepare("SELECT status FROM host_commands WHERE command_id=?").get(report.revokedRunId),
        undefined,
        "撤回授权的插件事件进入了 Agent 运行",
      );
      assert.equal(
        db.prepare("SELECT status FROM host_commands WHERE command_id=?").get(report.wakeRunId)
          ?.status,
        "succeeded",
      );
      report.checkedFromHostDatabase = true;
    } finally {
      db.close();
    }
  } else if (report.passed && personalOnly) {
    assert.equal(personalNotices.length, 2, "测试和发送各投递一次");
    assert.match(JSON.stringify(personalNotices[1]), /真实回执/);
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
      const edits = db
        .prepare(
          "SELECT count(*) AS n FROM host_commands WHERE kind='workspace.manage' AND status='succeeded'",
        )
        .get().n;
      assert.ok(edits >= 16);
      const settings = JSON.parse(
        db.prepare("SELECT document FROM task_defaults_settings WHERE id=1").get().document,
      );
      assert.equal(settings.reasoningEffort, "high");
      assert.equal(settings.revision, 1, "重放默认设置后再次修改了修订号");
      assert.equal(db.prepare("SELECT count(*) AS n FROM task_inbox").get().n, 0);
      const discarded = db
        .prepare(
          "SELECT count(*) AS n FROM task_inbox_receipts WHERE json_extract(result,'$.source.id')='deleted'",
        )
        .get().n;
      assert.ok(discarded >= 4, "任务编辑和删除缺少持久化回执");
      assert.equal(
        db
          .prepare(
            "SELECT count(*) AS n FROM task_inbox_receipts WHERE instr(result,'PRIVATE_TASK_EDIT_RECEIPT')>0",
          )
          .get().n,
        0,
        "任务回执保留了已删除正文",
      );
      assert.equal(
        db
          .prepare(
            "SELECT count(*) AS n FROM tool_gateway_calls WHERE instr(result,'PRIVATE_TASK_EDIT_RECEIPT')>0",
          )
          .get().n,
        0,
        "网关回执保留了已删除正文",
      );
      report.checkedFromHostDatabase = true;
      report.managementReceipts = edits;
      report.redactedTaskReceipts = discarded;
      report.notificationDeliveries = personalNotices.length;
    } finally {
      db.close();
    }
  } else if (report.passed && organizeOnly && !realModel) {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
      const publication = db
        .prepare(
          "SELECT h.mutation,h.command_id FROM host_session_creations h JOIN host_commands c USING(command_id) WHERE c.session_id=? AND c.kind='inbox.session.relocate'",
        )
        .get(report.managerId);
      assert(publication, "整理事务没有写入宿主会话结构变更");
      const mutation = JSON.parse(publication.mutation);
      const relocation = mutation.relocate[report.uniqueSessionId];
      assert.equal(relocation.workspaceId, "qa-project");
      assert.deepEqual(relocation.workspaceIds, ["qa-project"]);
      assert.equal(relocation.name, "整理 · 登录修复");
      assert.equal(Object.hasOwn(mutation.relocate, report.ambiguousSessionId), false);
      assert.equal(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM host_commands WHERE kind='inbox.session.relocate' AND command_id=?",
          )
          .get(publication.command_id).n,
        1,
      );
      assert.equal(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM host_events WHERE command_id=? AND kind='session.changed'",
          )
          .get(publication.command_id).n,
        1,
      );
      assert.equal(
        db
          .prepare("SELECT COUNT(*) AS n FROM lumo_organize_receipts WHERE parent_id=?")
          .get(report.managerId).n,
        1,
      );
      const task = db
        .prepare("SELECT document FROM task_inbox WHERE source_id=?")
        .get("lumo:" + report.managerId);
      assert(task, "整理后没有创建正式任务");
      const taskDocument = JSON.parse(task.document);
      assert.equal(taskDocument.workspaceId, "qa-project");
      assert.equal(taskDocument.state, "started");
      report.taskId = taskDocument.id;
      report.checkedFromHostDatabase = true;
      report.organizeMutationVerified = true;
    } finally {
      db.close();
    }
  } else if (report.passed && largeCatalog) {
    assert(report.catalogBytes > 16 * 1024 * 1024);
    assert.deepEqual(a2aRequests, [
      { method: "message/send", text: "QA_LARGE_CATALOG_A2A" },
      { method: "message/send", text: "QA_LARGE_CATALOG_A2A" },
      { method: "message/send", text: "QA_LARGE_CATALOG_DIRECT_A2A" },
    ]);
    report.a2aRequestsVerified = a2aRequests.length;
    assert.equal(
      await readFile(join(project, "lumo-worker-proof.txt"), "utf8"),
      "verified native task output",
    );
  } else if (report.passed && !realModel) {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
      if (continuationOnly) {
        const teams = db.prepare("SELECT id,document FROM host_teams").all();
        assert.equal(teams.length, 2);
        const workflow = JSON.parse(teams.find(({ id }) => id === report.team.id).document);
        const followup = JSON.parse(teams.find(({ id }) => id === report.team.followupId).document);
        assert.equal(workflow.spec.team.status, "complete");
        assert.equal(followup.spec.team.status, "complete");
        assert.equal(followup.spec.sharedContext.prior_handoff.sessionId, report.team.sessionId);
        assert.equal(
          await readFile(join(project, "team-followup.txt"), "utf8"),
          report.team.sessionId,
        );
        assert.deepEqual(
          workflow.outcomes.map((outcome) => outcome.taskId),
          ["implementation", "review"],
        );
        assert(workflow.spec.members.every((member) => member.request.permissionMode === "full"));
        assert.equal(
          await readFile(join(project, "team-review.txt"), "utf8"),
          "reviewed after implementation",
        );
        assert.equal(
          await readFile(join(project, "reused-session.txt"), "utf8"),
          "continued in original session",
        );
        for (const setup of report.setups) {
          assert.equal(
            await readFile(join(setup.directory, "lumo-worker-proof.txt"), "utf8"),
            "verified native task output",
          );
          delete setup.directory;
        }
        const removed = db
          .prepare("SELECT id FROM task_inbox WHERE id IN (?,?)")
          .all(report.deletion.id, report.deletion.completedTaskDeleted);
        assert.equal(removed.length, 0);
        const notice = db
          .prepare("SELECT source_run_id FROM lumo_deleted_work WHERE parent_id=? AND task_id=?")
          .get(report.deletion.parentId, report.deletion.id);
        assert(notice?.source_run_id);
        const delivered = db
          .prepare("SELECT state FROM lumo_deliveries WHERE task_id=? AND run_id='deleted'")
          .all(report.deletion.id);
        assert.deepEqual(
          delivered.map((row) => row.state),
          ["scheduled"],
        );
        const blocked = db
          .prepare("SELECT document FROM task_inbox WHERE id=?")
          .get(report.deletion.dependentId);
        assert.match(JSON.parse(blocked.document).management.error, /前置任务已永久删除/);
        assert.equal(
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM host_commands WHERE session_id=? AND kind='agent.run' AND status='cancelled'",
            )
            .get(report.deletion.sessionId).n,
          1,
        );
        await assert.rejects(() => readFile(join(project, "deleted-task-late-write.txt")), {
          code: "ENOENT",
        });
        report.checkedFromHostDatabase = true;
        report.screenshots = captures;
        if (Object.keys(captureErrors).length) report.captureErrors = captureErrors;
      } else {
        const closure = db
          .prepare("SELECT document FROM task_inbox WHERE id=?")
          .get(report.closure.taskId);
        const task = JSON.parse(closure.document);
        assert.equal(task.sessionId, report.closure.sessionId);
        assert.deepEqual(
          task.reviews.map(({ verdict }) => verdict),
          ["rework", "accept", "accept"],
        );
        assert.notEqual(task.reviews[1].runId, task.reviews[2].runId);
        const turns = db
          .prepare(
            "SELECT COUNT(*) AS n FROM host_commands WHERE session_id=? AND kind='agent.run' AND status='succeeded'",
          )
          .get(task.sessionId);
        assert.equal(turns.n, 4);
        const manualRun = report.closure.manualReworkRunId;
        assert.equal(
          db.prepare("SELECT run_id FROM lumo_runs WHERE run_id=?").get(manualRun),
          undefined,
        );
        const deliveries = db
          .prepare("SELECT run_id,state FROM lumo_deliveries WHERE task_id=?")
          .all(task.id);
        assert.equal(deliveries.length, 3);
        assert(deliveries.every((row) => row.run_id !== manualRun && row.state === "scheduled"));
        const goals = db
          .prepare(
            "SELECT state FROM lumo_goals WHERE session_id=? AND json_extract(document,'$.rootMessageId')=?",
          )
          .all(report.closure.parentSessionId, report.closure.reusedUserMessageId);
        assert.deepEqual(
          goals.map(({ state }) => state),
          ["completed", "completed"],
        );
        assert.equal(
          await readFile(join(project, "closure.txt"), "utf8"),
          "follow-up after approval",
        );
        report.closure.verifiedInHost = true;
        if (!closureOnly) {
          const oneOffDelivery = db
            .prepare(
              `
            SELECT d.state,q.status AS queueStatus,c.status AS childStatus
            FROM lumo_deliveries d JOIN lumo_sessions s ON s.id=d.task_id AND s.run_id=d.run_id
            JOIN host_queue q ON q.message_id=d.message_id AND q.session_id=s.parent_id
            JOIN host_commands c ON c.command_id=d.run_id
            WHERE s.id=?
          `,
            )
            .all(report.oneOffSessionId);
          assert.equal(oneOffDelivery.length, 1);
          assert.equal(oneOffDelivery[0].state, "scheduled");
          assert.equal(oneOffDelivery[0].childStatus, "succeeded");
          assert.equal(oneOffDelivery[0].queueStatus, "completed");
          assert.equal(
            db.prepare("SELECT state FROM lumo_goals WHERE id='qa-broken-goal'").get().state,
            "active",
          );
          report.oneOffEventDeliveryVerified = true;
          const goal = db
            .prepare(
              "SELECT id,state,document FROM lumo_goals WHERE session_id=? ORDER BY created_at DESC LIMIT 1",
            )
            .get(report.continuousSessionId);
          assert.equal(goal?.state, "completed");
          const document = JSON.parse(goal.document);
          assert.equal(Object.hasOwn(document, "budget"), false);
          assert.equal(document.continuations, 22);
          const steps = db
            .prepare("SELECT COUNT(*) AS total FROM lumo_steps WHERE goal_id=?")
            .get(goal.id).total;
          assert.equal(steps, 22);
          report.checkedFromHostDatabase = true;
          report.continuousGoal = {
            state: goal.state,
            steps,
            continuations: document.continuations,
            budgetRemoved: true,
          };
        }
      }
    } finally {
      db.close();
    }
    if (!closureOnly && !continuationOnly) {
      await assert.rejects(readFile(join(project, "late-write-stop.txt")), { code: "ENOENT" });
      assert.equal(
        await readFile(join(project, "lumo-worker-proof.txt"), "utf8"),
        "verified native task output",
      );
    }
  }
  if (report.passed && reuseOnly) {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
      const found = db
        .prepare("SELECT work_id,kind,run_id FROM lumo_followups WHERE parent_id=?")
        .all(report.reuse.parentId);
      assert.deepEqual(
        found.map(({ work_id, kind }) => [work_id, kind]),
        [[report.reuse.targetId, "session"]],
      );
      assert.equal(
        db.prepare("SELECT status FROM host_commands WHERE command_id=?").get(found[0].run_id)
          .status,
        "succeeded",
      );
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM task_inbox").get().n, 0);
      report.checkedFromHostDatabase = true;
    } finally {
      db.close();
    }
  }
  if (report.passed && implementationOnly) {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
      const parentId = report.cases[0].sessionId;
      const tasks = db
        .prepare("SELECT document FROM task_inbox WHERE source_id=?")
        .all("lumo:" + parentId)
        .map((row) => JSON.parse(row.document));
      assert.equal(tasks.length, 1, "natural implementation request did not create one task");
      assert.equal(tasks[0].workspaceId, "qa-project");
      assert.notEqual(tasks[0].sessionId, parentId);
      assert.equal(tasks[0].state, "started");
      const child = db
        .prepare("SELECT status FROM host_commands WHERE command_id=?")
        .get(tasks[0].runId);
      assert.equal(child.status, "succeeded");
      report.checkedFromHostDatabase = true;
      report.taskId = tasks[0].id;
      report.childSessionId = tasks[0].sessionId;
    } finally {
      db.close();
    }
    const actualFile = await readFile(join(project, "greeting.mjs"), "utf8");
    const { greet } = await import(join(project, "greeting.mjs"));
    assert.ok(greet("Ada").includes("Ada"));
    assert.ok(greet("Lumo").includes("Lumo"));
    report.actualFileVerified = true;
    await writeFile(join(output, "implementation-result.mjs"), actualFile);
  }
  if (report.passed && realModel && !routingOnly && !implementationOnly && !reuseOnly) {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
      const session = report.cases.at(-1).sessionId;
      const goal = db
        .prepare(
          "SELECT id,state FROM lumo_goals WHERE session_id=? ORDER BY created_at DESC LIMIT 1",
        )
        .get(session);
      assert.equal(goal?.state, "completed", "model did not complete the real goal");
      report.metrics = db
        .prepare(
          "SELECT SUM(tokens) AS reportedTokens,SUM(tool_calls) AS toolCalls,SUM(cost) AS reportedCostUsd,SUM(cost_known) AS costKnownRuns,COUNT(*) AS runs FROM lumo_runs WHERE goal_id=?",
        )
        .get(goal.id);
      report.goalCompleted = true;
    } finally {
      db.close();
    }
    assert.equal((await readFile(join(project, "alpha.txt"), "utf8")).trim(), "42");
    assert.equal((await readFile(join(project, "beta.txt"), "utf8")).trim(), "84");
    await writeFile(
      join(output, "real-model-artifacts.json"),
      JSON.stringify({ alpha: "42", beta: "84", checkedFromActualFiles: true }, null, 2),
    );
  }
  if (report.passed && routingOnly) {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT count(*) AS n FROM task_inbox").get().n, 0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM lumo_sessions").get().n, 1);
      const work = db.prepare("SELECT document,run_id FROM lumo_sessions").get();
      const receipt = db
        .prepare("SELECT status FROM host_commands WHERE command_id=?")
        .get(work.run_id);
      assert.equal(receipt.status, "succeeded");
      report.checkedFromHostDatabase = true;
    } finally {
      db.close();
    }
    assert.equal((await readFile(join(project, "seed.txt"), "utf8")).trim(), "42");
    report.projectFilePreserved = true;
  }
  await writeFile(
    join(
      output,
      pluginPushOnly
        ? "plugin-push-native-result.json"
        : personalOnly
          ? "personal-native-result.json"
          : organizeOnly
            ? "organize-native-result.json"
            : realModel
              ? "real-model-result.json"
              : "native-result.json",
    ),
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", report);
} catch (error) {
  try {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    const failures = db
      .prepare(
        "SELECT command_id,kind,data FROM host_events WHERE kind IN ('agent.error','agent.done') ORDER BY sequence DESC LIMIT 12",
      )
      .all();
    await writeFile(
      join(output, "native-failure-evidence.json"),
      JSON.stringify(failures, null, 2),
    );
    db.close();
  } catch {}
  await writeFile(
    join(
      output,
      pluginPushOnly
        ? "plugin-push-native-result.json"
        : personalOnly
          ? "personal-native-result.json"
          : organizeOnly
            ? "organize-native-result.json"
            : realModel
              ? "real-model-result.json"
              : "native-result.json",
    ),
    JSON.stringify(
      {
        ...receivedReport,
        passed: false,
        error: String(error),
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  if (native && native.exitCode === null)
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        native.kill("SIGKILL");
        resolve();
      }, 5000);
      native.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      native.kill();
    });
  server.close();
  if (process.platform !== "win32") {
    // CLI plugin refreshes may detach; only this QA instance's paths are eligible.
    const rows = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
      .split("\n")
      .flatMap((line) => {
        const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
        return match
          ? [{ pid: Number(match[1]), parent: Number(match[2]), command: match[3] }]
          : [];
      });
    const owned = new Set(
      rows
        .filter((row) => row.command.includes(stateRoot) || row.command.includes(temp))
        .map((row) => row.pid),
    );
    for (let i = 0; i < 8; i++)
      for (const row of rows) if (owned.has(row.parent)) owned.add(row.pid);
    owned.delete(process.pid);
    for (const pid of owned) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* Already exited. */
      }
    }
    if (owned.size) await new Promise((resolve) => setTimeout(resolve, 200));
    for (const pid of owned) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* Already exited. */
      }
    }
  }
  await rm(stateRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
