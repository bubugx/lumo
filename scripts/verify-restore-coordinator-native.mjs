import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  rm,
  realpath,
} from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// All mutations use production IPC and UI against an isolated native App.
// The CLI is a persistent protocol fixture; no external account is modified.
const seedScenario = process.env.LUMO_QA_SEED_RECOVERY === "1";
const identifier = seedScenario
  ? "studio.lumo.qa.seed-recovery"
  : "studio.lumo.qa.restore-coordinator";
const output = resolve("work/deploy/restore-coordinator-native");
const root = join(homedir(), ".lumo/instances", identifier);
await rm(root, { recursive: true, force: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-restore-coordinator-"));
const project = join(temp, "project"),
  log = join(temp, "turns.jsonl"),
  history = join(temp, "native-history.json");
const pause = join(temp, "pause-next-dispatch");
await mkdir(project);
await writeFile(log, "");
await writeFile(join(project, "notes.md"), "# baseline\n");
await writeFile(join(project, "deleted.txt"), "keep before\n");
for (const args of [
  ["init"],
  ["config", "user.name", "QA"],
  ["config", "user.email", "qa@example.test"],
  ["add", "."],
  ["commit", "-m", "baseline"],
])
  execFileSync("git", args, { cwd: project, stdio: "ignore" });
await writeFile(join(project, "notes.md"), "# 用户已暂存\n");
execFileSync("git", ["add", "notes.md"], { cwd: project });
await writeFile(join(project, "notes.md"), "# 用户未暂存\r\n");
await writeFile(join(project, "original.bin"), Buffer.from([0, 1, 255]));
const originalIndex = await readFile(join(project, ".git/index")),
  originalHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: project,
  }).toString();
const instanceId = randomUUID();
const account = join(root, "agent-state/instances", instanceId, "codex");
await mkdir(account, { recursive: true });
await writeFile(
  join(account, "auth.json"),
  JSON.stringify({
    auth_mode: "chatgpt",
    tokens: {
      account_id: "restore-qa",
      access_token: "synthetic-private-restore-qa",
    },
  }),
);
const agent = {
  id: "codex",
  name: "恢复原生验收",
  instanceId,
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/checkpoint-peer.mjs")],
  protocol: "codex",
  env: {
    LUMO_CHECKPOINT_PROJECT: project,
    LUMO_CHECKPOINT_LOG: log,
    LUMO_CHECKPOINT_HISTORY: history,
    ...(seedScenario ? { LUMO_CHECKPOINT_PAUSE: pause } : {}),
  },
  color: "#777",
};
let finish;
const result = new Promise((done) => (finish = done));
const database = join(root, "host-runtime/host.sqlite");
const query = (sql) =>
  JSON.parse(
    execFileSync(
      "sqlite3",
      [
        "-json",
        pathToFileURL(database).href + "?mode=rw",
        "PRAGMA query_only=ON; " + sql,
      ],
      { encoding: "utf8" },
    ) || "[]",
  );
