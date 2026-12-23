import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
const output = resolve(
  process.env.LUMO_EXECUTION_FLOAT_QA_BUILD || "work/deploy/execution-float-native",
);
// This identifier is exclusively an isolated automated test instance.
await rm(join(homedir(), ".lumo/instances/studio.lumo.qa.execution-float"), {
  recursive: true,
  force: true,
});
const visual = process.env.LUMO_QA_VISUAL === "1";
const overviewOnly = process.argv.includes("--overview-only");
const mirrorsOnly = process.argv.includes("--mirrors-only");
const productName = visual ? "Lumo Execution QA" : "Lumo";
const visualDuration = Math.min(
  300000,
  Math.max(55000, Number(process.env.LUMO_QA_VISUAL_MS) || 55000),
);
const temp = await mkdtemp(
  join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "lumo-execution-float-"),
);
const project = join(temp, "project");
const pluginFixture = join(temp, "mirror-plugin");
await mkdir(pluginFixture);
await writeFile(
  join(pluginFixture, "lumo.plugin.json"),
  JSON.stringify({
    id: "qa.design",
    name: "设计预览验收",
    version: "1.0.0",
    apiVersion: 1,
    permissions: [],
    panel: "panel.html",
    contributes: { tool: { id: "preview", label: "设计预览验收" } },
  }),
);
await writeFile(join(pluginFixture, "panel.html"), "<h1>设计内容镜像</h1>");
await mkdir(project);
await writeFile(join(project, "notes.md"), "# original\n");
for (const args of [
  ["init"],
  ["config", "user.name", "QA"],
  ["config", "user.email", "qa@example.test"],
  ["add", "."],
  ["commit", "-m", "baseline"],
])
  execFileSync("git", args, { cwd: project, stdio: "ignore" });
await writeFile(join(project, "notes.md"), "# revised\n\nupdated\n");
await mkdir(join(project, "assets"));
await writeFile(
  join(project, "assets/site.css"),
  '@import "./theme.css"; #preview-proof{color:rgb(12,34,56);background-image:url(/assets/pixel.svg)}',
);
await writeFile(join(project, "assets/theme.css"), "#preview-proof{padding:27px}");
await writeFile(
  join(project, "assets/pixel.svg"),
  '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="3"><rect width="3" height="3" fill="red"/></svg>',
);
await writeFile(join(project, "assets/value.js"), 'export const proof="MODULE_OK";');
await writeFile(
  join(project, "assets/site.js"),
  `import {proof} from '/assets/value.js';window.addEventListener('load',()=>{const style=getComputedStyle(document.querySelector('#preview-proof'));parent.postMessage({htmlPreviewProof:{color:style.color,padding:style.padding,background:style.backgroundImage,module:proof}},'*')});`,
);
await writeFile(
  join(project, "preview.html"),
  '<link rel="stylesheet" href="/assets/site.css"><h1 id="preview-proof">网页预览验收</h1><script type="module" src="./assets/site.js"></script>',
);
let pageClicks = 0,
  pageLoads = 0;
let viewportReport;
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/metrics") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ pageLoads, viewport: viewportReport }));
    return;
  }
  if (req.url === "/page") {
    pageLoads++;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      `<h1>实时网页</h1><input aria-label="保留内容"><output id="clock"></output><button onclick="this.textContent='误触网页按钮';fetch('/page-click',{method:'POST'})">页面按钮</button><script>const report=()=>fetch('/viewport',{method:'POST',body:JSON.stringify({width:innerWidth,height:innerHeight})});addEventListener('resize',report);report();setInterval(()=>document.querySelector("output").textContent=Date.now(),200)</script>`,
    );
    return;
  }
  let data = "";
  for await (const chunk of req) data += chunk;
  res.end("ok");
  if (req.url === "/page-click") pageClicks++;
  if (req.url === "/viewport") viewportReport = JSON.parse(data);
  if (req.url === "/visual-native-restore")
    setTimeout(async () => {
      const report = {
        nativeClickRestored: true,
        pageClicks,
        passed: pageClicks === 0,
        checkedAt: new Date().toISOString(),
      };
      await writeFile(
        "work/agent-install-research/execution-float-visual-result.json",
        JSON.stringify(report, null, 2),
      );
      console.log("NATIVE_MIRROR_CLICK", report);
    }, 500);
  if (req.url === "/progress") console.log("PROGRESS", data);
  else if (req.url === "/result") finish(JSON.parse(data));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
const command =
  quote(process.execPath) +
  " -e " +
  quote('let n=0;setInterval(()=>console.log("PTY_BACKGROUND_"+(++n)),200)');
