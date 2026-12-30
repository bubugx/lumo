import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { PNG } from "pngjs";

const scratch = join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "remote-conversation-ui");
await mkdir(scratch, { recursive: true });
const output = resolve(
  process.env.LUMO_REMOTE_CONVERSATION_QA_OUTPUT || "work/qa/remote-conversation",
);
await mkdir(output, { recursive: true });
const picture = new PNG({ width: 640, height: 360 });
for (let y = 0; y < picture.height; y++)
  for (let x = 0; x < picture.width; x++) {
    const i = (y * picture.width + x) * 4;
    picture.data.set([58 + Math.round(x / 8), 100 + Math.round(y / 5), 115, 255], i);
  }
const image = PNG.sync.write(picture).toString("base64");
const pptx = (await readFile(resolve("apps/desktop/tests/fixtures/preview.pptx"))).toString(
  "base64",
);
const source = `
import React from 'react';import{createRoot}from'react-dom/client';
import{App}from'./App';import{useHub,patchSession}from'./lib/store';
import{useComputerWorkspace,openComputerSession,leaveComputerSession,refreshComputerIndex}from'./lib/computer-workspace';
import{computerObjectId}from'./lib/computer-identity';import{devices}from'./lib/devices';
import{useToolDock}from'./lib/tool-dock';import{openArtifact}from'./lib/file-preview';
import{useComputerDrafts}from'./lib/computer-conversation';
import'./styles.less';import'./theme.less';import'./motion.less';import'@lumo/ui/style.less';
const now=Date.now(),listeners=new Set(),log=[];
const outside='/remote-delivery/验收报告.md';
const outsideImage='/remote-delivery/验收图像.png';
const md='# 远程会话验收报告\\n\\n这里使用桌面端相同的 **Markdown**、执行摘要和右侧文件查看器。\\n\\n| 验收项 | 状态 |\\n| --- | --- |\\n| 消息展示 | 通过 |\\n| 右侧预览 | 通过 |\\n\\n[图像](overview.png) · [演示文稿](slides.pptx)';
const tool={id:'command',type:'tool',title:'运行命令',status:'completed',text:JSON.stringify({type:'commandExecution',command:'pnpm test',aggregated_output:'All remote conversation checks passed',exit_code:0})};
const user={id:'user',role:'user',name:'你',time:now-30000,blocks:[{id:'request',type:'text',text:'请检查远程会话的桌面展示和产物预览。'}],attachments:[{id:'image-source',name:'input.png',size:10240,mime:'image/png'}]};
const reply={id:'assistant',role:'assistant',name:'Codex',agentId:'codex',time:now-28000,finishedAt:now-20000,status:'completed',runId:'run',blocks:[tool,{...tool,id:'read',title:'读取文件',text:JSON.stringify({type:'mcpToolCall',server:'files',tool:'read',arguments:{path:'report.md'},result:'报告内容已核对'})},{id:'answer',type:'text',text:md}],fileChanges:[{path:'notes.txt',status:'M',additions:2,deletions:1}],artifacts:[{path:outside,name:'验收报告.md',extension:'MD'},{path:'report.md',name:'report.md',extension:'MD'},{path:'overview.png',name:'overview.png',extension:'PNG'},{path:outsideImage,name:'验收图像.png',extension:'PNG'},{path:'slides.pptx',name:'slides.pptx',extension:'PPTX'},{path:'preview.html',name:'preview.html',extension:'HTML'}]};
const remoteSession={id:'same-session',name:'远程桌面会话',status:'idle',mode:'single',agentId:'codex',workspaceId:'project',profileId:'',roleIds:[],nativeIds:{},created:now-60000,messageView:'full',messageTotal:2,messages:[{...user,text:user.blocks[0].text},{...reply,text:md}],permissionMode:'ask'};
const history = Array.from({ length: 45 }, (_, index) => ({
  ...remoteSession, id: 'history-' + index, name: '远程历史 ' + index,
  created: remoteSession.created - index - 1, messages: undefined,
}));
let indexRevision = 0;
const files={a:{[outside]:'# 工作区外的远程交付','report.md':md,'notes.txt':'device a current\\nsecond line','preview.html':'<style>body{font:22px system-ui;background:#e5eee7;padding:30px;color:#254d39}h1{font-size:32px}</style><h1>远程 HTML 预览正常</h1><p>样式与脚本随产物取回，在右侧查看器显示。</p><script>document.body.dataset.ready="yes"</script>'},b:{'report.md':'# 设备 B 的报告\\n\\n设备 B 独立文件内容。','notes.txt':'device b current','preview.html':'<h1>设备 B HTML</h1>'},local:{'report.md':'# 本机会话报告\\n\\n本机 Markdown 首次显示正常。','notes.txt':'local content'}};
const binary={'overview.png':atob(${JSON.stringify(image)}),[outsideImage]:atob(${JSON.stringify(image)}),'slides.pptx':atob(${JSON.stringify(pptx)})};
const manager=(id)=>({...remoteSession,id:'manager',kind:'lumo',name:'Lumo',queueCount:2,queuedMessages:[{id:'waiting',text:'远程排队消息 '+id,revision:1},{id:'plugin-event',text:'插件待处理事件',revision:1,pluginPush:{pluginId:'fixture',pluginName:'验收插件',mode:'wake'}}],messages:[{...user,attachments:[]},{...reply,id:'manager-reply',name:'Lumo',artifacts:[],fileChanges:[],text:'',blocks:[{id:'answer',type:'text',text:'已由电脑 '+id+' 上的管家安排工作。</think:6124c78e>'}]}]});
const child=(id)=>({...remoteSession,id:'child',name:'核对远程项目 '+id,lumoDelegation:{kind:'task',parentSessionId:'manager',sourceRunId:'run'},messages:[{...reply,name:'Codex',artifacts:[],fileChanges:[],text:'',blocks:[{id:'answer',type:'text',text:'执行电脑 '+id+' 的子任务已完成。'}]}]});
const snapshot=(id)=>({selectedSessionId:'same-session',capabilities:['desktop_workspace_v1','artifact_pages','session_cache','session_result_read_v1','lumo','desktop_queue_tray_v1','session_reasoning'],sessions:[id==='a'?remoteSession:{...remoteSession,name:'设备 B 的会话'},manager(id),child(id)],agents:[{id:'codex',name:'Codex'}],workspaces:[{id:'project',name:'远程项目'}],updated:now});
const connections=Object.fromEntries(['a','b'].map(id=>[id,{status:'connected',authorization:'authorized',snapshot:snapshot(id)}]));
const reviews = {};
function prepareReview(device) {
 const source = connections[device].snapshot;
 reviews[device] = {
  id: 'same-task', title: '确认远程任务 ' + device, sessionId: 'same-session', runId: 'run', revision: 1,
  state: 'started', stage: 'review', executionLinked: true, executionStatus: 'completed',
  source: {kind: 'manual', id: 'fixture', name: '手动', eventId: ''},
  instruction: '在源电脑确认执行结果。', note: '', workspaceId: 'project', agentId: 'codex', profileId: '',
  permissionMode: 'ask', parameters: {}, projectRequired: false, requiredParameters: [],
  createdAt: now, updatedAt: now, reviews: [],
 };
 devices.updateSnapshotFor(device, {
  ...source,
  taskCenterVersion: 'review',
  sessions: source.sessions.map((session) =>
   session.id === 'same-session' ? {...session, status: 'completed'} : session,
  ),
 });
}
devices.subscribe=fn=>{listeners.add(fn);return()=>listeners.delete(fn)};
devices.snapshotFor=id=>connections[id];
devices.updateSnapshotFor=(id,snapshot)=>{connections[id]={...connections[id],snapshot};for(const fn of listeners)fn()};
const page=(data,offset=0,asText=true)=>{const end=Math.min(data.length,offset+31_000);return{data:data.slice(offset,end),bytes:data.length,revision:'revision-1',nextOffset:end<data.length?end:null}};
async function fileCall(device,command,args={}){
 const path=args.path?.replace(/^\\/remote\\/[ab]\\//,'');log.push({device,command,args});
 if(command==='directory')return '/remote/'+device;
 if(command==='git_changes')return{files:[{path:'notes.txt',status:'M'}],branch:window.remoteQA.branch||'main'};
 if(command==='list_workspace_files')return Object.keys(files[device]).map(path=>({path,name:path,directory:false}));
 if(command==='search_workspace_files')return Object.keys(files[device]).filter(path=>path.includes(args.query)).map(path=>({path,name:path,directory:false}));
 if(command==='list_session_artifacts')return reply.artifacts.map(file=>({path:file.path,modified:now}));
 if(command==='file_preview_access')return{editable:true};
 if(command==='write_workspace_file'){files[device][path]=args.content;return{ok:true}}
 if(command==='read_preview_size')return(files[device][path]||binary[path]||'').length;
 if(command==='read_preview_page'){
  if((path===outside||path===outsideImage)&&args.artifactMessageId!=='assistant')throw Error('路径超出了已选择的工作区');
  if(window.remoteQA.failPath===path)throw Error('远程文件读取失败，请重试');
  if(args.text){
   if(files[device][path]===undefined)throw Error('文件不存在');
   return page(files[device][path],args.offset);
  }
  const value=binary[path]??unescape(encodeURIComponent(files[device][path]||''));
  const offset=args.offset||0,end=Math.min(value.length,offset+(args.maxBytes||144*1024));
  if(path==='large-fixture.webm'&&args.maxBytes){
   if(window.remoteQA.failLarge&&offset)throw Error('远程文件读取失败，请重试');
   await new Promise(resolve=>setTimeout(resolve,120));
  }
  return{data:btoa(value.slice(offset,end)),bytes:value.length,revision:'revision-1',nextOffset:end<value.length?end:null};
 }
 if(command==='git_file_original')return page(path==='notes.txt'?'device '+device+' original\\n':files[device][path]||'',args.offset);
 if(command==='portable_html')return page(files[device][path],args.offset);
 if(command==='attachment_page')return page(${JSON.stringify(image)},args.offset,false);
 if(command==='read_chat_attachment')return{data:${JSON.stringify(image)}};
 if(command==='read_preview_file')return files[device][path];
 if(command==='task_checkpoint_file')throw Error('本轮暂无检查点');
 throw Error('Unexpected file command '+command);
}
devices.requestToDevice=async(device,method,args={})=>{
 log.push({device,method,args});
 if(connections[device].status!=='connected')throw Error('设备已离线');
 if(method==='snapshot')return connections[device].snapshot;
 if(method==='mark_session_viewed'){
  const result=connections[device].snapshot.sessions.find(session=>session.id===args.sessionId)?.result;
  if(!result||result.id!==args.resultId)throw Error('会话结果已变化');
  window.remoteQA.setSession(device,{result:{...result,viewed:true}});
  return {ok:true};
 }
 if(method==='lumo_open')return{id:'manager',snapshot:{...connections[device].snapshot,selectedSessionId:'manager'}};
 if(method==='lumo_work_list')return{items:[{id:'qa-task',kind:'session',sessionId:'child',title:'核对远程项目 '+device,sourceRunId:'run',status:'succeeded',agentId:'codex'}]};
 if(method==='manage_queue'&&args.action==='read')return{text:'远程排队消息 '+device,revision:2,contentVersion:'current-body'};
 if(method==='manage_queue'&&args.action==='edit'){
  if(args.revision!==2||args.contentVersion!=='current-body')throw Error('任务已被更新，请重新打开后编辑');
  if(window.remoteQA.conflictQueueEdit)throw Error('任务正文已被更新，请核对最新内容后再编辑');
  return{ok:true};
 }
 if(method==='session_environment')return{sessionId:args.sessionId,project:{id:'project',name:'远程项目',directory:'/remote/'+device},executor:{id:'codex',name:'Codex',model:'默认'},run:{status:'idle',busy:false,token:'done'},permissionMode:'ask',authorized:true,checkedAt:now};
 if(method==='get_project_git')return{repository:true,branch:device==='a'?(window.remoteQA.branch||'main'):'device-b'};
 if(method==='agent_models')return{native:[{id:'gpt-6.2-sol',name:'GPT-6.2 Sol',isDefault:true,supportedReasoningEfforts:['low','medium','high','xhigh','ultra'].map(reasoningEffort=>({reasoningEffort}))}],profiles:[]};
 if(method==='set_session_agent') {
  const snapshot=connections[device].snapshot;
  return {...snapshot,sessions:snapshot.sessions.map(session=>session.id===args.sessionId?{...session,reasoningEffort:args.reasoningEffort||undefined}:session)};
 }
 if(method==='composer_catalog')return{mentions:[],commands:[]};
 if (method === 'session_index') {
  await new Promise((resolve, reject) => {
   window.remoteQA.finishIndex = (error) => {
    delete window.remoteQA.finishIndex;
    if (error) reject(Error(error));
    else resolve();
   };
  });
  const name = indexRevision ? remoteSession.name + ' · 同步 ' + indexRevision : remoteSession.name;
  const items = [{ ...remoteSession, name, messages: undefined }, ...history];
  return {items, version: String(++indexRevision), nextCursor: null, total: items.length};
 }
 if(method==='desktop_workspace')return fileCall(device,args.command,args.args);
 if(method==='get_message_image')return{...page(${JSON.stringify(image)},args.offset,false),mime:'image/png',width:640,height:360};
 if(method==='get_message')return{text:args.blockId?'完整远程执行记录':user.blocks[0].text,revision:'1',nextOffset:null};
 if(method==='send_message')return{ok:true};
 if(method==='fork_session')return{id:'same-session',snapshot:connections[device].snapshot};
 if(method==='remove_message')return{ok:true};
 if(method==='model_options')return{native:[],profiles:[]};
 if (method === 'task_inbox_list') {
  const task = reviews[device];
  const items = task ? [structuredClone(task)] : [];
  return {items, total: items.length, hasMore: false, counts: {pending: 0, started: items.length, dismissed: 0}};
 }
 if (method === 'task_inbox_get' && reviews[device]?.id === args.id) return structuredClone(reviews[device]);
 if (method === 'task_inbox_action') {
  const task = reviews[device];
  const request = args.request;
  if (request.action !== 'accept' || request.id !== task?.id || request.runId !== task.runId ||
      request.revision !== task.revision || task.stage !== 'review')
    throw Error('远程任务或执行轮次已变更。');
  task.stage = 'done';
  task.revision++;
  task.reviews.push({id: 'receipt', verdict: 'accept', note: '', runId: task.runId, at: Date.now()});
  return structuredClone(task);
 }
 throw Error('Unexpected remote method '+method);
};
const microphoneCalls=[];
window.remoteQA={log,files,connections,binary,microphoneCalls,failPath:'',useComputerDrafts,prepareReview,loadIndex:()=>refreshComputerIndex('a',true),invoke:async(command,args)=>{
 if(command.startsWith('voice_')){microphoneCalls.push({command,args});return;}
 if(command==='session_directory')return'/local';
 if(command==='agent_commands'||command==='list_workflows'||command==='agent_history_status')return[];
 if(command==='task_inbox_list')return{items:[],total:0,hasMore:false,counts:{pending:0,started:0,dismissed:0}};
 if(['read_preview_page','read_preview_file','git_file_original','read_preview_size','file_preview_access','git_changes','list_workspace_files','search_workspace_files','list_session_artifacts','write_workspace_file','read_chat_attachment'].includes(command))return fileCall('local',command,args);
 return null;
},switch:device=>{if(device==='local'){leaveComputerSession();useHub.getState().update({activeSession:'local-session',activeWorkspace:'local-project'})}else openComputerSession(device,'same-session')},open:(path,diff=false)=>{const active=useComputerWorkspace.getState().active;openArtifact(path,diff,active?computerObjectId(active.deviceId,active.sessionId):'local-session','user',undefined,'assistant')},offline:device=>{connections[device]={...connections[device],status:'offline'};for(const fn of listeners)fn()},restore:device=>{connections[device]={...connections[device],status:'connected'};for(const fn of listeners)fn()}};
window.remoteQA.setSession=(device, patch)=>{
 const current=connections[device].snapshot;
 devices.updateSnapshotFor(device,{...current,sessions:current.sessions.map(session=>session.id===remoteSession.id?{...session,...patch}:session)});
};
window.remoteQA.closeShortcutState=()=>({
 active:useComputerWorkspace.getState().active?.deviceId,
 local:useHub.getState().activeSession,
 tab:useToolDock.getState().activeId,
 tabs:useToolDock.getState().tabs.map(tab=>tab.id),
 dirty:useToolDock.getState().tabs.some(tab=>tab.id===useToolDock.getState().activeId&&tab.files?.some(file=>file.dirty)),
 tool:useHub.getState().tool,
});
window.remoteQA.closeShortcutPage=page=>useHub.getState().update({page});
window.remoteQA.openRecordedTask=()=>{
 const openedAt = log.length;
 const result = {id:'recorded-task-result',kind:'completed',at:Date.now()};
 reviews.a = {...reviews.a,recordedStage:'done',stage:'done'};
 window.remoteQA.setSession('a',{status:'completed',result});
 useComputerWorkspace.setState(state=>({scopes:{...state.scopes,tasks:'a'}}));
 useHub.getState().update({page:'inbox',inboxTargetId:computerObjectId('a','same-task')});
 return openedAt;
};
window.remoteQA.closeShortcutTabs=()=>{
 const dock=useToolDock.getState();
 const a=computerObjectId('a','same-session');
 const b=computerObjectId('b','same-session');
 dock.activateContext(a);
 const other=dock.open('browser',{sessionId:b});
 const fallback=dock.open('browser',{sessionId:a});
 const selected=dock.open('files',{sessionId:a,cwd:'/remote/a',activeFileId:'unsaved-test',files:[{id:'unsaved-test',path:'notes.txt',view:'code'}]});
 useHub.getState().update({tool:'files'});
 return {other:other.id,fallback:fallback.id,selected:selected.id};
};
useHub.setState({ready:true,init:()=>new Promise(()=>{}),save:async()=>{},sessions:[{...remoteSession,id:'local-session',name:'本机正常会话',workspaceId:'local-project',messages:[{...user,attachments:[]},{...reply,blocks:[tool,{id:'answer',type:'text',text:md.replace('远程','本机')}]}]}],activeSession:'local-session',activeWorkspace:'local-project',workspaces:[{id:'local-project',name:'本机项目',path:'/local'}],detections:[{id:'codex',installed:true}],roles:[],resources:[],plugins:[],profiles:[],page:'workbench',tool:null,toolWidth:660,sidebarCollapsed:false});
const computers=['a','b'].map(id=>({id,name:id==='a'?'工作 Mac':'设备 B',computerId:'computer-'+id,authorized:true,status:'connected'}));
useComputerWorkspace.setState({computers,scopes:{sessions:'all',tasks:'local',schedules:'local'},indexes:{b:{items:[{...remoteSession,name:'设备 B 的会话',messages:undefined}],version:'1',updated:now,complete:true,loading:false,error:''}}});
createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
`;

