import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
const output = resolve(
  process.env.LUMO_CONVERSATION_NATIVE_BUILD || "work/deploy/conversation-native",
);
const temp = await mkdtemp(
  join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "lumo-conversation-native-"),
);
const project = join(temp, "project");
await mkdir(join(project, "src"), { recursive: true });
await writeFile(join(project, "src/main.ts"), "export const answer = 1;\n");
for (const args of [
  ["init"],
  ["config", "user.name", "Fixture"],
  ["config", "user.email", "fixture@example.test"],
  ["add", "."],
  ["commit", "-m", "initial"],
])
  execFileSync("git", args, { cwd: project, stdio: "ignore" });
const screenshotPath = join(temp, "screenshot.png");
const pixels = new PNG({ width: 3, height: 2 });
pixels.data.fill(255);
await writeFile(screenshotPath, PNG.sync.write(pixels));
const benchmarkProject = join(temp, "benchmark");
await mkdir(benchmarkProject);
for (let i = 0; i < 480; i++)
  await writeFile(join(benchmarkProject, `file-${i}.txt`), "benchmark line\n".repeat(6000));
for (const args of [
  ["init"],
  ["config", "user.name", "QA"],
  ["config", "user.email", "qa@example.test"],
  ["add", "."],
  ["commit", "-m", "baseline"],
])
  execFileSync("git", args, { cwd: benchmarkProject, stdio: "ignore" });