const agent = {
  id: "codex",
  name: "隔离验收 Agent",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/terminal-peer.mjs")],
  protocol: "codex",
  env: {
    LUMO_QA_BACKGROUND_COMMAND: command,
    ...(process.env.LUMO_QA_COMPUTER === "1" ? { LUMO_QA_COMPUTER: "1" } : {}),
  },
  description: "Local fixture",
  color: "#777",
};
const pixels = new PNG({ width: 4, height: 3 });
pixels.data.fill(240);
const imageData = PNG.sync.write(pixels).toString("base64");
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent}from'./lib/store';import{createHostStream}from'./lib/host-stream';import{call}from'./lib/bridge';import{useToolDock}from'./lib/tool-dock';import{openLiveTerminal,openSources,useTerminals,restoreToolTab}from'./lib/tool-resources';import{listen}from'@tauri-apps/api/event';import{getCurrentWindow}from'@tauri-apps/api/window';import{LogicalSize}from'@tauri-apps/api/dpi';import{initializeTheme}from'./lib/theme';import{openArtifact}from'./lib/file-preview';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const wait=ms=>new Promise(r=>setTimeout(r,ms));const check=(v,m)=>{if(!v)throw Error(m)};
const until=async(fn,label)=>{for(let i=0;i<300;i++){if(await fn())return;await wait(40);}throw Error('等待超时：'+label)};
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const shown=element=>!!element&&element.getBoundingClientRect().width>0&&element.getBoundingClientRect().height>0&&getComputedStyle(element).display!=='none';
const chatGeometry=()=>['.messages','.composer-area .composer-wrap'].map(selector=>{
 const {x,width}=document.querySelector('.workbench > .conversation '+selector).getBoundingClientRect();
 return {x,width};
});
const checkChatGeometry=(before,label)=>{
 const after=chatGeometry();
 check(before.every(({x,width},index)=>Math.abs(x-after[index].x)<1&&Math.abs(width-after[index].width)<1),label);
};
const state=()=>useHub.getState();
(async()=>{try{
 let connected=true;
 const stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:error=>{throw error}});
 await listen('host-event',event=>{if(connected)stream.receive(event.payload)});
 await listen('browser-state',event=>{if(event.payload?.restore)void post('/visual-native-restore',{});});
 useHub.setState({ready:true,init:async()=>{},agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'隔离项目',path:${JSON.stringify(project)}}],sessions:[{id:'qa',name:'执行浮层验收',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'qa',activeWorkspace:'project',petEnabled:false,activityFloatEnabled:true,sidebarCollapsed:true,tool:null});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>shown(document.querySelector('.conversation')),'会话页面');
 await wait(200);check(!shown(document.querySelector('.execution-float')),'空会话错误展示执行概览');
 const float=()=>document.querySelector('.execution-float');
 const floatButton=()=>document.querySelector('[aria-label="执行概览浮窗"]');
 const toggleFloat=async(open,label)=>{
   floatButton().click();
   await until(()=>shown(float())===open&&floatButton().getAttribute('aria-pressed')===String(open),label);
 };
 const originalSession=state().sessions[0];
 await toggleFloat(true,'普通空会话手动打开浮窗');
 check(float().textContent.includes('暂无后台进程')&&float().textContent.includes('来源'),'普通空浮窗缺少概览内容');
 await toggleFloat(false,'普通空会话手动收起浮窗');
 state().update({activityFloatEnabled:true,sessions:[{...originalSession,kind:'lumo'}]});
 await until(()=>document.querySelector('.lumo-conversation'),'空管家会话');
 await toggleFloat(true,'空管家会话手动打开浮窗');
 check(float().textContent.includes('已安排的工作')&&float().textContent.includes('0 进行中'),'管家浮窗缺少派发空态');
 check(!document.querySelector('.lumo-concierge-trigger'),'展开浮窗时空管家会话显示了管家形象');
 await toggleFloat(false,'空管家会话手动收起浮窗');
 state().update({activityFloatEnabled:true,sessions:[{...originalSession,kind:'lumo',messages:[
   {id:'manager-reply',role:'assistant',name:'Lumo',time:1,status:'completed',blocks:[{id:'summary',type:'text',text:'已完成检查。'}]}
 ]}]});
 await until(()=>shown(float())&&floatButton().getAttribute('aria-pressed')==='true','管家已有消息时浮窗和按钮同步');
 await toggleFloat(false,'有消息的管家可手动收起浮窗');
 await toggleFloat(true,'有消息的管家可手动打开浮窗');
 await getCurrentWindow().setSize(new LogicalSize(780,580));
 await until(()=>!shown(float())&&floatButton().getAttribute('aria-pressed')==='false','窄窗口默认收起管家浮窗');
 state().update({activityFloatEnabled:false,sessions:[{...originalSession,kind:'lumo'}]});
 await until(()=>!document.querySelector('#message-manager-reply'),'切到空管家会话');
 await toggleFloat(true,'窄窗口也能手动打开管家空浮窗');
 check(state().activityFloatEnabled===false,'窄窗口修改了宽窗口偏好');
 await toggleFloat(false,'窄窗口也能收起管家空浮窗');
 if (${mirrorsOnly}) {
   state().update({activityFloatEnabled:true,sessions:[{...originalSession,status:'completed',messages:[
     {id:'find-native',role:'assistant',name:'Agent',time:Date.now(),status:'completed',blocks:[{id:'text',type:'text',text:'原生浮窗搜索验收词'}]}
   ]}]});
   await getCurrentWindow().setSize(new LogicalSize(1600,940));
   await until(()=>shown(float()),'展开原生执行概览');
   const browser=useToolDock.getState().open('browser',{url:${JSON.stringify(endpoint + "/page")},sessionId:'qa'});
   const metrics=()=>fetch(${JSON.stringify(endpoint)}+'/metrics').then(r=>r.json());
   const snapshot=()=>document.querySelector('.tool-mirror-card .browser-pixel-mirror');
   await until(async()=>snapshot()?.naturalWidth>0&&(await metrics()).viewport,'首次在浮窗打开网页');
   const firstMirror=await metrics();
   const floatingTop=()=>document.querySelector('.app-tools.is-floating').getBoundingClientRect().top;
   const overviewTop=()=>float().getBoundingClientRect().top-document.querySelector('.workbench').getBoundingClientRect().top;
   const beforeSearch={overview:overviewTop(),tool:floatingTop()};
   const openFind=()=>{
     const composer=document.querySelector('.workbench .tiptap');
     composer.focus();
     composer.dispatchEvent(new KeyboardEvent('keydown',{key:'f',code:'KeyF',metaKey:true,bubbles:true,cancelable:true}));
   };
   openFind();
   await until(()=>shown(document.querySelector('.conversation-find')),'原生会话查找');
   const search=document.querySelector('.conversation-find input');
   const bottom=document.querySelector('.conversation-find').getBoundingClientRect().bottom;
   check(float().getBoundingClientRect().top>=bottom&&floatingTop()>=bottom,'查找条与浮窗重叠');
   search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
   await until(()=>!document.querySelector('.conversation-find'),'关闭会话查找');
   check(Math.abs(overviewTop()-beforeSearch.overview)<1&&Math.abs(floatingTop()-beforeSearch.tool)<1,'关闭查找后浮窗没有复位');
   openFind();
   await until(()=>shown(document.querySelector('.conversation-find')),'再次打开会话查找');
   state().update({page:'settings'});
   await until(()=>!document.documentElement.hasAttribute('data-conversation-find'),'离开会话后清除浮窗偏移');
   state().update({page:'workbench'});
   await until(()=>shown(snapshot()),'回到会话后恢复原浮窗');
   restoreToolTab(browser);
   await until(()=>!document.querySelector('.app-tools.is-floating'),'第一次从浮窗停靠在右侧');
   await wait(600);
   const normal=await metrics();
   const pane=document.querySelector('.tool-pane:not([hidden]) .browser-surface').getBoundingClientRect();
   check(Math.abs(normal.viewport.width-pane.width)<2&&Math.abs(normal.viewport.height-pane.height)<2,'停靠视口未应用右侧布局');
   check(Math.abs(firstMirror.viewport.width-normal.viewport.width)<2&&Math.abs(firstMirror.viewport.height-normal.viewport.height)<2,'冷启动浮窗与停靠尺寸不一致：'+JSON.stringify({firstMirror,normal}));
   state().update({tool:null});
   await until(()=>snapshot()?.naturalWidth>0,'再次收起时保留网页画面');
   check((await metrics()).pageLoads===1,'浮窗或停靠重复加载网页');
   check(useToolDock.getState().activeId===browser.id,'浮窗切换后工具实例变化');
   const plugin=await call('install_plugin',{directory:${JSON.stringify(pluginFixture)}});
   state().update({plugins:[{...plugin,enabled:true}]});
   const pluginTab=useToolDock.getState().open('plugin',{pluginId:plugin.id,title:'设计预览验收',sessionId:'qa'});
   restoreToolTab(pluginTab);
   const pluginPane=()=>document.getElementById('pane-'+pluginTab.id);
   const pluginHost=()=>pluginPane()?.querySelector('[data-plugin-instance]');
   await until(()=>shown(pluginHost())&&!pluginPane().querySelector('.plugin-runtime-loading'),'停靠原生插件');
   const instance=pluginHost().dataset.pluginInstance;
   state().update({tool:null});
   await until(()=>pluginPane()?.matches('.tool-mirror-card')&&pluginPane().querySelector('.plugin-native-backdrop img')?.naturalWidth>0,'原生插件浮窗取到像素');
   restoreToolTab(pluginTab);
   await until(()=>!pluginPane()?.matches('.tool-mirror-card')&&!pluginPane()?.querySelector('.plugin-native-backdrop img'),'恢复停靠插件');
   check(pluginHost().dataset.pluginInstance===instance,'恢复插件后实例变化');
   stream.stop();
   await post('/result',{passed:true,engine:'actual macOS WebKit',firstMirror,normal,beforeSearch,clearsOffsetOnCloseAndNavigation:true,pluginMirror:true,retainsInstances:true});
   return;
 }
 if (${overviewOnly}) {
   stream.stop();
   await post('/result',{passed:true,engine:'actual macOS WebKit',emptyConversation:true,emptyConcierge:true,activeConcierge:true,compactEmptyConcierge:true,buttonStateMatchesPanel:true});
   return;
 }
 state().update({activityFloatEnabled:true,sessions:[originalSession]});
 await getCurrentWindow().setSize(new LogicalSize(1600,940));
 state().update({sessions:state().sessions.map(s=>({...s,messages:[{id:'draft-source',role:'user',name:'你',time:1,blocks:[],attachments:[{id:'draft',name:'draft.png',mime:'image/png',path:'/draft',size:1}]}]}))});
 await wait(120);check(!shown(document.querySelector('.execution-float')),'只有来源错误展示执行概览');
 state().update({sessions:state().sessions.map(s=>({...s,status:'thinking',messages:[{id:'first-run',role:'assistant',name:'Agent',runId:'fixture',time:1,status:'thinking',blocks:[{id:'busy-tool',type:'tool',text:'pnpm test',status:'running'}],fileChanges:[{path:'notes.md',status:'M',additions:3,deletions:1}]}]}))});
 await until(()=>shown(document.querySelector('.execution-float')),'开始执行后显示概览');
 check(!document.querySelector('.execution-output-section'),'执行过程仍显示在概览中');
 check(!document.querySelector('.message-changes')&&!document.querySelector('.composer-changes-summary'),'执行过程中提前展示变更清单');
 state().update({sessions:state().sessions.map(s=>({...s,status:'idle',messages:s.messages.map(m=>({...m,status:'completed'}))}))});
 state().update({sessions:state().sessions.map(s=>({...s,messages:s.messages.map(m=>({...m,blocks:[],fileChanges:undefined}))}))});await until(()=>!!document.querySelector('.execution-empty-action'),'清空测试变更');
 const initialChat=chatGeometry();
 document.querySelector('[aria-label="执行概览浮窗"]').click();await wait(120);
 check(!shown(document.querySelector('.execution-float')),'顶部开关未隐藏执行概览');
 checkChatGeometry(initialChat,'浮窗收起时改变了消息或输入框的位置与宽度');
 document.querySelector('[aria-label="执行概览浮窗"]').click();
 document.querySelector('.execution-empty-action').click();await until(()=>document.querySelector('.tiptap')?.textContent.includes('创建一个文档'),'创建文档填入会话');
 window.dispatchEvent(new CustomEvent('lumo:compose',{detail:''}));
 const attachment=await call('import_attachment',{name:'source.png',data:${JSON.stringify(imageData)}});
 // Exercise the registered host queue API against the isolated native database.
 const queued={id:'native-queue',role:'user',name:'你',time:Date.now(),blocks:[{id:'qtext',type:'text',text:'排队任务'}],attachments:[attachment],mentionIds:['directory:/qa'],contextIds:['rule-qa']};
 const entry=await call('host_queue_enqueue',{commandId:'queue-add-native',sessionId:'qa',message:queued});
 check(entry.status==='queued'&&entry.revision===0,'原生入队回执错误');
 const duplicate=await call('host_queue_enqueue',{commandId:'queue-add-native',sessionId:'qa',message:queued});check(duplicate.ordinal===entry.ordinal,'IPC 重试重复入队');
 const edited=await call('host_queue_edit',{commandId:'queue-edit-native',sessionId:'qa',messageId:queued.id,revision:0,text:'修改后的任务'});
 check(edited.message.attachments[0].id===attachment.id&&edited.message.contextIds[0]==='rule-qa','编辑丢失附件或规则');
 let rejected=false;try{await call('host_queue_remove',{commandId:'queue-remove-stale',sessionId:'qa',messageId:queued.id,revision:0});}catch{rejected=true;}check(rejected,'原生队列未拒绝过期修订');
 await call('host_queue_remove',{commandId:'queue-remove-native',sessionId:'qa',messageId:queued.id,revision:1});
 check((await call('host_queue_list')).length===0,'原生队列移除没有持久化');
 check((await call('host_command_receipt',{commandId:'queue-remove-native'})).status==='succeeded','队列缺少持久命令回执');
 const queueEntries=[];
 for(const id of ['one','two','three'])queueEntries.push(await call('host_queue_enqueue',{commandId:'queue-'+id,sessionId:'qa',message:{...queued,id}}));
 const reordered=await call('host_queue_reorder',{commandId:'queue-reorder',sessionId:'qa',order:[queueEntries[2],queueEntries[0],queueEntries[1]].map(e=>({messageId:e.messageId,revision:e.revision}))});
 check(reordered.map(e=>e.messageId).join(',')==='three,one,two','真实宿主队列未调整顺序');
 for(const e of reordered)await call('host_queue_remove',{commandId:'queue-clean-'+e.messageId,sessionId:'qa',messageId:e.messageId,revision:e.revision});

 state().update({sessions:state().sessions.map(s=>({...s,messages:[{id:'user-file',role:'user',name:'你',time:Date.now(),blocks:[{id:'u',type:'text',text:'查看来源'}],attachments:[attachment]},{id:'change',role:'assistant',name:'Agent',time:Date.now(),status:'completed',blocks:[],fileChanges:[{path:'notes.md',status:'M',additions:3,deletions:1}]}]}))});
 await until(()=>document.querySelector('.execution-float')?.textContent.includes('source.png'),'来源列表');
 document.querySelector('.execution-float [title="source.png"]').click();
 await until(()=>{
   const image=document.querySelector('.source-viewer .artifact-image-stage img[src^="http://127.0.0.1:"]');
   return shown(image)&&image.naturalWidth===4&&getComputedStyle(image).visibility==='visible';
 },'原生预览服务读取来源原图');
 state().update({tool:null});await wait(150);
 document.querySelector('.composer-changes-summary').click();await until(()=>document.querySelector('.monaco-diff-editor .line-delete'),'文件变更定位');
 state().update({tool:null});
 let htmlProof;const htmlListener=e=>{if(e.source===document.querySelector('iframe.artifact-html')?.contentWindow&&e.data?.htmlPreviewProof)htmlProof=e.data.htmlPreviewProof;};window.addEventListener('message',htmlListener);
 openArtifact('preview.html');
 const htmlPreviewButton=()=>[...document.querySelectorAll('.tool-pane:not([hidden]) .workspace-file-header button')].find(button=>button.textContent.trim()==='预览');
 await until(htmlPreviewButton,'HTML 文件预览入口');
 if(!document.querySelector('iframe.artifact-html'))htmlPreviewButton().click();
 await until(()=>!!htmlProof,'真实 HTML 样式与模块加载');
 check(htmlProof.color==='rgb(12, 34, 56)'&&htmlProof.padding==='27px'&&htmlProof.module==='MODULE_OK','本地 HTML CSS/模块未生效：'+JSON.stringify(htmlProof));
 check(htmlProof.background.includes('/assets/pixel.svg'),'CSS 图片路径丢失');
 const previewUrl=document.querySelector('iframe.artifact-html').src;check(previewUrl.startsWith('http://127.0.0.1:'),'预览没有使用隔离资源服务');
 window.removeEventListener('message',htmlListener);state().update({tool:null});
 // Simulate a disconnected live event transport. The exact same projection
 // must finish the real CLI/MCP task using durable replay, without text repeats.
 connected=false;stream.startPolling(100);
 await state().send('启动真实后台进程');connected=true;
 check(state().sessions[0].messages.some(m=>m.blocks.some(b=>b.text.includes('BACKGROUND_OK'))),'Agent MCP 启动真实后台终端失败');
 check(state().sessions[0].messages.flatMap(m=>m.blocks).filter(b=>b.text.includes('BACKGROUND_OK')).length===1,'恢复时重复追加执行输出');
 await until(()=>useTerminals.getState().items.some(t=>t.running),'后台进程列表');
 const process=useTerminals.getState().items.find(t=>t.running);openLiveTerminal(process);state().update({tool:null});await until(()=>document.querySelector('.tool-mirror-card .xterm'),'终端镜像');
 const first=await call('terminal_open',{cwd:${JSON.stringify(project)},id:process.id,sessionId:'qa'});await wait(500);const second=await call('terminal_open',{cwd:${JSON.stringify(project)},id:process.id,sessionId:'qa'});check(second.end>first.end,'结束 Agent 后后台进程未持续输出');
 const tabCount=useToolDock.getState().tabs.length;
 document.querySelector('[aria-label="执行概览浮窗"]').click();await wait(100);check(!shown(document.querySelector('.execution-float')),'执行概览没有隐藏');check(shown(document.querySelector('.tool-mirror-card')),'概览开关错误隐藏工具镜像');
 openLiveTerminal(process);await until(()=>!document.querySelector('.app-tools.is-floating'),'恢复终端');
 check(useToolDock.getState().tabs.length===tabCount,'恢复终端重复创建标签页');check(useToolDock.getState().tabs.find(t=>t.id===useToolDock.getState().activeId).terminalId===process.id,'恢复到了不同进程');
 state().update({tool:null,activityFloatEnabled:true});await wait(150);
 const browser=useToolDock.getState().open('browser',{url:${JSON.stringify(endpoint + "/page")},sessionId:'qa'});restoreToolTab(browser);
 await until(()=>document.querySelector('.tool-pane:not([hidden]) .browser-bar input')?.value===${JSON.stringify(endpoint + "/page")},'打开真实网页');await wait(800);
 const browserId=browser.id;
 const metrics=()=>fetch(${JSON.stringify(endpoint)}+'/metrics').then(r=>r.json());
 const normal=await metrics();check(normal.pageLoads===1,'网页首次导航发生重复请求：'+JSON.stringify(normal));
 for(let i=0;i<3;i++){
  state().update({tool:null});await wait(200);
  const mirror=await metrics();check(Math.abs(mirror.viewport.width-normal.viewport.width)<=3,'镜像导致网页 viewport 重排：'+JSON.stringify({normal,mirror}));
  restoreToolTab(browser);await wait(200);
 }
 const restored=await metrics();check(restored.pageLoads===normal.pageLoads,'浮窗恢复反复加载网页：'+JSON.stringify(restored));
 state().update({tool:null});await until(()=>shown(document.querySelector('.tool-mirror-card .browser-view')),'网页镜像');
 const mirrorButton=[...document.querySelectorAll('.tool-mirror-restore')].find(b=>b.getAttribute('aria-label').includes('127.0.0.1'));
 check(mirrorButton,'网页恢复按钮缺失');mirrorButton.click();await wait(150);check(useToolDock.getState().activeId===browser.id,'网页恢复了新实例');
 state().update({tool:null,activityFloatEnabled:true});
 await until(()=>shown(document.querySelector('.execution-float [aria-label="创建文件或站点"]')),'恢复执行概览创建入口');
 document.querySelector('.execution-float [aria-label="创建文件或站点"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse',ctrlKey:false}));await until(()=>shown(document.querySelector('[role="menu"]')),'展开创建菜单');
 state().update({sidebarCollapsed:false});
 await getCurrentWindow().setSize(new LogicalSize(1080,760));await until(()=>!shown(document.querySelector('.execution-float')),'小窗口自动隐藏');
 check(!shown(document.querySelector('[role="menu"]')),'概览隐藏后创建菜单仍残留');
 await until(()=>shown(document.querySelector('.tool-mirror-card')),'小窗口保留工具预览');
 await getCurrentWindow().setSize(new LogicalSize(780,580));await wait(250);check(shown(document.querySelector('.tool-mirror-card')),'小窗口错误隐藏工具镜像');
 for(const card of document.querySelectorAll('.tool-mirror-card'))check(card.getBoundingClientRect().bottom<=window.innerHeight-18,'工具镜像越过窗口底部');
 check(document.querySelector('[aria-label="执行概览浮窗"]').getAttribute('aria-pressed')==='false','小窗口按钮错误显示展开态');
 state().update({activityFloatEnabled:false});
 document.querySelector('[aria-label="执行概览浮窗"]').click();await until(()=>shown(document.querySelector('.execution-float')),'小窗口点击顶部按钮展开执行概览');
 check(state().activityFloatEnabled===false,'小窗口手动展开覆盖大窗口偏好');
 check(document.querySelector('[aria-label="执行概览浮窗"]').getAttribute('aria-pressed')==='true','手动展开后按钮状态未同步');
 await getCurrentWindow().setSize(new LogicalSize(920,620));await wait(250);
 check(shown(document.querySelector('.execution-float')),'小窗口范围内调整尺寸丢失手动展开状态');
 document.querySelector('[aria-label="执行概览浮窗"]').click();await until(()=>!shown(document.querySelector('.execution-float')),'调整小窗口尺寸后可手动收起');
 const compactChat=chatGeometry();
 document.querySelector('[aria-label="执行概览浮窗"]').click();await until(()=>shown(document.querySelector('.execution-float')),'调整小窗口尺寸后可重新展开');
 checkChatGeometry(compactChat,'小窗口展开浮窗时改变了消息或输入框的位置与宽度');
 state().update({page:'settings'});await wait(150);state().update({page:'workbench'});await wait(150);
 check(!shown(document.querySelector('.execution-float')),'小窗口重新进入页面未默认收起');
 document.querySelector('[aria-label="执行概览浮窗"]').click();await until(()=>shown(document.querySelector('.execution-float')),'小窗口重新进入后可展开');
 document.querySelector('[aria-label="执行概览浮窗"]').click();await until(()=>!shown(document.querySelector('.execution-float')),'小窗口再次点击顶部按钮收起执行概览');
 state().update({activityFloatEnabled:true});
 await getCurrentWindow().setSize(new LogicalSize(1440,940));await until(()=>shown(document.querySelector('.execution-float')),'宽窗口自动展开概览');
 const wideChat=chatGeometry();
 document.querySelector('[aria-label="执行概览浮窗"]').click();await until(()=>!shown(document.querySelector('.execution-float')),'宽窗口手动收起');
 checkChatGeometry(wideChat,'宽窗口收起浮窗时改变了消息或输入框的位置与宽度');
 document.querySelector('[aria-label="执行概览浮窗"]').click();await until(()=>shown(document.querySelector('.execution-float')),'宽窗口可手动打开概览');
 checkChatGeometry(wideChat,'宽窗口展开浮窗时改变了消息或输入框的位置与宽度');
 await getCurrentWindow().setSize(new LogicalSize(1600,940));await until(()=>shown(document.querySelector('.execution-float')),'恢复大窗口概览');
 const overview=document.querySelector('.execution-float').getBoundingClientRect();
 const workbench=document.querySelector('.workbench').getBoundingClientRect();
 check(Math.abs(workbench.right-overview.right-16)<1&&Math.abs(overview.top-workbench.top-18)<1,'概览未固定在会话区右上角');
 state().update({page:'settings'});await wait(150);check(!shown(document.querySelector('.execution-float')),'执行浮层跨页面残留');check(!shown(document.querySelector('.tool-mirror-card')),'工具镜像跨页面残留');
 state().update({page:'workbench'});await wait(150);
 const plugin=await call('install_plugin',{directory:${JSON.stringify(pluginFixture)}});
 state().update({plugins:[{...plugin,enabled:true}]});
 const pluginTab=useToolDock.getState().open('plugin',{pluginId:plugin.id,title:'设计预览验收',sessionId:'qa'});restoreToolTab(pluginTab);
 const pluginPane=()=>document.getElementById('pane-'+pluginTab.id);
 const pluginHost=()=>pluginPane()?.querySelector('[data-plugin-instance]');
 await until(()=>shown(pluginHost())&&!pluginPane().querySelector('.plugin-runtime-loading'),'原生插件工具');
 const instance=pluginHost().dataset.pluginInstance;
 state().update({tool:null});
 await until(()=>pluginPane()?.matches('.tool-mirror-card')&&pluginPane().querySelector('.plugin-native-backdrop img')?.naturalWidth>0,'原生插件镜像');
 check(instance===pluginHost().dataset.pluginInstance,'插件镜像更换了原生实例');
 restoreToolTab(pluginTab);
 await until(()=>!pluginPane()?.matches('.tool-mirror-card')&&!pluginPane()?.querySelector('.plugin-native-backdrop img'),'恢复原生插件工具');
 check(instance===pluginHost().dataset.pluginInstance,'恢复插件丢失原实例');
 state().update({tool:null});
 await post('/progress',{passed:'浮层、来源、真实 PTY、MCP、文件变更、窗口大小和跨页隐藏检查通过'});
 await call('terminal_close',{id:process.id});await until(()=>![...document.querySelectorAll('.tool-mirror-card .xterm')].some(shown),'终端结束后镜像消失');
 const switchAgents=[{"id":"qa-acp","name":"ACP 历史回放验收","command":${JSON.stringify(process.execPath)},"args":[${JSON.stringify(resolve("apps/desktop/tests/fixtures/acp-history-peer.mjs"))}],"protocol":"acp","env":{},"description":"隔离测试","color":"#777"},{"id":"qa-codex","name":"Codex 切换验收","command":${JSON.stringify(process.execPath)},"args":[${JSON.stringify(resolve("apps/desktop/tests/fixtures/connection-peer.mjs"))}],"protocol":"codex","env":{},"description":"隔离测试","color":"#777"}];state().update({agents:switchAgents,detections:switchAgents.map(a=>({id:a.id,installed:true}))});
 for(const agentId of ['qa-acp','qa-codex','qa-acp','qa-codex','qa-acp']){
   const prior=state().sessions.find(s=>s.id==='qa').messages;const before=JSON.stringify(prior);
   state().update({sessions:state().sessions.map(s=>s.id==='qa'?{...s,agentId}:s)});
   await state().send('切换 Agent 后只处理这条新请求');
   const messages=state().sessions.find(s=>s.id==='qa').messages;
   check(JSON.stringify(messages.slice(0,prior.length))===before,'切换 Agent 修改了原回复');
   const reply=messages.at(-1),text=reply.blocks.filter(b=>b.type==='text').map(b=>b.text).join('');
   check(reply.status==='completed','切换 Agent 后执行失败');
   await wait(120);
   for(const selector of ['[aria-label="选择 Agent"]','.model-picker [aria-haspopup="dialog"]']){
     const picker=document.querySelector('.workbench .composer '+selector),style=picker&&getComputedStyle(picker);
     check(shown(picker)&&style.visibility==='visible'&&Number(style.opacity)===1,'执行结束未悬停时选择器不可见：'+selector);
   }
   check(!JSON.stringify(reply).includes('OLD_REPLAY')&&!JSON.stringify(reply).includes('WRONG_SESSION'),'历史回放重复追加到新消息');
   if(agentId==='qa-acp')check(text==='CURRENT_REPLYCURRENT_REPLY','合法重复文本被删除或历史回复混入：'+text);
 }
 await post('/progress',{passed:'Codex 与 ACP 同一会话五次切换，历史回放隔离且原回复保持'});
 const plain=${JSON.stringify(temp)};
 for(const workspaceId of ['', 'non-git']){
  state().update({workspaces:[...state().workspaces,{id:'non-git',name:'无仓库项目',path:plain}],sessions:state().sessions.map(s=>s.id==='qa'?{...s,workspaceId,agentId:'qa-codex'}:s),activeWorkspace:workspaceId});
  await state().send('在无 Git 工作目录完成普通对话');
  check(state().sessions.find(s=>s.id==='qa').messages.at(-1).status==='completed','无 Git 或未选项目无法执行');
 }
 const exitedId='qa-exit-'+crypto.randomUUID();
 await call('terminal_open',{cwd:plain,id:exitedId,sessionId:'qa'});
 await call('terminal_write',{id:exitedId,data:'exit\\n'});
 let exitedItem;await until(async()=>{exitedItem=(await call('terminal_list')).find(t=>t.id===exitedId);return exitedItem&&!exitedItem.running;},'终端正常退出');
 let writeError='';try{await call('terminal_write',{id:exitedId,data:'echo should-not-run\\n'});}catch(error){writeError=String(error);}
 check(writeError.includes('退出')&&!writeError.includes('os error 5'),'退出终端输入错误不明确：'+writeError);
 openLiveTerminal(exitedItem);await until(()=>document.querySelector('.tool-pane:not([hidden]) .terminal-exited button'),'退出终端缺少重新打开入口');
 document.querySelector('.tool-pane:not([hidden]) .terminal-exited button').click();
 await until(async()=>(await call('terminal_list')).some(t=>t.id===exitedId&&t.running),'重新打开终端未恢复可输入进程');
 await call('terminal_close',{id:exitedId});
 await post('/progress',{passed:'已退出终端拒绝输入并给出中文说明，原生界面重新打开恢复同槽进程'});
 stream.stop();await post('/result',{passed:true,terminalExitRecovery:true,browserLoadsStable:true,browserMirrorViewportStable:true,officeToolsViaMcp:true,computerAppsViaMcp:true,emptyProjectChat:true,queueReorderNative:true,composerPickersRemainVisible:true,agentSwitchHistoryIsolation:true,agentSwitchTurns:5,executionGate:true,noExecutionList:true,finalChangesOnly:true,htmlLocalStyles:true,htmlRootResources:true,htmlModuleImports:true,engine:'actual macOS WebKit',livePty:true,agentMcp:true,sourceImage:true,fileDiff:true,mirrorsReuseResources:true,pluginMirror:true,terminalStartIdempotent:true,independentToggle:true,responsive:true,compactManualToggle:true,compactPreferencePreserved:true,compactButtonState:true,compactResizePreservesOpening:true,compactToggleNoLayoutShift:true,compactPageReset:true,constrainedWideManualToggle:true,queueNativeIpc:true,noOrphanedMenuOnResize:true,noLayoutShift:true,noCrossPageOverlay:true,durableReplayAfterDisconnect:true});
}catch(error){try{for(const terminal of await call('terminal_list'))await call('terminal_close',{id:terminal.id});}catch{}await post('/result',{passed:false,error:[String(error),String(error.stack||'')].join(String.fromCharCode(10)),body:document.body.innerText.slice(-5000)});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "execution-native-entry",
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
      productName,
      identifier: "studio.lumo.qa.execution-float",
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo 执行浮层原生验收",
            width: 1600,
            height: 940,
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
        ...(process.env.LUMO_QA_VISUAL === "1" ? ["--bundles", "app"] : ["--no-bundle"]),
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  native = spawn(
    resolve(
      visual
        ? `apps/desktop/src-tauri/target/debug/bundle/macos/${productName}.app/Contents/MacOS/lumo`
        : "apps/desktop/src-tauri/target/debug/lumo",
    ),
    [],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        NO_PROXY: "localhost,127.0.0.1,::1",
        no_proxy: "localhost,127.0.0.1,::1",
      },
    },
  );
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("native test timeout")), 120000)),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    process.env.LUMO_EXECUTION_FLOAT_QA_RESULT ||
      "work/agent-install-research/execution-float-native-result.json",
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", report);
  if (visual) {
    console.log("VISUAL_READY");
    await new Promise((done) => setTimeout(done, visualDuration));
  }
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