const qaUrl = process.env.LUMO_REMOTE_CONVERSATION_QA_URL;
const vite = qaUrl
  ? { resolvedUrls: { local: [qaUrl] }, close: async () => {} }
  : await createServer({
      root: resolve("apps/desktop"),
      configFile: resolve("apps/desktop/vite.config.ts"),
      cacheDir: join(scratch, "vite-cache"),
      server: {
        host: "127.0.0.1",
        port: Number(process.env.LUMO_REMOTE_CONVERSATION_QA_PORT || 1498),
        strictPort: true,
        watch: null,
      },
      plugins: [
        {
          name: "remote-conversation-fixture",
          enforce: "pre",
          resolveId(id, importer) {
            if (
              id === "@tauri-apps/api/event" &&
              importer === resolve("apps/desktop/src/lib/voice.ts")
            )
              return "\0remote-voice-events";
          },
          load(id) {
            if (id === "\0remote-voice-events")
              return `export async function listen(name, handle) {
                const receiver = (event) => handle({payload:event.detail});
                window.addEventListener(name, receiver);
                return () => window.removeEventListener(name, receiver);
              }`;
          },
          transform(code, id) {
            if (id === resolve("apps/desktop/src/main.tsx")) return source;
            if (id === resolve("apps/desktop/src/lib/voice.ts"))
              return (
                code.replace("call, desktop, errorText, uid", "call, errorText, uid") +
                "\nconst desktop = true;\n"
              );
            if (id === resolve("apps/desktop/src/lib/bridge.ts"))
              return code
                .replace("export const desktop = isLumoDesktop();", "export const desktop = false;")
                .replace(
                  "  if (desktop) {",
                  "  if (window.remoteQA) return window.remoteQA.invoke(command,args);\n  if (desktop) {",
                );
          },
        },
      ],
    });
