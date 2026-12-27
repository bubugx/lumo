import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/deploy/host-queue-native");
await rm(join(homedir(), ".lumo/instances/studio.lumo.qa.host-queue"), {
  recursive: true,
  force: true,
});
const temp = await mkdtemp(join(tmpdir(), "lumo-host-queue-"));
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
let native,
  restarts = 0;
const launch = () =>
  spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const chunk of req) data += chunk;
  res.end("ok");
  if (req.url === "/restart-ready") {
    restarts++;
    const previous = native;
    previous.once("exit", () => {
      native = launch();
    });
    previous.kill("SIGKILL");
    return;
  }
  if (req.url === "/result") finish(JSON.parse(data));
  else console.log("PROGRESS", data);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "队列原生验收",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/queue-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_QUEUE_LOG: log, LUMO_QA_QUEUE_PROJECT: project },
};
const source = `
import{call}from'./lib/bridge';
const check=(v,m)=>{if(!v)throw Error(m)},wait=ms=>new Promise(r=>setTimeout(r,ms));
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const until=async(fn,label)=>{for(let i=0;i<300;i++){const result=await fn();if(result)return result;await wait(40);}throw Error('等待超时：'+label)};
const snapshot=()=>call('host_queue_snapshot');
const entry=async id=>(await snapshot()).entries.find(e=>e.messageId===id);
const args=(id,task)=>({commandId:'native-schedule-'+id,sessionId:'queue-chat',message:{id,role:'user',name:'你',time:1,blocks:[{id:'body-'+id,type:'text',text:task}]},spec:{request:{runId:'native-run-'+id,sessionId:'queue-chat',agent:${JSON.stringify(agent)},cwd:${JSON.stringify(project)},prompt:task,instructions:'隔离队列验收',profile:null,resumeId:null,mcpServers:[],attachments:[],knowledgePaths:[],permissionMode:'full'},assistant:{id:'assistant-'+id,role:'assistant',name:'验收 Agent',agentId:'codex',runId:'native-run-'+id,nativeKey:'codex/default',blocks:[],time:1,status:'thinking'},resumePrompt:task}});
(async()=>{try{
 document.getElementById('root').innerHTML='<main style="font:14px system-ui;padding:24px">正在验证宿主持久队列与界面重载…</main>';
 if(localStorage.getItem('queue-crash-stage')==='waiting'&&localStorage.getItem('queue-crash-project')===${JSON.stringify(project)}){
  const interrupted=await until(async()=>{const e=await entry('crash');return e?.status==='interrupted'?e:null},'宿主重启后将运行意图标为中断');
  const after=await snapshot();check(after.sessions.some(s=>s.sessionId==='queue-chat'&&s.paused),'宿主崩溃后队列没有暂停');
  await wait(300);check((await entry('crash')).status==='interrupted','未经确认重跑了中断任务');
  await call('host_queue_control',{commandId:'resume-after-host-crash',sessionId:'queue-chat',action:'resume',messageId:'crash',revision:interrupted.revision});
  await until(async()=>(await entry('crash')).status==='completed','宿主重启后的显式恢复');
  localStorage.removeItem('queue-crash-stage');localStorage.removeItem('queue-crash-project');
  await post('/result',{passed:true,engine:'actual macOS WebKit and native CLI pipes',webviewReload:true,noFrontendDispatcher:true,fifo:true,editingLease:true,idempotentRetry:true,fileChanges:true,pauseAfterFailure:true,explicitResume:true,immediateGuidance:true,hostCrashRecovery:true,noAutomaticRerun:true,liveFileChanges:true});return;
 }

 if(!sessionStorage.getItem('queue-reloaded')){
  const first=args('a','TASK_A');sessionStorage.setItem('first-command',JSON.stringify(first));
  await call('host_queue_schedule',first);await call('host_queue_schedule',args('b','TASK_B'));await call('host_queue_schedule',args('c','TASK_C'));
  await call('host_queue_lease',{sessionId:'queue-chat',messageId:'b',owner:'native-editor',editing:true});
  await until(async()=>(await entry('a')).status==='running','第一轮启动');
  sessionStorage.setItem('queue-reloaded','yes');location.reload();return;
 }
 await until(async()=>(await entry('a')).status==='completed','重载后第一轮由宿主完成');
 check((await entry('b')).status==='queued','编辑租约未阻止自动派发');check((await entry('c')).status==='queued','编辑租约导致后续任务越序');
 await call('host_queue_lease',{sessionId:'queue-chat',messageId:'b',owner:'native-editor',editing:false});
 await until(async()=>(await entry('c')).status==='completed','界面重载后顺序完成所有任务');
 const first=JSON.parse(sessionStorage.getItem('first-command'));await call('host_queue_schedule',first);await wait(180);
 check((await entry('a')).status==='completed','重试旧 IPC 回执复活已完成任务');
 const replay=await call('host_event_replay',{cursor:0,limit:200});
 check(replay.events.filter(e=>e.kind==='queue.turn').map(e=>e.data.entry.messageId).join(',')==='a,b,c','原生 FIFO 输出顺序错误');
 check(replay.events.some(e=>e.kind==='queue.files'&&e.data.files.some(f=>f.path==='notes.md')),'宿主没有记录真实文件变更');
 check(replay.events.filter(e=>e.kind==='agent.text'&&e.commandId==='native-run-b').some(e=>e.data.text==='NATIVE_QUEUE_RESULT_TASK_B'),'队列缺少 CLI 真实响应');
 await post('/progress',{passed:'界面重载、顺序执行、租约、IPC 重试和真实文件变更'});
 await call('host_queue_schedule',args('fail','TASK_FAIL'));await call('host_queue_schedule',args('e','TASK_E'));
 await until(async()=>(await entry('fail')).status==='error','失败任务对账');
 await wait(450);check((await entry('e')).status==='queued','失败后仍自动执行了后续任务');
 await call('host_queue_control',{commandId:'send-after-failure',sessionId:'queue-chat',action:'send',messageId:'e',revision:0});
 await until(async()=>(await entry('e')).status==='completed','失败后显式继续');
 await call('host_queue_schedule',args('hold','TASK_HOLD'));await call('host_queue_schedule',args('g','TASK_G'));
 await until(async()=>{const r=await call('host_event_replay',{cursor:0,limit:500});return r.events.some(e=>e.kind==='agent.text'&&e.commandId==='native-run-hold')},'等待真实执行中的 HOLD');
 await call('host_queue_control',{commandId:'interrupt-and-send',sessionId:'queue-chat',action:'send',messageId:'g',revision:0});
 await until(async()=>(await entry('g')).status==='completed','引导消息中断并接续');
 check((await entry('hold')).status==='cancelled','引导消息没有中断原任务');
 check((await call('host_queue_list')).length===0,'执行完成后队列仍有残留');
 await call('host_queue_schedule',args('stream','TASK_STREAM'));
 await until(async()=>{const replay=await call('host_event_replay',{cursor:0,limit:500});return replay.events.some(e=>e.kind==='queue.files'&&e.data.runId==='native-run-stream'&&e.data.files.some(f=>f.path==='stream.md'))},'执行中真实文件变更');
 check((await entry('stream')).status==='running','文件变更只在执行完成之后出现');
 await until(async()=>(await entry('stream')).status==='completed','流式文件变更任务完成');
 localStorage.setItem('queue-crash-project',${JSON.stringify(project)});localStorage.setItem('queue-crash-stage','waiting');
 await call('host_queue_schedule',args('crash','TASK_CRASH'));
 await until(async()=>{const r=await call('host_event_replay',{cursor:0,limit:500});return r.events.some(e=>e.kind==='agent.text'&&e.commandId==='native-run-crash')},'宿主崩溃前在途输出');
 await post('/restart-ready',{});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||'')});}})();`;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "queue-native-entry",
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
      identifier: "studio.lumo.qa.host-queue",
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 宿主队列验收", width: 920, height: 700 }] },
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
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("native queue timeout")), 90000)),
    ),
  ]).finally(() => clearTimeout(timer));
  const turns = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((e) => e.kind === "turn");
  const evidence = {
    ...report,
    turns: turns.map((t) => ({ task: t.task, pid: t.pid })),
    checkedAt: new Date().toISOString(),
  };
  await mkdir("work/agent-install-research", { recursive: true });
  await writeFile(
    "work/agent-install-research/host-queue-native-result.json",
    JSON.stringify(evidence, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.deepEqual(
    turns.map((t) => t.task),
    [
      "TASK_A",
      "TASK_B",
      "TASK_C",
      "TASK_FAIL",
      "TASK_E",
      "TASK_HOLD",
      "TASK_G",
      "TASK_STREAM",
      "TASK_CRASH",
      "TASK_CRASH",
    ],
  );
  assert.equal(restarts, 1);
  console.log("PASS", evidence);
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