let restartSession = "";
let seedRun;
let secondIndex;
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const c of req) data += c;
  try {
    if (req.url === "/second-index")
      secondIndex = await readFile(join(project, ".git/index"));
    if (req.url === "/stage") {
      res.end(
        JSON.stringify({
          session: restartSession,
          seed: seedScenario,
          seedRun,
        }),
      );
      return;
    }
    if (req.url === "/pause-seed") await writeFile(pause, "pause");
    if (req.url === "/crash-seed") {
      const rows = query("SELECT document FROM task_checkpoint_seeds").map(
        (r) => JSON.parse(r.document),
      );
      assert.equal(rows.length, 1);
      seedRun = rows[0].run_id;
      restartSession = rows[0].session_id;
      assert.equal(
        query(
          "SELECT status FROM host_commands WHERE command_id='" + seedRun + "'",
        )[0].status,
        "running",
      );
      const calls = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse);
      assert.equal(calls.filter((c) => c.kind === "turn").length, 1);
      assert.equal(calls.filter((c) => c.kind === "unacknowledged").length, 1);
      res.end("ok");
      native.once("exit", () => {
        native = launchNative();
      });
      native.kill("SIGKILL");
      return;
    }
    if (req.url === "/crash-applied") {
      const pending = query(
        "SELECT document FROM task_checkpoint_restores WHERE state='files-applied'",
      ).map((r) => JSON.parse(r.document));
      assert.equal(pending.length, 1);
      restartSession = pending[0].session_id;
      assert.equal(
        await readFile(join(project, "notes.md"), "utf8"),
        "# 用户恢复之后的编辑\n",
      );
      res.end("ok");
      native.once("exit", () => {
        native = launchNative();
      });
      native.kill("SIGKILL");
      return;
    }
    if (req.url === "/verify-compensated") {
      assert.equal(
        await readFile(join(project, "notes.md"), "utf8"),
        "# Agent 更新\n\n执行后的内容\n",
      );
      assert.equal(
        await readFile(join(project, "created.txt"), "utf8"),
        "created\n",
      );
      await assert.rejects(readFile(join(project, "deleted.txt")), {
        code: "ENOENT",
      });
      assert.ok(secondIndex);
      assert.deepEqual(
        await readFile(join(project, ".git/index")),
        secondIndex,
      );
      const restored = query(
        "SELECT document FROM task_checkpoint_restores",
      ).map((r) => JSON.parse(r.document));
      assert.equal(restored.length, 2);
      assert.equal(restored.filter((r) => r.compensated).length, 1);
    }
    if (req.url === "/verify-restored") {
      assert.deepEqual(
        await readFile(join(project, "notes.md")),
        Buffer.from("# 用户未暂存\r\n"),
      );
      assert.deepEqual(
        await readFile(join(project, ".git/index")),
        originalIndex,
      );
      assert.deepEqual(
        await readFile(join(project, "original.bin")),
        Buffer.from([0, 1, 255]),
      );
      assert.equal(
        await readFile(join(project, "deleted.txt"), "utf8"),
        "keep before\n",
      );
      await assert.rejects(readFile(join(project, "created.txt")), {
        code: "ENOENT",
      });
      assert.equal(
        execFileSync("git", ["rev-parse", "HEAD"], { cwd: project }).toString(),
        originalHead,
      );
      const intents = query(
        "SELECT document FROM task_checkpoint_restores",
      ).map((r) => JSON.parse(r.document));
      assert.equal(intents.length, 1);
      assert.equal(intents[0].phase, "published");
      assert.equal(intents[0].completed, true);
      const ledger = query(
        "SELECT ledger FROM task_checkpoint_activities LIMIT 1",
      )[0].ledger;
      const active = JSON.parse(
        execFileSync(
          "sqlite3",
          [
            "-json",
            ledger,
            "PRAGMA query_only=ON; SELECT * FROM restores WHERE active=1",
          ],
          { encoding: "utf8" },
        ) || "[]",
      );
      assert.equal(active.length, 0);
      await writeFile(join(project, "notes.md"), "# 用户恢复之后的编辑\n");
    }
    if (req.url === "/verify-later")
      assert.equal(
        await readFile(join(project, "notes.md"), "utf8"),
        "# 用户恢复之后的编辑\n",
      );
    res.end("ok");
  } catch (error) {
    console.error("CHECK FAILED", req.url, error);
    res.statusCode = 500;
    res.end(String(error));
  }
  if (req.url === "/result") finish(JSON.parse(data));
  else console.log("PROGRESS", req.url, data);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
// Lumo history can predate the current native context. Restoring its first
// native turn yields an empty fork that needs the one-shot history insertion.
const initialMessages = seedScenario
  ? [
      {
        id: "prior-user",
        name: "你",
        time: Date.now() - 2000,
        role: "user",
        created: 1,
        status: "completed",
        blocks: [{ id: "prior-u", type: "text", text: "已有 Lumo 历史" }],
      },
      {
        id: "prior-assistant",
        name: "Agent",
        time: Date.now() - 1000,
        role: "assistant",
        created: 2,
        status: "completed",
        blocks: [
          {
            id: "prior-a",
            type: "text",
            text: "保留历史，按当前用户请求执行。",
          },
        ],
      },
    ]
  : [];