await vite.listen?.();
console.log("REMOTE_CONVERSATION_QA_URL " + vite.resolvedUrls.local[0]);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1580, height: 1020 },
    recordVideo: { dir: scratch, size: { width: 1580, height: 1020 } },
  });
  const page = await context.newPage(),
    checks = [],
    errors = [];
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => errors.push(error.message));
  let passed = false;
  try {
    await context.addInitScript(() => {
      if (window === window.top)
        localStorage.setItem("lumo.voice", JSON.stringify({ background: true, language: "en-US" }));
    });
    await page.goto(vite.resolvedUrls.local[0]);
    await page.locator(".message.assistant:visible .markdown table").waitFor();
    const emitVoice = (id, event) =>
      page.evaluate(
        ({ id, event }) =>
          window.dispatchEvent(new CustomEvent("voice-event", { detail: { id, ...event } })),
        { id, event },
      );
    const startRecording = async (scope) => {
      await scope.getByRole("button", { name: "语音输入", exact: true }).click();
      await scope.getByRole("button", { name: "结束语音输入", exact: true }).waitFor();
      return page.evaluate(
        () =>
          window.remoteQA.microphoneCalls.findLast(({ command }) => command === "voice_start").args
            .id,
      );
    };
    await page.keyboard.press("ControlOrMeta+Shift+Space");
    assert.deepEqual(await page.evaluate(() => window.remoteQA.microphoneCalls), []);
    const local = page.locator(".conversation:visible").first();
    const localDraft = local.getByRole("textbox").last();
    const localRecording = await startRecording(local);
    await emitVoice(localRecording, { kind: "ready" });
    await emitVoice(localRecording, { kind: "partial", text: "本地合成转写" });
    await localDraft.getByText("本地合成转写", { exact: true }).waitFor();
    await local.getByRole("button", { name: "结束语音输入", exact: true }).click();
    await emitVoice(localRecording, { kind: "final", text: "本地合成转写完成" });
    await localDraft.getByText("本地合成转写完成", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => window.remoteQA.microphoneCalls[0].args.language),
      "en-US",
    );
    checks.push(
      "legacy shortcut setting has no effect, and local dictation retains the saved language",
    );
    await page.screenshot({ path: join(output, "01-local.png") });
    await page.evaluate(() => {
      window.remoteQA.setSession("a", {
        status: "completed",
        result: { id: "remote-result-a", kind: "completed", at: Date.now() },
      });
      window.remoteQA.switch("a");
    });
    const conversation = page.locator(".computer-remote-conversation");
    await conversation.locator(".execution-summary").waitFor();
    await page.waitForFunction(() =>
      window.remoteQA.connections.a.snapshot.sessions.some(
        (session) => session.result?.id === "remote-result-a" && session.result.viewed,
      ),
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.remoteQA.log.filter(({ method }) => method === "mark_session_viewed"),
      ),
      [
        {
          device: "a",
          method: "mark_session_viewed",
          args: { sessionId: "same-session", resultId: "remote-result-a" },
        },
      ],
    );
    checks.push("opening a remote desktop conversation acknowledges only that computer's result");
    assert.equal(await conversation.locator(".tool-call").count(), 0);
    const artifacts = conversation.getByRole("region", { name: "交付产物" });
    const cards = artifacts.locator(".message-artifact-card");
    assert.equal(await cards.count(), 3);
    const expand = artifacts.getByRole("button", { name: "再显示 3 个产物", exact: true });
    assert.equal(await expand.getAttribute("aria-expanded"), "false");
    await expand.click();
    const collapse = artifacts.getByRole("button", { name: "收起产物", exact: true });
    assert.equal(await collapse.getAttribute("aria-expanded"), "true");
    assert.equal(await cards.count(), 6);
    await collapse.click();
    assert.equal(await cards.count(), 3);
    await conversation.locator(".process-toggle").click();
    await conversation.getByLabel("执行过程").waitFor();
    await page.screenshot({ path: join(output, "02-remote-desktop.png") });
    checks.push(
      "remote messages use the shared desktop execution summary, Markdown table and collapsible artifact cards",
    );

    const projectBranch = conversation.locator(".context-bar .project-git-branch");
    await projectBranch.getByText("main", { exact: true }).waitFor();
    await page.waitForFunction(() =>
      window.remoteQA.log.some(
        ({ device, method, args }) =>
          device === "a" &&
          method === "get_project_git" &&
          args.sessionId === "same-session" &&
          args.branchOnly,
      ),
    );
    await page.evaluate(() =>
      window.remoteQA.setSession("a", {
        status: "thinking",
        busy: true,
        nativeModel: "gpt-6.2-sol",
        reasoningEffort: "ultra",
      }),
    );
    const depth = conversation.getByRole("button", { name: "选择思考深度" });
    await depth.getByText("Ultra", { exact: true }).waitFor();
    assert.equal(await depth.isEnabled(), true, "Ultra menu must open during an active run");
    await depth.click();
    const slider = page.getByRole("slider", { name: "思考深度" });
    await slider.waitFor();
    await page.screenshot({ path: join(output, "remote-branch-ultra.png") });
    await slider.press("ArrowLeft");
    await depth.getByText("极高", { exact: false }).waitFor();
    await page.waitForFunction(() =>
      window.remoteQA.log.some(
        ({ device, method, args }) =>
          device === "a" &&
          method === "set_session_agent" &&
          args.sessionId === "same-session" &&
          args.nativeModel === "gpt-6.2-sol" &&
          args.reasoningEffort === "xhigh",
      ),
    );
    assert.equal(await conversation.getByRole("button", { name: "停止执行" }).count(), 1);
    await page.evaluate(() =>
      window.remoteQA.setSession("a", {
        status: "idle",
        busy: false,
        nativeModel: undefined,
        reasoningEffort: undefined,
      }),
    );
    checks.push("remote composer shows its branch and can switch out of Ultra during execution");

    const sidebar = page.locator(".sidebar");
    const list = sidebar.locator(".chat-list");
    const status = sidebar.locator(".computer-index-status");
    const remoteProject = sidebar.getByRole("region", { name: "远程项目 · 工作 Mac 的会话" });
    const waitForIndexRequest = () => page.waitForFunction(() => !!window.remoteQA.finishIndex);
    const finishIndex = (error) =>
      page.evaluate((error) => window.remoteQA.finishIndex(error), error);
    const sidebarLayout = () =>
      list.evaluate(async (node) => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return {
          top: node.getBoundingClientRect().top,
          height: node.clientHeight,
          scrollTop: node.scrollTop,
          notice: node.closest(".sidebar").querySelector(".computer-index-status")?.textContent,
        };
      });
    await page.evaluate(() => {
      void window.remoteQA.loadIndex();
    });
    await waitForIndexRequest();
    await status.getByText("正在读取 工作 Mac 的会话列表…", { exact: true }).waitFor();
    await finishIndex();
    await status.waitFor({ state: "detached" });
    await remoteProject.getByRole("button", { name: "展开显示" }).click();
    await remoteProject.getByText("远程历史 44", { exact: true }).waitFor();
    await list.evaluate((node) => (node.scrollTop = 360));
    const beforeRefresh = await sidebarLayout();
    assert.equal(beforeRefresh.scrollTop, 360);

    const sendAndWaitForIndex = async (text) => {
      await conversation.getByRole("textbox", { name: /^发给 .+ 的消息$/ }).fill(text);
      await conversation.getByRole("button", { name: "发送任务", exact: true }).click();
      await waitForIndexRequest();
    };
    await sendAndWaitForIndex("验证远程发送后的静默刷新");
    assert.deepEqual(await sidebarLayout(), beforeRefresh, "sending must not move the sidebar");
    await remoteProject.getByText("远程桌面会话", { exact: true }).waitFor();
    await finishIndex();
    await remoteProject.getByText("远程桌面会话 · 同步 1", { exact: true }).waitFor();
    assert.deepEqual(
      await sidebarLayout(),
      beforeRefresh,
      "updated rows must keep scroll position",
    );
    checks.push("first remote index shows loading, while sending updates cached rows in place");

    await sendAndWaitForIndex("验证会话索引读取失败后可以重试");
    await finishIndex("验收用会话索引读取失败");
    await status.filter({ hasText: "验收用会话索引读取失败" }).waitFor();
    await remoteProject.getByText("远程桌面会话 · 同步 1", { exact: true }).waitFor();
    await status.getByRole("button", { name: "重新读取" }).click();
    await waitForIndexRequest();
    await status.waitFor({ state: "detached" });
    await finishIndex();
    await remoteProject.getByText("远程桌面会话 · 同步 2", { exact: true }).waitFor();
    checks.push("a failed refresh retains cached rows and offers a working retry");

    await conversation
      .locator(".message-artifact-card")
      .filter({ hasText: "report.md" })
      .click({ button: "right" });
    const fileMenu = page.getByRole("menu", { name: "消息右键菜单" });
    await fileMenu.getByRole("menuitem", { name: "在文件查看器中预览" }).waitFor();
    assert.equal(await fileMenu.getByRole("menuitem", { name: /文件夹中|终端中/ }).count(), 0);
    await fileMenu.getByRole("menuitem", { name: "在文件查看器中预览" }).click();
    const tools = page.locator(".app-tools:not([hidden])");
    await tools
      .locator(".artifact-markdown")
      .getByRole("heading", { name: "远程会话验收报告" })
      .waitFor();
    assert.equal(await page.locator(".task-inbox-artifact-modal").count(), 0);
    await page.screenshot({ path: join(output, "03-right-preview.png") });
    checks.push("remote artifact menu opens the owning computer's file and omits local actions");
    await conversation.locator(".message-artifact-card").filter({ hasText: "验收报告.md" }).click();
    await tools.getByRole("heading", { name: "工作区外的远程交付", exact: true }).waitFor();
    await page.screenshot({ path: join(output, "remote-artifact-outside-workspace.png") });
    checks.push(
      "the file viewer sends the owning message ID when opening a delivery outside the workspace",
    );
    await conversation.locator(".message-artifact-card").filter({ hasText: "report.md" }).click();
    await tools.getByRole("heading", { name: "远程会话验收报告", exact: true }).waitFor();
    await tools.getByRole("button", { name: "代码", exact: true }).click();
    await tools.locator(".monaco-editor").first().waitFor();
    await tools.getByRole("button", { name: "预览", exact: true }).click();
    await tools.locator(".artifact-markdown").waitFor();
    await tools.locator(".artifact-markdown").getByRole("link", { name: "图像" }).click();
    await tools.locator(".artifact-image-stage > img").waitFor();
    await page.waitForFunction(
      () => document.querySelector(".app-tools .artifact-image-stage > img")?.naturalWidth === 640,
    );
    await page.screenshot({ path: join(output, "04-image-preview.png") });
    checks.push("code/preview tabs and Markdown file links share the same remote file owner");
    await tools.getByRole("button", { name: "全屏查看图片", exact: true }).click();
    const gallery = page.getByRole("dialog");
    await gallery.getByRole("button", { name: "上一张图片" }).click();
    await gallery.getByRole("img", { name: "验收图像.png" }).waitFor();
    await gallery.getByRole("img", { name: "验收图像.png" }).evaluate((img) => img.decode());
    checks.push("the remote image gallery reads outside deliveries from their owning message");
    await gallery.getByRole("button", { name: "关闭图片预览" }).click();
    await gallery.waitFor({ state: "hidden" });
    await conversation.getByRole("button", { name: "预览附件 input.png" }).click();
    await gallery.locator("img").last().waitFor();
    await page.screenshot({ path: join(output, "05-attachment-image.png") });
    await gallery.getByRole("button", { name: "关闭图片预览" }).click();
    await gallery.waitFor({ state: "hidden" });
    await page.evaluate(() => window.remoteQA.open("preview.html"));
    await tools.locator(".artifact-html").waitFor();
    await tools
      .frameLocator(".artifact-html")
      .getByRole("heading", { name: "远程 HTML 预览正常" })
      .waitFor();
    await page.screenshot({ path: join(output, "06-html-preview.png") });
    checks.push("attachments reuse the desktop image dialog; HTML reuses the right HTML viewer");
    await page.evaluate(() => window.remoteQA.open("slides.pptx"));
    await tools
      .locator(".office-preview.pptx")
      .getByText("Lumo artifact preview", { exact: true })
      .waitFor({ timeout: 30_000 });
    await page.screenshot({ path: join(output, "07-pptx-preview.png") });
    checks.push("remote PowerPoint uses the standard Office renderer");
    await page.evaluate(async () => {
      // Record an animated canvas without audio and append an EBML Void to make it multi-page.
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const drawing = canvas.getContext("2d");
      const stream = canvas.captureStream(30);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
      const chunks = [];
      const stopped = new Promise((resolve) => (recorder.onstop = resolve));
      recorder.ondataavailable = (event) => chunks.push(event.data);
      recorder.start();
      for (let frame = 0; frame < 12; frame++) {
        drawing.fillStyle = frame % 2 ? "#235659" : "#469495";
        drawing.fillRect(0, 0, canvas.width, canvas.height);
        await new Promise((resolve) => setTimeout(resolve, 35));
      }
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      const buffer = new Uint8Array(await new Blob(chunks).arrayBuffer());
      const padding = 12 * 1024 * 1024;
      window.remoteQA.binary["large-fixture.webm"] =
        Array.from(buffer, (byte) => String.fromCharCode(byte)).join("") +
        String.fromCharCode(0xec, 0x10, padding >> 16, 0, 0) +
        "\0".repeat(padding);
      window.remoteQA.failLarge = true;
      window.remoteQA.open("large-fixture.webm");
    });
    const progress = tools.getByRole("progressbar", { name: "远程文件加载进度" });
    await tools.getByText("无法预览此文件", { exact: true }).waitFor();
    await page.evaluate(() => (window.remoteQA.failLarge = false));
    await tools.getByRole("button", { name: "重新加载", exact: true }).click();
    await progress.waitFor();
    await page.waitForFunction(() => {
      const element = document.querySelector(".app-tools .remote-preview-progress progress");
      return element?.value > 0 && element.value < element.max;
    });
    await page.screenshot({ path: join(output, "07b-large-video-progress.png") });
    await page.waitForFunction(
      () => document.querySelector(".app-tools video")?.videoWidth === 320,
    );
    await progress.waitFor({ state: "detached" });
    const probe = await page.evaluate(
      () =>
        window.remoteQA.log.find(
          ({ args }) =>
            args.command === "read_preview_page" && args.args.path === "large-fixture.webm",
        ).args.args,
    );
    assert.equal(probe.maxBytes, 1, "a revision check must not download the entire first page");
    checks.push(
      "multi-page remote video reports byte progress, retries a failed read, and loads video metadata",
    );
    await page.evaluate(() => window.remoteQA.open("notes.txt", true));
    await tools.locator(".monaco-diff-editor .line-delete").first().waitFor();
    await page.screenshot({ path: join(output, "08-diff.png") });
    checks.push("remote changes use the desktop side-by-side diff editor");
    const statusBar = tools.locator('.workspace-git-status[aria-label="文件查看器状态栏"]:visible');
    await statusBar.getByText("main", { exact: true }).waitFor();
    await page.evaluate(() => window.remoteQA.offline("a"));
    await conversation
      .getByText(/暂时无法连接/)
      .first()
      .waitFor();
    await page.evaluate(() => {
      window.remoteQA.branch = "after-reconnect";
      window.remoteQA.restore("a");
    });
    await statusBar.getByText("after-reconnect", { exact: true }).waitFor({ timeout: 4000 });
    await projectBranch.getByText("after-reconnect", { exact: true }).waitFor();
    checks.push("reconnecting refreshes the visible remote branch without reopening the editor");
    await tools.getByRole("button", { name: "代码", exact: true }).click();
    const editor = tools.locator(".workspace-file-editor:not([hidden]) .monaco-editor").last();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("saved on remote A");
    await tools.getByRole("button", { name: "保存文件", exact: true }).click();
    assert.equal(
      await page.evaluate(() => window.remoteQA.files.a["notes.txt"]),
      "saved on remote A",
    );
    assert.equal(
      await page.evaluate(() => window.remoteQA.files.local["notes.txt"]),
      "local content",
    );
    checks.push(
      "editing and saving through the shared editor changes only the selected remote file",
    );
    await conversation.getByRole("button", { name: "编辑", exact: true }).click();
    const messageEditor = conversation.getByRole("textbox", { name: "编辑消息内容" });
    await messageEditor.click();
    await messageEditor.press("ControlOrMeta+A");
    await page.keyboard.insertText("编辑后的远程消息");
    await conversation.getByRole("button", { name: "保存并重新发送", exact: true }).click();
    await page.waitForFunction(() =>
      window.remoteQA.log.some(
        (row) =>
          row.device === "a" &&
          row.method === "send_message" &&
          row.args.edit &&
          row.args.text === "编辑后的远程消息",
      ),
    );
    checks.push("the desktop inline message editor resends to the owning remote session");
    for (let round = 0; round < 3; round++) {
      await page.evaluate(() => window.remoteQA.switch("b"));
      await conversation.locator(".execution-summary").waitFor();
      await projectBranch.getByText("device-b", { exact: true }).waitFor();
      await page.evaluate(() => window.remoteQA.open("report.md"));
      await tools.getByRole("heading", { name: "设备 B 的报告" }).waitFor();
      await page.evaluate(() => window.remoteQA.switch("local"));
      await page
        .locator(".conversation:not([hidden]) .message.assistant .markdown table")
        .waitFor();
      await page.evaluate(() => window.remoteQA.switch("a"));
      await conversation.locator(".markdown table").waitFor();
      await projectBranch.getByText("after-reconnect", { exact: true }).waitFor();
    }
    checks.push(
      "three local → A → B → local rounds retain formatting and isolate identical session/file IDs",
    );
    await page.evaluate(() => {
      window.remoteQA.offline("a");
      window.remoteQA.open("missing.md");
    });
    await tools.getByText("无法打开文件", { exact: true }).waitFor();
    await conversation
      .getByText(/暂时无法连接/)
      .first()
      .waitFor();
    await page.screenshot({ path: join(output, "09-offline.png") });
    assert.equal(
      (
        await page.evaluate(() =>
          window.remoteQA.log.filter(
            (row) => row.device === "local" && row.args?.path === "missing.md",
          ),
        )
      ).length,
      0,
    );
    checks.push("offline remote file reads show an error and never fall back to local files");
    await page.evaluate(() => {
      window.remoteQA.restore("a");
      window.remoteQA.switch("a");
    });
    const concierge = page.getByRole("button", { name: "Lumo 统一管家", exact: true });
    await page.evaluate(() => window.remoteQA.offline("a"));
    await concierge.locator("img.lumo-entry-icon").waitFor();
    const originalTheme = await page.evaluate(async () => {
      const { useTheme } = await import("/src/lib/theme.ts");
      return useTheme.getState().settings;
    });
    const setTheme = (settings) =>
      page.evaluate(async (patch) => {
        const { useTheme } = await import("/src/lib/theme.ts");
        useTheme.getState().set(patch);
      }, settings);
    const entryStyle = (entry) =>
      entry.evaluate((element) => {
        const computed = getComputedStyle(element);
        return {
          opacity: computed.opacity,
          color: computed.color,
          cursor: computed.cursor,
        };
      });
    const newChat = page.getByRole("button", { name: "新聊天", exact: true });
    for (const mode of ["light", "dark"]) {
      await setTheme({ mode });
      await concierge.hover();
      assert.deepEqual(await entryStyle(concierge), await entryStyle(newChat));
      assert.equal((await entryStyle(concierge)).opacity, "1");
    }
    await setTheme(originalTheme);
    await concierge.press("Enter");
    const manager = page.locator(".workbench > .computer-remote-conversation");
    const managerReply = manager.getByText("已由电脑 a 上的管家安排工作。", { exact: true });
    await managerReply.waitFor();
    await manager.getByRole("button", { name: "重新连接", exact: true }).waitFor();
    assert(await manager.getByRole("button", { name: "发送任务", exact: true }).isDisabled());

    const originalSnapshot = await page.evaluate(async () => {
      const { devices } = await import("/src/lib/devices.ts");
      const { snapshot } = window.remoteQA.connections.a;
      window.remoteQA.switch("a");
      devices.updateSnapshotFor("a", {
        ...snapshot,
        sessions: snapshot.sessions.filter((session) => session.kind !== "lumo"),
        capabilities: snapshot.capabilities.filter((capability) => capability !== "lumo"),
      });
      return snapshot;
    });
    await concierge.click();
    await page.getByText("工作 Mac 暂时无法连接，请恢复连接后重试。", { exact: true }).waitFor();
    await page.evaluate(() => window.remoteQA.restore("a"));
    await concierge.click();
    await page.getByText("请更新 工作 Mac 上的 Lumo", { exact: true }).waitFor();
    assert((await page.evaluate(() => window.remoteQA.closeShortcutState())).active === "a");
    assert.equal(
      await page.evaluate(() => window.remoteQA.log.some((row) => row.method === "lumo_open")),
      false,
    );
    await page.evaluate(async (snapshot) => {
      const { devices } = await import("/src/lib/devices.ts");
      devices.updateSnapshotFor("a", snapshot);
    }, originalSnapshot);
    assert(await concierge.isEnabled());
    checks.push(
      "the Assistant entry stays legible in both themes, opens cached history offline, and explains connection or version requirements",
    );
    await concierge.click();
    await managerReply.waitFor();
    assert.equal(await manager.getByText("</think:6124c78e>", { exact: false }).count(), 0);
    const queue = manager.locator(".composer-wrap .queue-tray");
    await queue.getByText("远程排队消息 a", { exact: true }).waitFor();
    const pluginQueueItem = queue.locator("article").filter({ hasText: "插件待处理事件" });
    await pluginQueueItem.waitFor();
    assert.equal(
      await pluginQueueItem.getByRole("button", { name: "编辑任务" }).isDisabled(),
      true,
    );
    assert.equal(
      await pluginQueueItem.getByRole("button", { name: "移除", exact: true }).isEnabled(),
      true,
    );
    checks.push("remote plugin queue events are read-only and can still be removed");
    await queue
      .locator("article")
      .filter({ hasText: "远程排队消息 a" })
      .getByRole("button", { name: "编辑任务", exact: true })
      .click();
    assert.equal(
      await page.getByRole("textbox", { name: "队列任务内容" }).inputValue(),
      "远程排队消息 a",
    );
    const queueEditor = page.getByRole("dialog", { name: "编辑队列任务" });
    const queueInput = queueEditor.getByRole("textbox", { name: "队列任务内容" });
    await queueInput.fill("编辑后的队列草稿");
    await page.evaluate(() => (window.remoteQA.conflictQueueEdit = true));
    await queueEditor.getByRole("button", { name: "保存修改", exact: true }).click();
    await queueEditor.getByText("任务正文已被更新，请核对最新内容后再编辑").waitFor();
    assert.equal(await queueInput.inputValue(), "编辑后的队列草稿");
    await page.evaluate(() => (window.remoteQA.conflictQueueEdit = false));
    await queueEditor.getByRole("button", { name: "保存修改", exact: true }).click();
    await queueEditor.waitFor({ state: "hidden" });
    checks.push(
      "remote queue edit uses the revision and content version from the host read and preserves the draft on conflict",
    );
    await manager
      .locator(".lumo-message-work")
      .getByRole("button", { name: /核对远程项目 a/ })
      .click();
    await page
      .locator(".side-chat")
      .getByText("执行电脑 a 的子任务已完成。", { exact: true })
      .waitFor();
    await page
      .locator(".lumo-message-close")
      .evaluateAll((buttons) => buttons.forEach((button) => button.click()));
    await page.screenshot({ path: join(output, "remote-concierge.png") });
    await page.evaluate(() => window.remoteQA.switch("b"));
    await concierge.click();
    await manager.getByText("已由电脑 b 上的管家安排工作。", { exact: true }).waitFor();
    assert.equal(await manager.getByText("远程排队消息 a", { exact: true }).count(), 0);
    const opened = await page.evaluate(() =>
      window.remoteQA.log.filter((row) => row.method === "lumo_open"),
    );
    assert.deepEqual(
      opened.map((row) => row.device),
      ["a", "b"],
    );
    checks.push(
      "remote concierge, delegated side-chat, thought tags, and composer queue stay bound to the selected computer",
    );
    const pairedComputers = await page.evaluate(async () => {
      const { useComputerWorkspace } = await import("/src/lib/computer-workspace.ts");
      const { computers } = useComputerWorkspace.getState();
      useComputerWorkspace.setState({ computers: [] });
      return computers;
    });
    await concierge.click();
    await page.getByRole("heading", { name: "交给 Lumo 来安排" }).waitFor();
    assert.equal(
      (await page.evaluate(() => window.remoteQA.closeShortcutState())).active,
      undefined,
    );
    await page.evaluate(async (computers) => {
      const { useComputerWorkspace } = await import("/src/lib/computer-workspace.ts");
      useComputerWorkspace.setState({ computers });
    }, pairedComputers);
    checks.push("a removed computer's open chat does not block the local Assistant entry");

    await page.evaluate(() => {
      window.remoteQA.prepareReview("a");
      window.remoteQA.prepareReview("b");
      window.remoteQA.switch("a");
    });
    const completion = conversation.getByRole("region", { name: "确认任务完成", exact: true });
    const confirm = completion.getByRole("button", { name: "确认完成", exact: true });
    await confirm.click();
    await conversation.getByText("任务已完成", { exact: true }).waitFor();
    await page.evaluate(() => window.remoteQA.switch("b"));
    await confirm.waitFor();
    assert.equal(await conversation.getByText("任务已完成", { exact: true }).count(), 0);
    const reviewActions = await page.evaluate(() =>
      window.remoteQA.log.filter((row) => row.method === "task_inbox_action"),
    );
    assert.equal(reviewActions.length, 1);
    assert.equal(reviewActions[0].device, "a");
    assert.equal(reviewActions[0].args.request.id, "same-task");
    assert.equal(reviewActions[0].args.request.runId, "run");
    assert.equal(reviewActions[0].args.request.revision, 1);
    await page.screenshot({ path: join(output, "remote-task-confirmation.png") });
    checks.push(
      "confirmation updates only the source computer even when task and session IDs match",
    );
    await page.evaluate(() => {
      window.remoteQA.switch("a");
      window.remoteQA.closeShortcutPage("settings");
    });
    const closeShortcut = () => page.keyboard.press("ControlOrMeta+KeyW");
    await closeShortcut();
    assert.equal(await page.evaluate(() => window.remoteQA.closeShortcutState().active), "a");
    await page.evaluate(() => window.remoteQA.switch("local"));
    await closeShortcut();
    assert.equal(
      await page.evaluate(() => window.remoteQA.closeShortcutState().local),
      "local-session",
    );
    await page.evaluate(() => {
      window.remoteQA.closeShortcutPage("workbench");
      window.remoteQA.switch("a");
    });
    await conversation.locator(".markdown table").waitFor();
    const tabs = await page.evaluate(() => window.remoteQA.closeShortcutTabs());
    const dirtyEditor = tools.locator(".workspace-file-editor:not([hidden]) .monaco-editor").last();
    await dirtyEditor.waitFor();
    await dirtyEditor.locator(".view-lines").click();
    await page.keyboard.insertText("unsaved test");
    await page.waitForFunction(() => window.remoteQA.closeShortcutState().dirty);
    page.once("dialog", (dialog) => void dialog.dismiss());
    await closeShortcut();
    assert.equal(
      await page.evaluate(() => window.remoteQA.closeShortcutState().tab),
      tabs.selected,
    );
    page.once("dialog", (dialog) => void dialog.accept());
    await closeShortcut();
    const closed = await page.evaluate(() => window.remoteQA.closeShortcutState());
    assert.equal(closed.tab, tabs.fallback);
    assert(!closed.tabs.includes(tabs.selected));
    assert(closed.tabs.includes(tabs.other));
    assert.equal(closed.active, "a");
    assert.equal(closed.tool, "browser");
    checks.push(
      "Closing only affects the visible conversation or tool, confirms unsaved files and leaves another computer's tab open",
    );
    const remoteDraft = conversation.getByRole("textbox", { name: "发给 工作 Mac 的消息" });
    await remoteDraft.fill("已有远程草稿");
    const recording = await startRecording(conversation);
    await emitVoice(recording, { kind: "ready" });
    await emitVoice(recording, { kind: "partial", text: "远程初稿" });
    await remoteDraft.getByText(/远程初稿/).waitFor();
    await emitVoice(recording, { kind: "partial", text: "远程转写修订" });
    await remoteDraft.getByText(/远程转写修订/).waitFor();
    await emitVoice(recording, {
      kind: "utterance",
      text: "远程转写修订 确认发送",
      utterance: "确认发送",
    });
    assert.equal(
      await page.evaluate(
        () =>
          window.remoteQA.log.filter(
            (entry) => entry.method === "send_message" && entry.args.text.includes("远程转写修订"),
          ).length,
      ),
      0,
    );
    const final = {
      kind: "final",
      text: "远程转写修订 确认发送",
      utterance: "确认发送",
      confirmed: true,
    };
    await emitVoice(recording, final);
    await emitVoice(recording, final);
    await page.waitForFunction(() =>
      window.remoteQA.log.some(
        (entry) =>
          entry.method === "send_message" && entry.args.text === "已有远程草稿\n远程转写修订",
      ),
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.remoteQA.log
          .filter(
            (entry) => entry.method === "send_message" && entry.args.text.includes("远程转写修订"),
          )
          .map(({ device, args }) => [device, args.sessionId, args.text]),
      ),
      [["a", "same-session", "已有远程草稿\n远程转写修订"]],
    );
    const previous = await startRecording(conversation);
    await emitVoice(previous, { kind: "ready" });
    await emitVoice(previous, { kind: "partial", text: "保留在电脑 A" });
    await remoteDraft.getByText(/保留在电脑 A/).waitFor();
    await page.evaluate(() => window.remoteQA.switch("b"));
    const otherDraft = conversation.getByRole("textbox", { name: "发给 设备 B 的消息" });
    await otherDraft.waitFor();
    await emitVoice(previous, { kind: "final", text: "迟到的转写" });
    assert(!(await otherDraft.innerText()).includes("迟到的转写"));
    await page.evaluate(() => window.remoteQA.switch("a"));
    await remoteDraft.getByText(/保留在电脑 A/).waitFor();
    await remoteDraft.fill("");
    const disconnected = await startRecording(conversation);
    await emitVoice(disconnected, { kind: "ready" });
    await emitVoice(disconnected, { kind: "partial", text: "断线前保留的文字" });
    await remoteDraft.getByText(/断线前保留的文字/).waitFor();
    await page.evaluate(() => window.remoteQA.offline("a"));
    await page.waitForFunction(
      (id) =>
        window.remoteQA.microphoneCalls.some(
          ({ command, args }) => command === "voice_stop" && args.id === id && args.cancel === true,
        ),
      disconnected,
    );
    await emitVoice(disconnected, { kind: "final", text: "断线后的迟到结果" });
    await page.evaluate(() => window.remoteQA.restore("a"));
    await remoteDraft.getByText(/断线前保留的文字/).waitFor();
    assert(!(await remoteDraft.innerText()).includes("断线后的迟到结果"));
    checks.push(
      "remote dictation revises the correct draft, sends a confirmed result once, and cancels after changing computers or disconnecting",
    );
    const openedAt = await page.evaluate(() => window.remoteQA.openRecordedTask());
    const task = page.getByRole("region", { name: "任务详情" });
    const taskConversation = task.locator(".computer-remote-conversation");
    await taskConversation.waitFor({ state: "attached" });
    await page.waitForFunction(
      (offset) =>
        window.remoteQA.log
          .slice(offset)
          .some(
            ({ device, method, args }) =>
              device === "a" && method === "snapshot" && args.sideSessionId === "same-session",
          ),
      openedAt,
    );
    assert.equal(await taskConversation.isVisible(), false);
    assert.equal(
      await page.evaluate(() =>
        window.remoteQA.log.some(
          ({ method, args }) =>
            method === "mark_session_viewed" && args.resultId === "recorded-task-result",
        ),
      ),
      false,
      "opening task details must leave the hidden session result unread",
    );
    await task.getByRole("button", { name: "查看会话", exact: true }).click();
    await taskConversation.locator(".markdown table").waitFor();
    await page.waitForFunction(() =>
      window.remoteQA.connections.a.snapshot.sessions.some(
        ({ result }) => result?.id === "recorded-task-result" && result.viewed,
      ),
    );
    checks.push("the remote task result stays unread until its conversation tab is visible");
    assert.deepEqual(errors, []);
    passed = true;
  } finally {
    if (!passed) await page.screenshot({ path: join(scratch, "failure.png") });
    await writeFile(
      join(output, "ui-results.json"),
      JSON.stringify(
        { passed, checks, errors, requests: await page.evaluate(() => window.remoteQA?.log) },
        null,
        2,
      ),
    );
    const video = page.video();
    await context.close();
    if (video) await video.saveAs(join(output, "remote-conversation.webm"));
    await browser.close();
    await vite.close();
  }
  console.log(JSON.stringify({ passed, checks, output }, null, 2));
}