for (let i = 0; i < 480; i++)
  await writeFile(join(benchmarkProject, `file-${i}.txt`), "changed benchmark\n".repeat(6000));
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/performance") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    await writeFile("work/nov5-agent-preparation-performance.json", Buffer.concat(chunks));
    res.end("ok");
    return;
  }
  if (req.url.startsWith("/browser-fixture")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      `<!doctype html><meta charset="utf-8"><h1>原生浏览器验收页</h1><input aria-label="验收文本"><button onclick="document.querySelector('output').textContent='已验证：'+document.querySelector('input').value">验证按钮</button><output></output><div style="height:2000px"></div>`,
    );
    return;
  }
  let data = "";
  for await (const chunk of req) data += chunk;
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.end("ok");
  if (req.url === "/progress") console.log("PROGRESS", data);
  else finish(JSON.parse(data));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "原生验收",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/conversation-peer.mjs")],
  protocol: "codex",
  env: {},
  color: "#777",
  description: "JS fixture",
};
const acpAgent = {
  ...agent,
  id: "cursor",
  name: "ACP 原生验收",
  protocol: "acp",
  args: [...agent.args, "acp"],
};
const fileToolsOnly = process.env.LUMO_QA_FILE_TOOLS_ONLY === "1";
const messageMenuOnly = process.env.LUMO_MESSAGE_CONTEXT_MENU_QA === "1";
const qaSource = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent}from'./lib/store';import{listen}from'@tauri-apps/api/event';import{openToolActivity}from'./lib/tool-navigation';import{useToolDock}from'./lib/tool-dock';import{getAllWebviews}from'@tauri-apps/api/webview';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
import { openArtifact } from './lib/file-preview';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const report=async(data)=>fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify(data)});
const progress=async(text)=>fetch(${JSON.stringify(endpoint + "/progress")},{method:'POST',body:JSON.stringify({text})});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const check=(v,label)=>{if(!v)throw Error(label);};
const until=async(fn,label)=>{for(let i=0;i<300;i++){const result=await fn();if(result)return result;await sleep(40);}throw Error('等待超时：'+label);};
const session=()=>useHub.getState().sessions[0];
(async()=>{try{
 await listen('agent-event',e=>handleEvent(e.payload));
 useHub.setState({ready:true,init:async()=>{},agents:[${JSON.stringify(agent)},${JSON.stringify(acpAgent)}],detections:[{id:'codex',installed:true},{id:'cursor',installed:true}],resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'原生测试项目',path:${JSON.stringify(project)}}],sessions:[{id:'qa',name:'原生验收',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',created:Date.now()}],activeSession:'qa',activeWorkspace:'project',petEnabled:false});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>document.querySelector('.tiptap'),'输入框');
 if (${messageMenuOnly}) {
   const state=useHub.getState();
   const url=${JSON.stringify(endpoint + "/browser-fixture?page=menu")};
   state.update({sessions:state.sessions.map(item=>({...item,messages:[{
     id:'menu-qa',role:'assistant',name:'Codex',time:Date.now(),status:'completed',
     blocks:[{id:'menu-body',type:'text',text:'核对文件和网页。\\n\\n[项目文件](src/main.ts) · [验收网页]('+url+')'}],
   }]}))});
   const rightClick=async(label)=>{
     const link=await until(()=>Array.from(document.querySelectorAll('#message-menu-qa a')).find(a=>a.textContent===label),label);
     const bounds=link.getBoundingClientRect();
     const event=new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:bounds.x+bounds.width/2,clientY:bounds.y+bounds.height/2});
     check(!link.dispatchEvent(event),'未接管 WebKit 右键事件');
   };
   const choose=async(name)=>(await until(()=>Array.from(document.querySelectorAll('.message-context-menu [role=menuitem]')).find(item=>item.textContent.trim()===name),name)).click();
   await rightClick('项目文件');
   await choose('在文件查看器中预览');
   await until(()=>document.querySelector('.tool-pane:not([hidden]) .monaco-editor'),'实际文件预览');
   await rightClick('项目文件');
   await choose('在终端中打开');
   const invoke=window.__TAURI_INTERNALS__.invoke;
   const terminal=await until(async()=>(await invoke('terminal_list')).find(t=>t.sessionId==='qa'&&t.cwd.endsWith('/project/src')),'文件所在目录的真实终端');
   check(terminal.running,'终端未运行');
   const stopLinkObserver=await listen('browser-state',({payload})=>{
     if(payload.url===url&&payload.loading===false) window.__qaConversationPageLoaded=true;
   });
   await rightClick('验收网页');
   await choose('在浏览器中预览');
   await until(()=>window.__qaConversationPageLoaded,'原生浏览器加载验收网页');
   stopLinkObserver();
   await report({passed:true,webKitContextMenu:true,openedActualFile:true,openedTerminalInFileDirectory:true,loadedNativeBrowser:true});
   return;
 }
 if (${fileToolsOnly}) {
   const invoke=window.__TAURI_INTERNALS__.invoke;
   openArtifact('src/main.ts');
   const pane=()=>document.querySelector('.tool-pane:not([hidden]) .file-workbench');
   await until(()=>pane()?.querySelector('.monaco-editor'),'文件编辑器');
   check((await invoke('terminal_list')).length===0,'项目终端默认已启动');
   const tabs=useToolDock.getState().tabs.length;
   const toggle=await until(()=>pane()?.querySelector('[aria-label="打开项目终端"]'),'项目终端按钮');
   toggle.click();
   const terminal=await until(async()=>(await invoke('terminal_list')).find(item=>item.sessionId==='qa'),'真实项目终端');
   const panel=await until(()=>pane()?.querySelector('.workspace-inline-terminal .xterm'),'内嵌终端');
   check(terminal.cwd.endsWith('/project'),'终端未使用项目目录');
   check(useToolDock.getState().tabs.length===tabs,'内嵌终端创建了新建标签页');
   check(panel.getBoundingClientRect().top>=pane().querySelector('.workspace-code-shell').getBoundingClientRect().bottom,'终端未显示在代码下方');
   const output=[];
   const unlisten=await listen('terminal-output',({payload})=>{
     if(payload.id===terminal.id)output.push(...payload.bytes);
   });
   await invoke('terminal_write',{id:terminal.id,data:"printf '\\nLUMO_INLINE_TERMINAL_%s\\n' OK\\n"});
   await until(()=>new TextDecoder().decode(new Uint8Array(output)).includes('LUMO_INLINE_TERMINAL_OK'),'项目终端命令输出');
   unlisten();
   pane().querySelector('.workspace-inline-terminal button').click();
   await until(()=>pane()?.querySelector('.workspace-inline-terminal')?.hidden,'终端收起');
   toggle.click();
   await until(()=>pane()?.querySelector('.workspace-inline-terminal')?.hidden === false,'终端再次展开');
   const terminals=await invoke('terminal_list');
   check(terminals.length===1&&terminals[0].id===terminal.id,'收起后没有复用同一终端');
   document.querySelector('[aria-label="关闭标签页：文件查看器"]').click();
   await until(async()=>!(await invoke('terminal_list')).some(item=>item.id===terminal.id),'关闭文件标签释放终端');
   await report({passed:true,inlineProjectTerminal:true});
   return;
 }
 const editor=document.querySelector('.tiptap');editor.focus();document.execCommand('insertText',false,'1. ');await sleep(100);check(editor.textContent==='1. ','WebKit 列表前缀丢失');
 for(let i=0;i<20;i++){editor.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));editor.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));}
 check(editor.textContent==='1. ','WebKit 光标操作修改文本');
 window.dispatchEvent(new CustomEvent('lumo:compose',{detail:''}));await sleep(80);editor.focus();editor.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));editor.dispatchEvent(new CompositionEvent('compositionupdate',{data:'mpc',bubbles:true}));document.execCommand('insertText',false,'m p c');editor.dispatchEvent(new CompositionEvent('compositionend',{data:'mpc',bubbles:true}));await sleep(80);check(editor.textContent==='mpc','WebKit 组合英文被插入空格');document.execCommand('insertText',false,' hello world');await sleep(40);check(editor.textContent==='mpc hello world','WebKit 正常英文空格被修改');window.dispatchEvent(new CustomEvent('lumo:compose',{detail:''}));
 await progress('真实 WebKit 输入、组合输入与光标检查通过');
 const conversationUrl=${JSON.stringify(endpoint + "/browser-fixture?page=conversation")};
 const stopLinkObserver=await listen('browser-state',({payload})=>{
   if(payload.url===conversationUrl&&payload.loading===false) window.__qaConversationPageLoaded=true;
 });
 const linkSession=session();
 useHub.getState().update({sessions:useHub.getState().sessions.map(t=>t.id===linkSession.id?{
   ...t,messages:[...t.messages,{id:'browser-link-qa',role:'assistant',name:'Codex',agentId:'codex',time:Date.now(),status:'completed',blocks:[{id:'browser-link-text',type:'text',text:'[打开验收页面]('+conversationUrl+')'}]}],
 }:t)});
 const workspaceLink=()=>document.querySelector('.markdown a[href="'+conversationUrl+'"]');
 await until(workspaceLink,'会话页面链接');
 workspaceLink().click();
 await until(()=>window.__qaConversationPageLoaded,'会话链接首次打开并加载');
 stopLinkObserver();
 const openedLink=useToolDock.getState().tabs.find(t=>t.kind==='browser'&&t.url===conversationUrl);
 check(openedLink,'会话链接没有打开浏览器标签');useToolDock.getState().close(openedLink.id);
 useHub.getState().update({sessions:useHub.getState().sessions.map(t=>t.id===linkSession.id?{...t,messages:t.messages.filter(m=>m.id!=='browser-link-qa')}:t)});
 await progress('会话链接首次点击直接加载原生网页');
 const first=useHub.getState().send('启动原生执行');
 await until(()=>session().messages.some(m=>m.blocks.some(b=>b.id==='shell')),'原生工具输出');
 const active=session().messages.find(m=>m.runId);openToolActivity('qa',active.id,'shell');
 await until(()=>document.querySelector('.tool-history details[open]')?.textContent.includes('原生工具输出'),'原生工具记录定位');
 await useHub.getState().send('仅排队');check(session().queuedMessages.length===1,'原生排队失败');
 await useHub.getState().send('即时引导',[],{immediate:true});
 await until(()=>session().messages.some(m=>m.blocks.some(b=>b.text==='引导后原生输出')),'原生 turn/steer');
 const guided=session().messages;check(guided[1].blocks.some(b=>b.text==='引导前原生输出'),'引导前输出丢失');check(guided[2].role==='user'&&guided[3].blocks.some(b=>b.text==='引导后原生输出'),'引导消息顺序错误');
 await first;await until(()=>session().status==='completed'&&!session().queuedMessages.length,'原生队列接续');
 check(session().messages.filter(m=>m.role==='user').length===3,'原生队列重复或丢失');
 check(session().messages.some(m=>m.fileChanges?.some(f=>f.path==='src/main.ts'&&f.additions===1)),'真实 Git 变更摘要缺失');
 const changes=[...document.querySelectorAll('.message-changes button')].find(e=>e.textContent.includes('src/main.ts'));check(changes,'变更按钮缺失');changes.click();await until(()=>document.querySelector('.monaco-diff-editor .line-delete'),'原生文件差异');
 await sleep(300);
 check([...document.querySelectorAll('style.monaco-colors')].some(style=>style.nonce&&style.sheet),'Monaco 主题样式被 CSP 阻止');
 const original=document.querySelector('.monaco-diff-editor .editor.original').getBoundingClientRect(),modified=document.querySelector('.monaco-diff-editor .editor.modified').getBoundingClientRect();check(original.width>0&&modified.width>0&&modified.x>original.x,'Monaco 差异未双栏对齐');
 check(document.querySelector('.dock-header').getBoundingClientRect().y===0,'工具面板没有顶到窗口顶部');
 check(!document.querySelector('.dock-tool-actions'),'顶部仍存在工具名列表');
 const primary=document.querySelector('.app-primary').getBoundingClientRect(), tools=document.querySelector('.app-tools .tool-slot').getBoundingClientRect();check(tools.x-primary.right<=1.1,'会话和工具面板之间仍有额外空隙');check(document.querySelector('.tool-resize-slot').getBoundingClientRect().width===0,'拖拽区域占用了布局空间');check(document.querySelector('.tool-resize-slot .resize-handle').getBoundingClientRect().width>=9,'移除间隙后拖拽命中区域丢失');check(getComputedStyle(document.querySelector('.workspace-file-tab > [role=tab]')).borderTopWidth==='0px','文件标题仍有粗黑线');
 const titlebar=document.querySelector('.desktop-titlebar').getBoundingClientRect(), dockHeader=document.querySelector('.dock-header').getBoundingClientRect(),title=document.querySelector('.header-title').getBoundingClientRect(),nav=document.querySelector('.titlebar-navigation').getBoundingClientRect();
 check(titlebar.y===0&&titlebar.height===48&&dockHeader.height===48,'三栏顶栏没有同高对齐');check(getComputedStyle(document.querySelector('.header-title')).justifyContent==='flex-start'&&title.x>=nav.right-1,'会话标题未在导航分隔线后左对齐');
 document.querySelector('[title="收起侧边栏"]').click();await sleep(80);const buttons=[...document.querySelectorAll('.titlebar-navigation button')].map(b=>b.getBoundingClientRect());check(buttons.every(b=>b.right<=document.querySelector('.header-title').getBoundingClientRect().x),'收起侧栏后导航按钮和标题重叠');document.querySelector('[title="展开侧边栏"]').click();
 await progress('真实协议、Git 差异、CSP 代码布局及单行顶栏与全高工具面板通过');
 const savedSession=session();useHub.getState().update({sessions:useHub.getState().sessions.map(t=>t.id===savedSession.id?{...t,messages:[...t.messages,{id:'image-msg',role:'assistant',name:'Codex',agentId:'codex',time:Date.now(),status:'completed',blocks:[{id:'image-block',type:'tool',title:'view_image',text:JSON.stringify({type:'imageView',path:${JSON.stringify(screenshotPath)}}),status:'completed'}]}]}:t)});
 openToolActivity('qa','image-msg','image-block');await until(()=>document.querySelector('[data-tool-id="image-block"][open]'),'图片工具定位');await until(()=>document.querySelector('.tool-history .tool-image img')?.naturalWidth===3,'真实原生图片渲染');
 const thumbnail=document.querySelector('.tool-history .tool-image-thumbnail');check(thumbnail.getBoundingClientRect().width<=160,'原生缩略图过大');check(!document.querySelector('[data-tool-id="image-block"] pre, [data-tool-id="image-block"] figcaption'),'图片元数据未移除');thumbnail.click();await until(()=>document.querySelector('.image-viewer img')?.naturalWidth===3,'原生大图预览');document.querySelector('[aria-label="关闭图片预览"]').click();await until(()=>!document.querySelector('.image-viewer'),'原生关闭预览');
 await progress('原生 IPC 读取会话临时图片，WebKit 图片渲染通过');
 document.querySelector('.permission-trigger').click();await until(()=>document.querySelector('.permission-option'),'权限菜单');[...document.querySelectorAll('.permission-option')].find(b=>b.textContent.includes('完全访问')).click();await until(()=>useHub.getState().defaultPermissionMode==='full','权限默认值');await useHub.getState().save();const disk=await window.__TAURI_INTERNALS__.invoke('load_state');check(disk.defaultPermissionMode==='full','权限未原生保存');
 const hub=useHub.getState();hub.newSession('single','project');const id=useHub.getState().activeSession;
 check(useHub.getState().sessions.find(t=>t.id===id).permissionMode==='full','新会话未继承权限');await sleep(80);document.querySelector('[aria-label="返回上个会话"]').click();await until(()=>useHub.getState().activeSession==='qa','顶栏返回会话');document.querySelector('[aria-label="前往下个会话"]').click();await until(()=>useHub.getState().activeSession===id,'顶栏前进会话');await progress('权限通过真实界面切换、原生持久化并用于新会话');
 const goal=useHub.getState().send('/goal 原生目标');
 await until(()=>useHub.getState().sessions.find(t=>t.id===id)?.messages.some(m=>m.blocks.some(b=>b.id==='shell')),'目标轮次');
 await useHub.getState().send('目标引导');check(!useHub.getState().sessions.find(t=>t.id===id).queuedMessages?.length,'目标补充误入队列');await goal;
 check(useHub.getState().sessions.find(t=>t.id===id).execution===undefined,'目标未完成');
 const cursor=useHub.getState().newSession('single','project');useHub.getState().update({sessions:useHub.getState().sessions.map(t=>t.id===cursor.id?{...t,agentId:'cursor'}:t)});
 const interrupted=useHub.getState().send('ACP 执行');await until(()=>session().messages.some(m=>m.blocks.some(b=>b.type==='tool')),'ACP 原生工具');
 await useHub.getState().send('ACP 即时引导',[],{immediate:true});await interrupted;
 await until(()=>session().status==='completed'&&session().messages.filter(m=>m.role==='user').length===2,'ACP 中断接续');
 check(session().messages.some(m=>m.status==='cancelled'),'ACP 旧轮次未终止');check(session().messages.at(-1).status==='completed','ACP 接续失败');
 await progress('ACP 原生进程中断与恢复会话接续通过');
 const nativeInvoke=window.__TAURI_INTERNALS__.invoke;
 const terminalOutput=new Map();const offTerminal=await listen('terminal-output',e=>{const p=e.payload;terminalOutput.set(p.id,(terminalOutput.get(p.id)||'')+(p.bytes?new TextDecoder().decode(new Uint8Array(p.bytes)):p.text||''));});
 const dock=useToolDock.getState();const ta=dock.open('terminal',{cwd:${JSON.stringify(project)},sessionId:useHub.getState().activeSession,shell:true,title:'验收终端甲'});useHub.getState().update({tool:'terminal'});await until(()=>terminalOutput.size===1,'终端甲');
 const tb=dock.open('terminal',{cwd:${JSON.stringify(project)},sessionId:useHub.getState().activeSession,shell:true,title:'验收终端乙'});await until(()=>terminalOutput.size===2,'终端乙');
 const terminalRoot=()=>[...document.querySelectorAll('.xterm')].find(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0);await until(()=>terminalRoot()?.querySelector('.xterm-cursor'),'输入光标');
 const terminalCaret=terminalRoot().querySelector('.xterm-cursor');check([getComputedStyle(terminalCaret).animationName,getComputedStyle(terminalCaret,'::before').animationName].some(n=>n&&n!=='none'),'终端光标动画被 CSP 阻止');check(terminalRoot().contains(document.activeElement),'终端没有自动获得输入焦点');check([...terminalRoot().querySelectorAll('style')].every(s=>s.nonce&&s.sheet),'终端动态样式缺少 CSP nonce');
 const terminalIds=[...terminalOutput.keys()];check(terminalIds[0]!==terminalIds[1],'终端未独立');
 await nativeInvoke('terminal_write',{id:terminalIds[0],data:${JSON.stringify("printf '\\nQA_TERMINAL_A\\n'\n")}});await nativeInvoke('terminal_write',{id:terminalIds[1],data:${JSON.stringify("printf '\\nQA_TERMINAL_B\\n'\n")}});await until(()=>terminalOutput.get(terminalIds[0])?.includes('QA_TERMINAL_A')&&terminalOutput.get(terminalIds[1])?.includes('QA_TERMINAL_B'),'两个真实 PTY 输出');
 dock.select(ta.id);await sleep(100);check(terminalRoot().contains(document.activeElement),'切回终端没有恢复输入焦点');await nativeInvoke('terminal_write',{id:terminalIds[0],data:'echo QA_ALIVE_A'+String.fromCharCode(10)});check(!terminalOutput.get(terminalIds[0]).includes('QA_TERMINAL_B'),'终端输出串线');dock.close(tb.id);await sleep(100);let closedB=false;try{await nativeInvoke('terminal_write',{id:terminalIds[1],data:'echo CLOSED'+String.fromCharCode(10)});}catch{closedB=true;}check(closedB,'关闭终端乙未释放进程');await nativeInvoke('terminal_write',{id:terminalIds[0],data:'echo QA_STILL_A'+String.fromCharCode(10)});await until(()=>terminalOutput.get(terminalIds[0])?.includes('QA_STILL_A'),'关闭乙后甲仍运行');offTerminal();
 await progress('两个真实 PTY 独立运行；标签切换保留进程，关闭只释放对应进程');
 const browserAgent={id:'codex',name:'浏览器甲',command:${JSON.stringify(process.execPath)},args:[${JSON.stringify(resolve("apps/desktop/tests/fixtures/browser-peer.mjs"))}],protocol:'codex',env:{LUMO_QA_BROWSER_URL:${JSON.stringify(endpoint + "/browser-fixture?page=a")},LUMO_QA_BROWSER_MARKER:'甲页面输入'},color:'#777',description:'JS fixture'};
 const browserB={...browserAgent,id:'claude',name:'浏览器乙',env:{LUMO_QA_BROWSER_URL:${JSON.stringify(endpoint + "/browser-fixture?page=b")},LUMO_QA_BROWSER_MARKER:'乙页面输入'}};
 useHub.getState().update({agents:[browserAgent,browserB],detections:[{id:"codex",installed:true},{id:"claude",installed:true}]});const ba=useHub.getState().newSession('single','project');const runA=useHub.getState().send('通过甲浏览器验收');
 const bb=useHub.getState().newSession('single','project');useHub.getState().update({sessions:useHub.getState().sessions.map(t=>t.id===bb.id?{...t,agentId:'claude'}:t)});const runB=useHub.getState().send('通过乙浏览器验收');await Promise.all([runA,runB]);
 for(const id of [ba.id,bb.id])check(useHub.getState().sessions.find(s=>s.id===id).messages.some(m=>m.blocks.some(b=>b.text.includes('工具浏览器原生验收通过'))),'浏览器真实执行失败：'+JSON.stringify(useHub.getState().sessions.find(s=>s.id===id).messages));
 const browserTabs=useToolDock.getState().tabs.filter(t=>t.kind==='browser'&&t.browserId);check(browserTabs.length===2&&browserTabs[0].browserId!==browserTabs[1].browserId,'浏览器标签未独立');
 dock.close(browserTabs[1].id);let labels=[];for(let i=0;i<40;i++){labels=(await getAllWebviews()).map(v=>v.label);if(!labels.includes('browser-'+browserTabs[1].browserId))break;await sleep(50);}check(!labels.includes('browser-'+browserTabs[1].browserId),'浏览器乙未关闭');check(labels.includes('browser-'+browserTabs[0].browserId),'误关闭浏览器甲');await progress('两个 Agent 并发操作不同真实 WebView，页面、输入、点击及关闭隔离通过');

 const perf=[];const sample=async(mode)=>{const snapshot={version:1,plugins:[],sessions:[{id:'bench',messages:[{text:'x'.repeat(4_600_000)}]}]};const start=performance.now();let files;if(mode==='before'){files=await nativeInvoke('git_changes',{cwd:${JSON.stringify(benchmarkProject)}});await nativeInvoke('save_state',{snapshot});}else{[files]=await Promise.all([nativeInvoke('git_change_baseline',{cwd:${JSON.stringify(benchmarkProject)}}),nativeInvoke('save_state',{snapshot})]);}return {mode,ms:performance.now()-start,files:files.files.length};};
 for(let i=0;i<5;i++){for(const mode of i%2?['after','before']:['before','after'])perf.push(await sample(mode));}
 const median=mode=>perf.filter(p=>p.mode===mode).map(p=>p.ms).sort((a,b)=>a-b)[2];check(perf.every(p=>p.files===480),'基线没有完整采集变更文件');check(median('after')<median('before'),'准备阶段没有实测改善');
 await fetch(${JSON.stringify(endpoint + "/performance")},{method:'POST',body:JSON.stringify({samples:perf,medianBeforeMs:median('before'),medianAfterMs:median('after'),fixture:{dirtyFiles:480,stateBytes:4_600_000},reductionPercent:100*(1-median('after')/median('before'))})});
 await report({passed:true,multipleBrowserTabs:true,multipleTerminalTabs:true,permissionPersistence:true,imagePreviewDialog:true,browserToolsNative:true,acpInterruptResume:true,engine:'actual macOS WebKit',nativeInput:true,imeComposition:true,liveSteering:true,fifoQueue:true,toolOutputNavigation:true,realGitDiff:true,goalGuidance:true,realToolImage:true});
 }catch(e){await report({passed:false,error:String(e),body:document.body.innerText.slice(-4000)});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "native-conversation-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return qaSource;
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier: "studio.lumo.qa.conversation-" + Date.now(),
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false },
      app: {
        windows: [
          {
            label: "main",
            title: "会话修复原生验收",
            width: 1440,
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
        "--no-bundle",
        "--config",
        config,
      ],
      {
        cwd: resolve("apps/desktop"),
        stdio: "inherit",
        env: { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" },
      },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("原生构建失败 " + code))));
  });
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
    stdio: "inherit",
  });
  let timer;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("原生验收超时")), 150000);
    }),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    process.env.LUMO_CONVERSATION_NATIVE_RESULT || "work/conversation-fixes-native.json",
    JSON.stringify(report, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log(
    messageMenuOnly
      ? "PASS macOS WebKit message menu, workspace file, native terminal and browser"
      : fileToolsOnly
        ? "PASS macOS WebKit and native inline project terminal, including collapse, reuse and cleanup"
        : "PASS actual macOS WebKit input, live steering, FIFO queue, tool history, actual Git changes, goal guidance",
  );
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