const source = `
import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,syncHostProjection}from'./lib/store';import{call}from'./lib/bridge';import{initializeTheme}from'./lib/theme';import'./styles.css';import'./theme.css';import'./pet.css';import'./onboarding.css';import'./quick-starts.css';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const state=()=>useHub.getState(),wait=ms=>new Promise(r=>setTimeout(r,ms));
const check=(v,m)=>{if(!v)throw Error(m)};
const post=(p,v)=>fetch(${JSON.stringify(endpoint)}+p,{method:'POST',body:JSON.stringify(v)});
const until=async(fn,label)=>{for(let i=0;i<600;i++){const r=await fn();if(r)return r;await wait(30);}throw Error('等待超时：'+label+' / '+state().notice)};
(async()=>{try{
 useHub.setState({detect:async()=>{},scan:async()=>{},petEnabled:false});await state().init();
 const stage=await (await post('/stage',{})).json();
 if(stage.session && stage.seed) {
  useHub.setState({ready:true,init:async()=>{},sidebarCollapsed:false,tool:null,detections:[{id:'codex',installed:true}]});
  createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
  const pending=await call('task_checkpoint_seed_pending');check(pending.length===1&&pending[0].runId===stage.seedRun,'重启丢失不确定发送记录');
  const receipt=await call('host_command_receipt',{commandId:stage.seedRun});check(receipt.status==='interrupted','未在实际运行中强退');
  const record=pending[0],before=JSON.stringify(state().sessions.find(s=>s.id===stage.session).messages);
  const entry=await until(()=>document.querySelector('[aria-label^="工作区恢复 ·"]'),'首次任务恢复入口');entry.click();
  const button=text=>[...document.querySelectorAll('.checkpoint-recovery-modal button')].find(b=>b.textContent===text);
  await until(()=>button('停止使用此原生上下文'),'显式处理不确定原生上下文');button('停止使用此原生上下文').click();
  await until(()=>button('保留现场'),'取消确认');button('保留现场').click();
  check((await call('task_checkpoint_seed_pending')).length===1,'取消仍然处理了记录');
  let rejected=false;try{await call('task_checkpoint_seed_detach',{...record,sessionId:'foreign'});}catch{rejected=true;}check(rejected,'中断处理接口未检查归属');
  button('停止使用此原生上下文').click();await until(()=>button('已核对，停止使用'),'明确确认按钮');button('已核对，停止使用').click();
  await until(async()=>!(await call('task_checkpoint_seed_pending')).length,'显式停止原生上下文');
  await syncHostProjection();
  const updated=state().sessions.find(s=>s.id===stage.session);check(!Object.keys(updated.nativeIds).length,'原生ID未清除');
  check(JSON.stringify(updated.messages)===before,'处理改写了原始历史');
  const head=await call('host_event_head');await call('task_checkpoint_seed_detach',record);check(await call('host_event_head')===head,'重复处理产生事件');
  await until(()=>!document.querySelector('.checkpoint-recovery-modal'),'完成后移除恢复入口');
  state().update({activeSession:stage.session});await state().send('核对现场后手动继续');
  await until(()=>state().sessions.find(s=>s.id===stage.session)?.messages.some(m=>m.role==='assistant'&&m.runId&&m.status==='completed'),'新上下文手动继续成功');
  check((await call('task_checkpoint_seed_pending')).length===0,'新上下文再次补入旧任务');
  await post('/result',{passed:true,engine:${JSON.stringify(`actual ${process.platform} ${process.arch} WebKit / production App and IPC / persistent native CLI fixture`)},uncertainDispatchDurable:true,actualSigkillRestart:true,noAutomaticReplay:true,explicitConfirmCancel:true,ownershipValidated:true,historyUnmodified:true,oldNativeIdCleared:true,idempotentDetach:true,freshContextManualTask:true});return;
 }
 if(stage.session) {
  useHub.setState({ready:true,init:async()=>{},sidebarCollapsed:false,tool:null});
  createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
  const pending=await call('task_checkpoint_restores');check(pending.length===1&&pending[0].phase==='recovery-required','宿主重启未保留恢复保护');
  let rejected=false;try{await call('terminal_open',{cwd:${JSON.stringify(project)},id:'blocked-after-restore-crash',sessionId:'qa'});}catch{rejected=true;}check(rejected,'重启后不确定恢复仍允许终端');
  const original=stage.session;
  state().update({sessions:state().sessions.filter(s=>s.id!==original),activeSession:'qa'});await syncHostProjection();
  const recovery=await until(()=>document.querySelector('[aria-label^="工作区恢复 ·"]'),'独立救援入口');recovery.click();
  const button=text=>[...document.querySelectorAll('.checkpoint-recovery-modal button')].find(b=>b.textContent===text);
  await until(()=>button('救援补偿'),'救援补偿按钮');
  check(document.querySelector('.checkpoint-recovery-modal').textContent.includes('原会话已移除'),'删除原会话后无法处理恢复');
  button('救援补偿').click();await until(()=>button('确认补偿'),'明确确认补偿');button('确认补偿').click();
  await until(async()=>!(await call('task_checkpoint_restores')).length,'补偿释放保护');
  await until(()=>!document.querySelector('.checkpoint-recovery-modal'),'补偿完成关闭救援窗口');
  const verified=await post('/verify-compensated',{});check(verified.ok,await verified.text());
  await call('terminal_open',{cwd:${JSON.stringify(project)},id:'restored-worktree-pty',sessionId:'qa'});await call('terminal_close',{id:'restored-worktree-pty'});
  await post('/result',{passed:true,engine:${JSON.stringify(`actual ${process.platform} ${process.arch} WebKit / production App / public IPC / persistent native CLI fixture`)},publicConfirmUi:true,rawIndexAndFilesRestored:true,originalUntrackedPreserved:true,originalHistoryPreserved:true,exactNativeForkPublished:true,noModelTurnDuringRestore:true,sourceNativeInvalidated:true,crossInstanceProtectionReleased:true,idempotentRetry:true,laterEditPreserved:true,publishedCompensationRejected:true,sessionOwnership:true,restoredSessionSelectable:true,pendingRecoveryCleared:true,actualSigkillRestart:true,explicitRescueUi:true,deletedSourceRescueReachable:true,realFilesCompensated:true,blockedPtyBeforeRescue:true});
  return;
 }
 useHub.setState({ready:true,init:async()=>{},agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],profiles:[],resources:[],roles:[],plugins:[],providerInstances:[{id:${JSON.stringify(instanceId)},agentId:'codex',name:'隔离账号',createdAt:Date.now()}],workspaces:[{id:'project',name:'恢复项目',path:${JSON.stringify(project)}}],sessions:[{id:'qa',name:'联合恢复验收',workspaceId:'project',agentId:'codex',providerInstanceId:${JSON.stringify(instanceId)},mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:${JSON.stringify(initialMessages)},status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'qa',activeWorkspace:'project',activityFloatEnabled:false,sidebarCollapsed:false,tool:null});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await state().send('执行检查点验收');
 const assistant=await until(()=>state().sessions[0].messages.find(m=>m.role==='assistant'&&m.runId&&m.status==='completed'),'原生任务完成');
 await until(async()=>{const records=await call('task_checkpoint_list',{sessionId:'qa',runId:assistant.runId});return records.length===2&&records.every(r=>r.state==='captured')},'完整检查点');
 await syncHostProjection();
 const args={sessionId:'qa',runId:assistant.runId};
 const preflight=await call('task_checkpoint_preflight',args);check(preflight.fileReady&&preflight.conversationReady,JSON.stringify(preflight));
 const trigger=await until(()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='检查点'),'检查点按钮');trigger.click();
 const find=text=>[...document.querySelectorAll('.checkpoint-modal button')].find(b=>b.textContent===text);
 await until(()=>find('检查恢复条件'),'恢复检查按钮');find('检查恢复条件').click();
 await until(()=>find('恢复到本轮之前')&&!find('恢复到本轮之前').disabled,'检查通过可恢复');
 find('恢复到本轮之前').click();await until(()=>document.querySelector('[role=alertdialog]'),'确认联合恢复');
 check(state().sessions.length===1,'未确认就创建会话');
 find('确认恢复').click();
 await until(()=>document.querySelector('.checkpoint-restore-records')?.textContent.includes('恢复完成'),'UI确认恢复完成');
 await syncHostProjection();
 const records=await call('task_checkpoint_restores',args);check(records.length===1&&records[0].completed,'持久完成回执');
 const restored=state().sessions.find(s=>s.id===records[0].branchSessionId);
 check(restored&&restored.nativeIds&&Object.values(restored.nativeIds)[0].startsWith('fork-'),'未发布实际验证的新原生分支');
 check(state().sessions.find(s=>s.id==='qa').messages.length===${initialMessages.length + 2},'原会话历史被修改');
 check(state().activeSession==='qa','发布抢走当前导航');
 check(Object.keys(state().sessions.find(s=>s.id==='qa').nativeIds).length===0,'原会话上下文未失效');
 check((await call('task_checkpoint_restores')).length===0,'完成后仍提示待处理恢复');
 check((await post('/verify-restored',{})).ok,'文件、索引、原生保护的独立验证失败');
 const beforeHead=await call('host_event_head');
 const repeated=await call('task_checkpoint_restore',{...args,id:records[0].id,fingerprint:preflight.fingerprint});
 check(repeated.completed,'丢失响应重试没有复用原回执');
 await call('task_checkpoint_resolve',{...args,id:records[0].id,action:'publish'});
 check(await call('host_event_head')===beforeHead,'重复调用重新发布了事件');
 check((await post('/verify-later',{})).ok,'重复恢复覆盖了后续编辑');
 let rejected=false;try{await call('task_checkpoint_resolve',{...args,sessionId:'foreign',id:records[0].id,action:'compensate'});}catch{rejected=true;}check(rejected,'救援接口缺少归属检查');
 rejected=false;try{await call('task_checkpoint_resolve',{...args,id:records[0].id,action:'compensate'});}catch{rejected=true;}check(rejected,'已发布恢复仍可补偿');
 const open=find('打开恢复会话');check(open&&!open.disabled,'恢复会话无法打开');open.click();
 await until(()=>state().activeSession===restored.id&&!document.querySelector('.checkpoint-modal'),'切换关闭原检查点弹窗');
 if(${seedScenario}) {
  await post('/pause-seed',{});void state().send('不确定发送验收任务');
  await until(async()=>{const response=await post('/crash-seed',{});return response.ok},'首次任务持久发送后强退');
  return;
 }
 await state().send('恢复分支上的后续任务');
 const second=await until(()=>state().sessions.find(s=>s.id===restored.id)?.messages.find(m=>m.role==='assistant'&&m.status==='completed'),'恢复分支后续原生任务');
 const secondArgs={sessionId:restored.id,runId:second.runId};
 await until(async()=>{const rows=await call('task_checkpoint_list',secondArgs);return rows.length===2&&rows.every(r=>r.state==='captured')},'第二轮检查点');
 await syncHostProjection();
 const secondCheck=await call('task_checkpoint_preflight',secondArgs);check(secondCheck.fileReady&&secondCheck.conversationReady,JSON.stringify(secondCheck));
 check((await post('/second-index',{})).ok,'第二轮暂存区保存失败');
 const interrupted=await call('task_checkpoint_restore',{...secondArgs,id:crypto.randomUUID(),fingerprint:secondCheck.fingerprint});
 check(interrupted.phase==='files-applied'&&!interrupted.completed,'中断位置不在持久写入后发布前');
 check((await post('/crash-applied',{})).ok,'未能模拟实际进程退出');
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-5000)});}})();`;
let native;
const launchNative = () =>
  spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "restore-native-entry",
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
        windows: [
          {
            label: "main",
            title: "Lumo 联合恢复原生验收",
            width: 1220,
            height: 900,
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
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done() : reject(Error("native build " + code)),
    );
  });
  native = launchNative();
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(
          () => reject(Error("native restore timeout")),
          90000,
        )),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    seedScenario
      ? "work/agent-install-research/seed-recovery-native-result.json"
      : "work/agent-install-research/restore-coordinator-native-result.json",
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse);
  assert.equal(
    calls.filter((c) => c.kind === "turn").length,
    2,
    "restore started another model task",
  );
  assert.equal(
    calls.filter((c) => c.kind === "fork").length,
    seedScenario ? 1 : 2,
    "restore forked more than once",
  );
  if (seedScenario) {
    assert.equal(
      calls.filter((c) => c.kind === "unacknowledged").length,
      1,
      "uncertain task replayed",
    );
    const saved = query("SELECT document FROM task_checkpoint_seeds").map((r) =>
      JSON.parse(r.document),
    );
    assert.equal(saved.length, 1);
    assert.equal(saved[0].detached, true);
    assert.equal(saved[0].confirmed_turn, null);
    assert(
      saved[0].texts.some((text) => text.includes("不确定发送验收任务")),
      "original dispatch evidence lost",
    );
  }
  const status = query("SELECT document FROM task_checkpoint_restores").map(
    (r) => JSON.parse(r.document),
  )[0];
  assert.equal(status.fork.goalDetached, true);
  assert.ok(status.rescue.reference);
  assert.equal(status.completed, true);
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
  try {
    const ledger = query(
      "SELECT ledger FROM task_checkpoint_activities LIMIT 1",
    )[0]?.ledger;
    const base = join(homedir(), ".lumo/worktree-runtime");
    if (ledger) {
      assert.ok(ledger.startsWith(base + "/"));
      assert.match(
        ledger.slice(base.length),
        /^\/[a-f0-9]{64}\/activity\.sqlite$/,
      );
      await rm(dirname(ledger), { recursive: true, force: true });
    }
  } catch {}
  await rm(temp, { recursive: true, force: true });
}
