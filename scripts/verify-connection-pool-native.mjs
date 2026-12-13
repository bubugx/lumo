import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, writeFile, readFile, rm, readdir, symlink } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/deploy/connection-pool-native");
const identifier = "studio.lumo.qa.connection-pool";
await rm(join(homedir(), ".lumo/instances", identifier), { recursive: true, force: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-pool-native-"));
const project = join(temp, "project");
await mkdir(project);
const emptyAccount = join(temp, "empty-account");
await mkdir(emptyAccount);
await writeFile(join(project, "notes.md"), "# Native context pool test\n");
for (const args of [
  ["init"],
  ["config", "user.name", "QA"],
  ["config", "user.email", "qa@example.test"],
  ["add", "."],
  ["commit", "-m", "baseline"],
])
  execFileSync("git", args, { cwd: project, stdio: "ignore" });
const generation = crypto.randomUUID();
const release = join(homedir(), ".lumo/instances", identifier, "cli/codex/releases", generation);
await mkdir(join(release, "bin"), { recursive: true });
await symlink(process.execPath, join(release, "bin/node"));
await writeFile(
  join(release, ".lumo-generation.json"),
  JSON.stringify({
    schema: 1,
    agentId: "codex",
    generation,
    createdAt: Math.floor(Date.now() / 1000),
    retiredAt: null,
  }),
);
const log = join(temp, "peer.jsonl");
const agent = {
  id: "codex",
  name: "连接复用验收",
  command: join(release, "bin/node"),
  args: [resolve("apps/desktop/tests/fixtures/connection-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_CONNECTION_LOG: log, CODEX_HOME: emptyAccount },
};
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (req.url === "/generation-usage") {
    const records = await Promise.all(
      (await readdir(release))
        .filter((n) => n.startsWith(".use-"))
        .map(async (n) => JSON.parse(await readFile(join(release, n), "utf8"))),
    );
    res.end(JSON.stringify(records));
    return;
  }
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(raw));
  else console.log("PROGRESS", raw);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent}from'./lib/store';import{initial}from'./lib/hub-defaults';import{createHostStream}from'./lib/host-stream';import{call}from'./lib/bridge';import{listen}from'@tauri-apps/api/event';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(value,label)=>{if(!value)throw Error(label)},state=()=>useHub.getState();
const until=async(fn,label)=>{for(let i=0;i<400;i++){if(await fn())return;await wait(30);}throw Error('等待超时：'+label)};
const post=(path,value)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});
(async()=>{try{
 const connections=[];
 await listen('agent-event',event=>{if(event.payload.kind==='connection')connections.push(event.payload)});
 useHub.setState({...initial,ready:true,init:async()=>{},detect:async()=>{},scan:async()=>{},agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'连接验收',path:${JSON.stringify(project)}}],sessions:[{id:'qa',name:'连接复用验收',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'qa',activeWorkspace:'project',petEnabled:false,sidebarCollapsed:true,tool:null});
 const stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:error=>{throw error}});
 await listen('host-event',event=>stream.receive(event.payload));stream.startPolling(100);
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 for(const prompt of ['COLD','WARM']){
   await state().send(prompt);await stream.sync();
   check(state().sessions[0].messages.filter(message=>message.role==='assistant').at(-1)?.status==='completed','本轮任务未完成：'+prompt);
   await wait(350);
 }
 await until(()=>connections.length>=2,'连接事件');
 const pooledUsage=await(await post('/generation-usage',{})).json();
 check(pooledUsage.some(item=>item.child===connections[1].data.pid&&!item.pending),'空闲保活没有持有实际版本许可');
 check(connections[0].data.reused===false&&connections[1].data.reused===true,'第二轮没有复用');
 check(connections[0].data.pid===connections[1].data.pid&&connections[0].data.connectionId===connections[1].data.connectionId,'复用启动了另一个进程');
 const answers=state().sessions[0].messages.filter(message=>message.role==='assistant');
 check(answers[0].blocks.some(block=>block.text==='POOL_OUTPUT_1')&&answers[1].blocks.some(block=>block.text==='POOL_OUTPUT_2'),'回复串入前一轮');
 state().update({sessions:state().sessions.map(session=>({...session,permissionMode:'ask'}))});
 await state().send('CHANGED_PERMISSION');await stream.sync();await wait(350);
 check(connections[2].data.reused===false&&connections[2].data.connectionId!==connections[1].data.connectionId,'权限修改仍复用旧连接');
 await state().send('FAIL');await stream.sync();await wait(100);
 check(state().sessions[0].messages.filter(message=>message.role==='assistant').at(-1)?.status==='error','失败状态丢失');
 await state().send('RECOVER');await stream.sync();await wait(350);
 check(connections[4].data.reused===false,'失败连接进入空闲池');
 await state().send('CRASH');await stream.sync();await wait(100);
 check(state().sessions[0].messages.filter(message=>message.role==='assistant').at(-1)?.status==='error','子进程退出没有失败回执');
 await state().send('AFTER_CRASH');await stream.sync();await wait(350);
 check(connections[6].data.reused===false,'已退出连接仍被复用');
 const previousAssistant=state().sessions[0].messages.filter(message=>message.role==='assistant').at(-1)?.id;
 const holding=state().send('HOLD');await until(()=>{const current=state().sessions[0].messages.filter(message=>message.role==='assistant').at(-1);return current?.id!==previousAssistant&&current?.status==='thinking'&&current.blocks.some(block=>block.text?.startsWith('POOL_OUTPUT_'));},'实际 HOLD 活跃轮次');
 await state().stop();await holding;await wait(100);
 await state().send('AFTER_CANCEL');await stream.sync();await wait(350);
 check(connections.at(-1).data.reused===false,'取消后仍复用');
 const expiredPid=connections.at(-1).data.pid;
 await post('/progress',{stage:'idle-ttl',seconds:122});await wait(122000);
 const expiredUsage=await(await post('/generation-usage',{})).json();
 check(!expiredUsage.some(item=>item.child===expiredPid),'到期子进程退出后仍保留版本占用');
 await state().send('AFTER_IDLE');await stream.sync();await wait(350);
 check(connections.at(-1).data.reused===false&&connections.at(-1).data.pid!==expiredPid,'空闲连接未到期回收');
 stream.stop();await post('/result',{passed:true,sameProcess:true,runEventsSeparate:true,permissionInvalidation:true,errorEviction:true,crashEviction:true,cancelEviction:true,idleTtlEviction:true,expiredPid,realNativeBridgeBothTurns:true,managedGenerationProtectedWhilePooled:true,generationLeaseReleasedAfterExpiry:true,connections:connections.map(event=>({runId:event.runId,...event.data})),engine:${JSON.stringify(`actual ${process.platform} ${process.arch} WebKit`)}});
}catch(error){await post('/result',{passed:false,error:String(error)+' '+String(error.stack||''),body:document.body.innerText.slice(-3500)});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "pool-native-entry",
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
      app: {
        windows: [{ label: "main", title: "Lumo 连接复用原生验收", width: 1280, height: 900 }],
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
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("Native build " + code))));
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
      (_, reject) => (timer = setTimeout(() => reject(Error("native pool test timeout")), 260000)),
    ),
  ]).finally(() => clearTimeout(timer));
  if (!report.passed) {
    await writeFile(
      "work/agent-install-research/connection-pool-native-result.json",
      JSON.stringify(report, null, 2),
    );
    assert.fail(JSON.stringify(report));
  }
  const records = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const idle = records.filter((record) => record.kind === "idle-capability");
  assert.ok(
    idle.length >= 2 && idle.every((record) => record.status === 410),
    "Idle capability accepted an operation",
  );
  if (report.passed) {
    let terminated = false;
    try {
      process.kill(report.expiredPid, 0);
    } catch (error) {
      terminated = error.code === "ESRCH";
    }
    assert.equal(terminated, true, "Expired idle child process still running");
  }
  const host = new DatabaseSync(
    join(homedir(), ".lumo/instances", identifier, "host-runtime", "host.sqlite"),
    { readOnly: true },
  );
  const binding = host
    .prepare("SELECT ledger FROM task_checkpoint_activities WHERE session_id='qa' LIMIT 1")
    .get();
  host.close();
  assert.ok(binding?.ledger, "Actual Git worktree admission was not recorded");
  const ledger = new DatabaseSync(binding.ledger, { readOnly: true });
  assert.equal(ledger.prepare("SELECT epoch FROM native_epoch WHERE id=1").get().epoch, 0);
  assert.ok(
    ledger
      .prepare(
        "SELECT count(*) AS count FROM native_contexts WHERE thread='persistent-thread' AND epoch=0",
      )
      .get().count > 0,
    "Actual native thread was not registered",
  );
  ledger.close();
  const final = {
    ...report,
    idleCapabilityDenied: true,
    gitWorktree: true,
    nativeContextRegistered: true,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/agent-install-research/connection-pool-native-result.json",
    JSON.stringify(final, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", final);
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
