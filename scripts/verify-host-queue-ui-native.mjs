import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
const output = resolve(process.env.LUMO_QUEUE_OUTPUT || "work/deploy/host-queue-ui-native");
await mkdir(output, { recursive: true });
await rm(join(homedir(), ".lumo/instances/studio.lumo.qa.host-queue-ui"), {
  recursive: true,
  force: true,
});
const temp = await mkdtemp(join(process.env.LUMO_QUEUE_TEMP || tmpdir(), "lumo-queue-ui-"));
const project = join(temp, "project"),
  log = join(temp, "turns.jsonl");
await mkdir(project);
await writeFile(log, "");
await writeFile(join(project, "notes.md"), "# baseline\n");
for (const args of [
  ["init"],
  ["config", "user.name", "QA"],
  ["config", "user.email", "qa@example.test"],
  ["add", "."],
  ["commit", "-m", "baseline"],
])
  execFileSync("git", args, { cwd: project, stdio: "ignore" });
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const chunk of req) data += chunk;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(data));
  else console.log("PROGRESS", data);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "队列界面验收",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/queue-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_QUEUE_LOG: log, LUMO_QA_QUEUE_PROJECT: project },
  description: "本地协议验收",
  color: "#777",
};
const pixels = new PNG({ width: 4, height: 3 });
pixels.data.fill(240);
const imageData = PNG.sync.write(pixels).toString("base64");
const source = `
import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import{openSources}from'./lib/tool-resources';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const check=(v,m)=>{if(!v)throw Error(m)},wait=ms=>new Promise(r=>setTimeout(r,ms));
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const until=async(fn,label)=>{for(let i=0;i<400;i++){const result=await fn();if(result)return result;await wait(40);}throw Error('等待超时：'+label+' / '+useHub.getState().notice)};
const state=()=>useHub.getState(),chat=()=>state().sessions.find(s=>s.id==='ui-chat');
const queued=id=>chat().queuedMessages?.find(m=>m.id===id);
const text=m=>m.blocks.filter(b=>b.type==='text').map(b=>b.text).join('').replaceAll('\\\\_', '_');
const completed=task=>chat().messages.some(m=>m.role==='assistant'&&m.status==='completed'&&text(m).includes('NATIVE_QUEUE_RESULT_'+task));
(async()=>{try{
 // Keep the real store init/save/replay and App/TaskTray; isolate discovery and
 // resource scans so this test cannot touch the user's CLI installations.
 useHub.setState({detect:async()=>useHub.setState({detections:[{id:'codex',installed:true}],detecting:false}),scan:async()=>{}});
 if(!sessionStorage.getItem('ui-seeded')){
  useHub.setState({agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'隔离项目',path:${JSON.stringify(project)}}],sessions:[{id:'ui-chat',name:'真实任务队列界面',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'ui-chat',activeWorkspace:'project',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null,hostEventCursor:0});
  await state().save();sessionStorage.setItem('ui-seeded','yes');
 }
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>state().ready&&state().detections.some(d=>d.id==='codex'&&d.installed),'真实应用初始化');
 if(!sessionStorage.getItem('ui-reloaded')){
  const input=await until(()=>document.querySelector('[aria-label="任务输入"]'),'任务输入框');
  const type=async text=>{
   input.focus();
   document.execCommand('insertText',false,text);
   await until(()=>input.textContent===text,'输入 '+text);
   await wait(40);
  };
  await type('TASK_A');
  document.querySelector('.composer [aria-label="发送任务"]').click();
  await until(()=>!input.textContent&&chat().status==='thinking','首条消息清空草稿，任务仍在执行');
  check(localStorage.getItem('lumo.composer.draft.v1:chat:ui-chat')===null,'已提交草稿仍在持久缓存');
  await until(()=>chat().messages.some(m=>m.role==='assistant'&&text(m).includes('NATIVE_QUEUE_RESULT_TASK_A')),'普通任务启动');
  const action=await until(()=>document.querySelector('.composer [aria-label="停止任务"]'),'运行中空草稿显示停止');
  await type('TASK_B');
  check(document.querySelectorAll('.composer .send-button').length===1&&action.getAttribute('aria-label')==='加入等待队列','输入后原按钮切换为入队操作');
  action.click();
  await until(()=>!input.textContent&&chat().queuedMessages?.[0]?.hostQueued,'点击入队后清空草稿');
  await type('TASK_C');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}));
  await until(()=>!input.textContent&&chat().queuedMessages?.[1]?.hostQueued,'回车入队后清空草稿');
  const [b,c]=chat().queuedMessages;check(b?.hostQueued&&c?.hostQueued,'界面仍使用前端本地队列');
  sessionStorage.setItem('b',b.id);sessionStorage.setItem('c',c.id);
  await call('host_queue_lease',{sessionId:'ui-chat',messageId:b.id,owner:'ui-reload-guard',editing:true});
  await state().save();sessionStorage.setItem('ui-reloaded','yes');location.reload();return;
 }
 const b=sessionStorage.getItem('b'),c=sessionStorage.getItem('c');
 await until(()=>completed('TASK_A'),'重载后普通任务完成');
 const source=document.querySelector('article.message.user .markdown p');
 check(!!source,'找不到可引用的会话正文');
 const selection=getSelection(), range=document.createRange();
 range.selectNodeContents(source);selection.removeAllRanges();selection.addRange(range);
 const add=await until(()=>[...document.querySelectorAll('.message-selection-actions button')].find(button=>button.textContent==='添加到对话'),'显示引用对话操作');
 add.click();
 const remove=await until(()=>document.querySelector('.composer .text-reference-remove'),'引用出现在发送框');
 const rect=remove.getBoundingClientRect();
 const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
 check(hit?.closest('button')===remove,'引用移除按钮被覆盖：'+JSON.stringify({hit:hit?.outerHTML.slice(0,250),rect,window:[innerWidth,innerHeight],pointerEvents:getComputedStyle(remove).pointerEvents}));
 hit.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));
 hit.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true}));
 hit.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
 await until(()=>!document.querySelector('.composer .text-reference-chip'),'移除已添加的聊天引用');
 check(queued(b)&&queued(c),'重载丢失待执行消息');
 check(chat().messages.filter(m=>m.role==='user').length===1,'尚未派发任务提前插入会话');
 await state().removeQueued('ui-chat',c);check(!queued(c),'队列删除没有投影');
 await post('/progress',{phase:'reloaded',queued:chat().queuedMessages.length});
 await call('host_queue_lease',{sessionId:'ui-chat',messageId:b,owner:'ui-reload-guard',editing:false});
 await state().sendQueued('ui-chat',b,true);
 await until(()=>completed('TASK_B'),'队列继续执行');
 void state().send('TASK_HOLD');
 await until(()=>chat().messages.some(m=>m.role==='assistant'&&m.status==='thinking'&&text(m).includes('NATIVE_QUEUE_RESULT_TASK_HOLD')),'持续任务');
 state().update({sessions:state().sessions.map(s=>s.id==='ui-chat'?{...s,messages:s.messages.map(m=>m.role==='assistant'&&m.status==='thinking'?{...m,blocks:[...m.blocks,{id:'large-active-log',type:'tool',text:'x'.repeat(3*1024*1024),status:'completed'}]}:m)}:s)});
 await state().send('TASK_E');
 const pending=chat().queuedMessages[0];
 document.querySelector('.queue-task-text').click();
 await until(()=>!queued(pending.id)&&document.querySelector('[aria-label="任务输入"]')?.textContent.includes('TASK_E'),'移回主输入框编辑');
 const input=document.querySelector('[aria-label="任务输入"]');input.focus();
 range.selectNodeContents(input);selection.removeAllRanges();selection.addRange(range);
 document.execCommand('insertText',false,'TASK_G');
 await until(()=>input.textContent==='TASK_G'&&!document.querySelector('.composer .send-button').disabled,'编辑草稿');
 await wait(80);input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}));
 const edited=await until(()=>chat().queuedMessages?.find(m=>text(m)==='TASK_G'&&m.hostQueued&&!m.queuePending),'编辑内容提交到宿主队列');
 document.querySelector('.queue-task-actions [aria-label="立即发送"]').click();
 await until(()=>completed('TASK_G'),'编辑后的引导任务完成');
 const actualUsers=chat().messages.filter(m=>m.role==='user').map(text);
 check(actualUsers.join(',')==='TASK_A,TASK_B,TASK_HOLD,TASK_G','会话消息顺序错误或编辑内容未应用：'+actualUsers.join(','));
 check(!chat().queuedMessages?.length,'完成后队列未清空');
 check(chat().messages.some(m=>m.fileChanges?.some(f=>f.path==='notes.md')),'队列文件变更未投影');
 // Retry an older host-owned failure after a later ordinary turn. The retry
 // must replace its original reply, without copying that later history.
 void state().send('TASK_HOLD');
 await until(()=>chat().messages.some(m=>m.role==='assistant'&&m.status==='thinking'&&text(m).includes('NATIVE_QUEUE_RESULT_TASK_HOLD')),'重试场景等待');
 await state().send('TASK_RETRY');const failedId=chat().queuedMessages[0].id;
 await state().sendQueued('ui-chat',failedId,true);
 await until(()=>chat().messages.some(m=>m.id===failedId&&m.status==='error'),'宿主队列失败');
 void state().send('TASK_STREAM');
 const ordinary=await until(()=>chat().messages.findLast(m=>m.role==='assistant'&&m.status==='thinking'&&text(m).includes('NATIVE_QUEUE_RESULT_TASK_STREAM')),'失败之后启动独立任务');
 await state().send('TASK_E');
 const afterFailure=await until(()=>chat().queuedMessages?.find(m=>text(m)==='TASK_E'&&m.hostQueued&&!m.queuePreparing),'失败恢复后普通入队');
 await wait(250);
 check(!chat().queuePaused,'空队列的历史失败导致新入队任务暂停');
 check(chat().messages.find(m=>m.id===ordinary.id)?.status==='thinking'&&queued(afterFailure.id),'普通入队打断了正在执行的任务');
 await until(()=>completed('TASK_STREAM')&&completed('TASK_E'),'原任务成功后自动执行新队列');
 await state().send('TASK_RETRY',[],{sessionId:'ui-chat',retryMessageId:failedId});
 await until(()=>completed('TASK_RETRY'),'在原位置重新执行');
 const users=chat().messages.filter(m=>m.role==='user').map(text);
 check(users.join(',')==='TASK_A,TASK_B,TASK_HOLD,TASK_G,TASK_HOLD,TASK_RETRY,TASK_STREAM,TASK_E','重试改变用户消息顺序或重复用户消息');
 const retryIndex=chat().messages.findIndex(m=>m.id===failedId);
 check(chat().messages[retryIndex+1].role==='assistant'&&text(chat().messages[retryIndex+1]).includes('NATIVE_QUEUE_RESULT_TASK_RETRY'),'重试回复没有在原位置输出');
 // An imported paused queue can coexist with an ordinary turn. The actual
 // Continue button must wait for that turn, while Send Now remains explicit.
 const previousStreams=chat().messages.filter(m=>m.role==='assistant'&&text(m).includes('NATIVE_QUEUE_RESULT_TASK_STREAM')).length;
 void state().send('TASK_STREAM');
 const duringResume=await until(()=>{
  const streams=chat().messages.filter(m=>m.role==='assistant'&&text(m).includes('NATIVE_QUEUE_RESULT_TASK_STREAM'));
  return streams.length>previousStreams&&streams.at(-1).status==='thinking'?streams.at(-1):null;
 },'继续队列场景启动普通任务');
 const resumeMessage={id:'resume-wait',role:'user',name:'你',time:Date.now(),blocks:[{id:'resume-body',type:'text',text:'TASK_C'}],contextIds:[],mentionIds:[]};
 state().update({sessions:state().sessions.map(s=>s.id==='ui-chat'?{...s,queuedMessages:[resumeMessage]}:s)});
 check(await state().editQueued('ui-chat',resumeMessage.id,'TASK_C'),'准备待确认队列');
 await until(()=>chat().queuePaused&&document.querySelector('.queue-resume'),'显示队列继续入口');
 await wait(250);
 check(chat().messages.find(m=>m.id===duringResume.id)?.status==='thinking','暂停调度误停了独立任务');
 document.querySelector('.queue-resume').click();
 await until(()=>!chat().queuePaused,'点击继续队列');await wait(250);
 check(chat().messages.find(m=>m.id===duringResume.id)?.status==='thinking'&&queued(resumeMessage.id),'继续队列抢占了独立任务');
 await until(()=>chat().messages.find(m=>m.id===duringResume.id)?.status==='completed'&&completed('TASK_C'),'继续队列等待原任务成功后自动接续');
 // Import the old renderer-owned format through the actual store action.
 const legacy={...chat(),id:'legacy-chat',name:'旧队列迁移',messages:[],nativeIds:{},status:'idle',queuedMessages:['TASK_C','TASK_G'].map((task,index)=>({id:'legacy-'+index,role:'user',name:'你',time:123+index,blocks:[{id:'legacy-body-'+index,type:'text',text:task}],contextIds:[],mentionIds:[]})),queueVersions:undefined,queueStateSequence:undefined,queuePaused:undefined};
 state().update({sessions:[...state().sessions,legacy],activeSession:legacy.id});
 check(await state().editQueued(legacy.id,'legacy-0','TASK_C'),'旧队列迁移后无法编辑');
 await until(()=>state().sessions.find(s=>s.id===legacy.id)?.queuePaused,'旧队列迁移等待确认');
 const nativeLegacy=(await call('host_queue_snapshot')).entries.filter(e=>e.sessionId===legacy.id);
 check(nativeLegacy.length===2&&nativeLegacy.every(e=>e.status==='queued'),'旧队列未完整迁移或未经确认自动执行');
 check(state().sessions.find(s=>s.id===legacy.id).queuedMessages.every(m=>m.hostQueued&&m.time>=123),'迁移丢失消息元数据');
 await until(()=>document.querySelector('.queue-resume'),'暂停队列继续按钮');
 check(document.querySelector('.queue-pause-notice').textContent.includes('队列已暂停'),'暂停状态没有独立提示');
 document.querySelector('.queue-resume').click();
 await until(async()=>(await call('host_queue_snapshot')).entries.filter(e=>e.sessionId===legacy.id).every(e=>e.status==='completed'),'显式确认之后宿主完成迁移队列');
 await state().save();
 // Click the actual message cards, then read through the saved session-scoped
 // native source endpoint. A thumbnail data URL is deliberately absent.
 const image=await call('import_attachment',{sessionId:'ui-chat',name:'click-preview.png',data:${JSON.stringify(imageData)}});
 const note=await call('import_attachment',{sessionId:'ui-chat',name:'click-preview.md',data:btoa('# CLICK_NATIVE_SOURCE_OK')});
 delete image.preview;
 state().update({activeSession:'ui-chat',activeWorkspace:'project',sessions:state().sessions.map(s=>s.id==='ui-chat'?{...s,messages:[...s.messages,{id:'preview-message',role:'user',name:'你',time:Date.now(),blocks:[{id:'preview-text',type:'text',text:'附件点击验收'}],attachments:[image,note]}]}:s)});
 await state().save();
 await until(()=>document.querySelector('[aria-label="预览附件 click-preview.png"]'),'图片卡片入口');
 document.querySelector('[aria-label="预览附件 click-preview.png"]').click();
 await until(()=>document.querySelector('.image-viewer img')?.naturalWidth>0,'原生会话图片解码');
 document.querySelector('[aria-label="关闭图片预览"]').click();
 await until(()=>!document.querySelector('.image-viewer'),'关闭会话图片');
 openSources('ui-chat',image.id);
 await until(()=>[...document.querySelectorAll('.source-viewer img')].some(i=>i.complete&&i.naturalWidth>0),'原生来源图片解码');
 check(document.querySelector('.source-viewer')?.textContent.includes('click-preview.png'),'图片没有关联到正确来源');
 const fullscreen=await until(()=>document.querySelector('[aria-label="全屏查看图片"]:not([disabled])'),'全屏预览入口');
 fullscreen.click();
 const title=await until(()=>document.querySelector('.image-viewer h2'),'全屏文件名');
 check(title.textContent==='click-preview.png'&&title.getBoundingClientRect().left>=84,'全屏标题侵入 macOS 窗口按钮区域');
 const close=document.querySelector('[aria-label="关闭图片预览"]');
 check(close.getBoundingClientRect().left>=title.getBoundingClientRect().right,'全屏关闭按钮与标题重叠');
 close.click();
 await until(()=>!document.querySelector('.image-viewer'),'关闭图片预览');
 document.querySelector('[aria-label="预览附件 click-preview.md"]').click();
 await until(()=>document.querySelector('.source-viewer')?.textContent.includes('CLICK_NATIVE_SOURCE_OK'),'文件卡片读取并渲染真实 Markdown');
 await post('/progress',{phase:'attachment-preview',image:true,markdown:true,thumbnailRequired:false});
 const logs=await call('collect_client_logs',{start:Date.now()-600000,end:Date.now()});
 const preparations=logs.text.split('\\n').filter(Boolean).map(line=>JSON.parse(line)).filter(r=>r.event==='native_ok'&&['host_prepare_single','host_prepare_single_fast'].includes(r.operation)).map(r=>({operation:r.operation,durationMs:r.durationMs}));
 check(preparations.some(r=>r.operation==='host_prepare_single_fast'),'长会话没有走二进制准备入口');
 check(preparations.length>=5,'普通回话和队列没有走共享原生准备');
 await post('/result',{passed:true,engine:'actual macOS WebKit App/store/TaskTray',composerClearsOnSend:true,composerQueuesByButtonAndEnter:true,composerRemovesQuote:true,fullscreenTitleClearance:true,attachmentCardImagePreview:true,attachmentCardMarkdownPreview:true,realStoreInit:true,webviewReload:true,queueProjection:true,uiEditing:true,nativeDelete:true,immediateGuidance:true,messageOrder:true,fileChanges:true,historicalRetry:true,legacyMigration:true,emptyFailurePauseCleared:true,normalEnqueuePreservesActiveRun:true,pausedQueuePreservesOrdinaryRun:true,resumeWaitsForActiveRun:true,automaticQueueContinuation:true,sharedNativePreparation:true,preparations});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-3500)});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: join(temp, "frontend"), emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "queue-ui-native-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(temp, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier: "studio.lumo.qa.host-queue-ui",
      build: { beforeBuildCommand: "", frontendDist: join(temp, "frontend") },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [{ label: "main", title: "Lumo 队列界面原生验收", width: 1080, height: 760 }],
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
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("native queue UI timeout")), 90000)),
    ),
  ]).finally(() => clearTimeout(timer));
  const turns = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((e) => e.kind === "turn");
  await writeFile(
    resolve(output, "last-report.json"),
    JSON.stringify(
      { ...report, turns: turns.map((t) => ({ task: t.task, prompt: t.prompt })) },
      null,
      2,
    ),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  const guided = turns.find((t) => t.task === "TASK_G");
  assert(
    guided?.prompt.includes("原任务：") &&
      guided.prompt.includes("TASK_HOLD") &&
      guided.prompt.includes("不得将原任务缩减为只处理最新消息"),
    "native immediate resume lost original work",
  );
  const evidence = {
    ...report,
    guidanceObjectivePreserved: true,
    turns: turns.map((t) => ({ task: t.task, pid: t.pid })),
    checkedAt: new Date().toISOString(),
  };
  await writeFile(join(output, "result.json"), JSON.stringify(evidence, null, 2));
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.deepEqual(
    turns.map((t) => t.task),
    [
      "TASK_A",
      "TASK_B",
      "TASK_HOLD",
      "TASK_G",
      "TASK_HOLD",
      "TASK_RETRY",
      "TASK_STREAM",
      "TASK_E",
      "TASK_RETRY",
      "TASK_STREAM",
      "TASK_C",
      "TASK_C",
      "TASK_G",
    ],
  );
  const retry = turns.filter((t) => t.task === "TASK_RETRY").at(-1);
  assert(!retry.prompt.includes("TASK_E"), "historical retry leaked later context");
  console.log("PASS", evidence);
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
