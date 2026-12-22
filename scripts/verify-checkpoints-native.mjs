import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, rm, stat, realpath } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
const output = resolve("work/deploy/checkpoints-native");
await mkdir(resolve("work/agent-install-research"), { recursive: true });
await rm(join(homedir(), ".lumo/instances/studio.lumo.qa.checkpoints"), {
  recursive: true,
  force: true,
});
const temp = await mkdtemp(join(tmpdir(), "lumo-checkpoint-ui-"));
const project = join(temp, "project"),
  log = join(temp, "turns.jsonl");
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
await writeFile(join(project, "original-untracked.bin"), Buffer.from([0, 1, 2, 255]));
const originalIndex = await readFile(join(project, ".git/index"));
const originalHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: project }).toString();
let finish;
const result = new Promise((done) => (finish = done));
let activePtyEvidence = false;
const activityLedgerPath = () => {
  const database = join(
    homedir(),
    ".lumo/instances/studio.lumo.qa.checkpoints/host-runtime/host.sqlite",
  );
  const bindings = JSON.parse(
    execFileSync(
      "sqlite3",
      [
        "-json",
        pathToFileURL(database).href + "?mode=rw",
        "PRAGMA query_only=ON; SELECT ledger FROM task_checkpoint_activities",
      ],
      { encoding: "utf8" },
    ),
  );
  assert.equal(bindings.length, 1);
  return bindings[0].ledger;
};
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const chunk of req) data += chunk;
  if (req.url === "/later-edit")
    await writeFile(join(project, "notes.md"), "# 用户后续编辑，不能覆盖\n");
  if (req.url === "/activity-open") {
    const rows = JSON.parse(
      execFileSync(
        "sqlite3",
        [
          "-json",
          pathToFileURL(activityLedgerPath()).href + "?mode=rw",
          "PRAGMA query_only=ON; SELECT state,end_sequence FROM activities WHERE kind='terminal' ORDER BY start_sequence DESC LIMIT 1",
        ],
        { encoding: "utf8" },
      ),
    );
    activePtyEvidence =
      rows.length === 1 && rows[0].state === "active" && rows[0].end_sequence === null;
  }
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(data));
  else console.log("PROGRESS", req.url, data);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const instanceId = randomUUID();
const accountDirectory = join(
  homedir(),
  ".lumo/instances/studio.lumo.qa.checkpoints/agent-state/instances",
  instanceId,
  "codex",
);
await mkdir(accountDirectory, { recursive: true });
await writeFile(
  join(accountDirectory, "auth.json"),
  JSON.stringify({
    auth_mode: "chatgpt",
    tokens: { account_id: "isolated-native-qa-account", access_token: "synthetic-private-qa-auth" },
  }),
);
const agent = {
  id: "codex",
  name: "检查点原生验收",
  instanceId,
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/checkpoint-peer.mjs")],
  protocol: "codex",
  env: { LUMO_CHECKPOINT_PROJECT: project, LUMO_CHECKPOINT_LOG: log },
  description: "本地协议验收",
  color: "#777",
};
const source = `
import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent}from'./lib/store';import{call}from'./lib/bridge';import{listen}from'@tauri-apps/api/event';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const check=(v,m)=>{if(!v)throw Error(m)},wait=ms=>new Promise(r=>setTimeout(r,ms));
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const until=async(fn,label)=>{for(let i=0;i<400;i++){const r=await fn();if(r)return r;await wait(30);}throw Error('等待超时：'+label+' / '+useHub.getState().notice)};
const state=()=>useHub.getState();
(async()=>{try{
 useHub.setState({detect:async()=>{},scan:async()=>{},petEnabled:false});await state().init();
 // Keep the replay fixture free of the independently configured local memory service.
 await call('memory_configure',{settings:{enabled:false,recallEnabled:false}});
 check(!(await call('project_git_info',{cwd:${JSON.stringify(temp)}})).repository,'普通目录不应被视为 Git 工作区');
 useHub.setState({ready:true,init:async()=>{},agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],resources:[],roles:[],profiles:[],plugins:[],providerInstances:[{id:${JSON.stringify(instanceId)},agentId:'codex',name:'隔离身份验收账号',createdAt:Date.now()}],workspaces:[{id:'project',name:'检查点项目',path:${JSON.stringify(project)}}],sessions:[{id:'qa',name:'文件检查点原生验收',workspaceId:'project',agentId:'codex',providerInstanceId:${JSON.stringify(instanceId)},mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'qa',activeWorkspace:'project',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 const started=performance.now();await state().send('执行检查点验收');const elapsedMs=performance.now()-started;
 const assistant=await until(()=>state().sessions[0].messages.find(m=>m.role==='assistant'&&m.status==='completed'),'真实 CLI 任务完成');
 const records=await until(async()=>{const list=await call('task_checkpoint_list',{sessionId:'qa',runId:assistant.runId});return list.length===2?list:null},'前后快照保存');
 check(records.every(c=>c.state==='captured'),'检查点保存失败：'+JSON.stringify(records));
 const receipt=await call('host_command_receipt',{commandId:assistant.runId});
 check(receipt.result.nativeBoundary?.protocol==='codex'&&receipt.result.nativeBoundary?.threadId==='checkpoint-thread'&&receipt.result.nativeBoundary?.turnId,'完成回执未持久保存真实原生轮次');
 await state().save();
 const boundaryReport=await call('task_checkpoint_preflight',{sessionId:'qa',runId:assistant.runId});
 check(boundaryReport.conversationReady,'真实会话消息边界检查失败：'+boundaryReport.conversationReason);
 const originalUser=state().sessions[0].messages.find(m=>m.role==='user');
 const originalSession=state().sessions[0];
 state().update({sessions:state().sessions.map(s=>({...s,messages:s.messages.map(m=>m.id===originalUser.id?{...m,blocks:[{...m.blocks[0],text:'changed original request'}]}:m)}))});
 await state().save();
 const changedBoundary=await call('task_checkpoint_preflight',{sessionId:'qa',runId:assistant.runId});
 check(!changedBoundary.conversationReady&&changedBoundary.conversationReason.includes('已经改变'),'修改原始请求后仍接受恢复边界');
 state().update({sessions:[originalSession]});await state().save();
 const preview=await call('task_checkpoint_preview',{sessionId:'qa',runId:assistant.runId});
 check(preview.changes.map(c=>c.path).join(',')==='created.txt,deleted.txt,notes.md','文件变化列表不正确');check(preview.canRestore===false,'未完成上下文校验时不能提供恢复');
 const before=await call('task_checkpoint_file',{sessionId:'qa',runId:assistant.runId,path:'notes.md'});
 check(before.before==='# 用户未暂存\\r\\n'&&before.after.includes('Agent 更新'),'快照没有保留真实执行前后字节');
 let rejected=false;try{await call('task_checkpoint_file',{sessionId:'qa',runId:assistant.runId,path:'../../outside'});}catch{rejected=true;}check(rejected,'快照文件接口缺少路径边界');
 rejected=false;try{await call('task_checkpoint_preview',{sessionId:'foreign-session',runId:assistant.runId});}catch{rejected=true;}check(rejected,'快照接口缺少会话归属');
 rejected=false;try{await call('task_checkpoint_preflight',{sessionId:'foreign-session',runId:assistant.runId});}catch{rejected=true;}check(rejected,'冲突检查缺少会话归属');
 const trigger=await until(()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='检查点'),'会话检查点按钮');trigger.click();
 await until(()=>document.querySelector('.checkpoint-modal nav button[title="notes.md"]'),'原生检查点列表');
 document.querySelector('.checkpoint-modal nav button[title="notes.md"]').click();
 await until(()=>document.querySelector('.checkpoint-code .editor.original .view-lines')?.textContent.includes('用户未暂存'),'只读原始差异');
 const editorInputs=[...document.querySelectorAll('.checkpoint-code .inputarea')];
 check(editorInputs.length===2&&editorInputs.every(input=>input.getAttribute('aria-autocomplete')==='none'),'检查点的前后差异都应为只读');
 document.querySelector('.checkpoint-check').click();await until(()=>document.querySelector('.checkpoint-preflight')?.textContent.includes('未发现冲突'),'当前文件与暂存区检查');
 await post('/later-edit',{});document.querySelector('.checkpoint-check').click();
 await until(()=>document.querySelector('.checkpoint-preflight li')?.textContent.includes('notes.md'),'后续文件编辑冲突展示');
 check([...document.querySelectorAll('.checkpoint-code .editor.modified .view-line')].some(line=>line.textContent.replaceAll(String.fromCharCode(160),' ').includes('Agent 更新')),'当前编辑不应覆盖历史差异');
 check(document.querySelector('.checkpoint-modal').scrollWidth<=document.querySelector('.checkpoint-modal').clientWidth,'冲突检查界面出现横向溢出');
 check(!document.querySelector('.checkpoint-modal')?.textContent.includes('SECRET'),'私密索引泄漏到界面');
 document.documentElement.dataset.theme='dark';await until(()=>document.querySelector('.checkpoint-code .workspace-code-shell')?.getAttribute('data-color-mode')==='dark','检查点差异跟随深色主题');
 document.documentElement.dataset.theme='light';await until(()=>document.querySelector('.checkpoint-code .workspace-code-shell')?.getAttribute('data-color-mode')==='light','检查点差异跟随浅色主题');
 if(${JSON.stringify(process.env.LUMO_QA_VISUAL === "1")}){await post('/progress',{visualReady:true});await wait(45000);}

 state().update({page:'settings'});await until(()=>!document.querySelector('.checkpoint-modal'),'跨页关闭检查点弹窗');
 await call('terminal_open',{cwd:${JSON.stringify(project)},id:'checkpoint-activity-pty',sessionId:'qa'});await post('/activity-open',{});await call('terminal_close',{id:'checkpoint-activity-pty'});
 await post('/result',{passed:true,engine:${JSON.stringify(`actual ${process.platform} ${process.arch} WebKit App/store/native CLI`)},captureBeforeAndAfter:true,rawStagedAndUnstaged:true,untrackedAndDeleted:true,savedSnapshotCodeDiff:true,readOnly:true,themeAdaptation:true,sessionAndPathIsolation:true,noUnsafeRestore:true,crossPageDismiss:true,fileConflictPreflight:true,laterEditsPreserved:true,preflightHistoryUnchanged:true,noHorizontalOverflow:true,durableNativeBoundary:receipt.result.nativeBoundary,logicalTurn:{userId:originalUser.id,assistantId:assistant.id,nativeKey:assistant.nativeKey},conversationBoundaryPreflight:true,changedRequestRejected:true,elapsedMs});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-3500)});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "checkpoints-native-entry",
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
      identifier: "studio.lumo.qa.checkpoints",
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 检查点原生验收", width: 1180, height: 820 }] },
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
      (_, reject) => (timer = setTimeout(() => reject(Error("native checkpoints timeout")), 60000)),
    ),
  ]).finally(() => clearTimeout(timer));
  if (!report.passed) {
    await writeFile(
      "work/agent-install-research/checkpoints-native-result.json",
      JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
    );
    assert.equal(report.passed, true, JSON.stringify(report));
  }
  assert.deepEqual(
    await readFile(join(project, ".git/index")),
    originalIndex,
    "capturing changed real Git index",
  );
  assert.equal(
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: project }).toString(),
    originalHead,
    "capturing moved HEAD",
  );
  const turns = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(turns.length, 1, "capture repeated task execution");
  assert.equal(
    report.durableNativeBoundary.turnId,
    turns[0].turnId,
    "done receipt inferred the wrong native turn",
  );
  assert.equal(
    await readFile(join(project, "notes.md"), "utf8"),
    "# 用户后续编辑，不能覆盖\n",
    "conflict preview overwrote later user edits",
  );
  const dataRoot = join(homedir(), ".lumo/instances/studio.lumo.qa.checkpoints");
  const database = join(dataRoot, "host-runtime", "host.sqlite");
  // mode=rw prevents accidental creation at a wrong path. query_only prevents
  // SQL writes while permitting SQLite to initialize WAL shared-memory files.
  const contexts = JSON.parse(
    execFileSync(
      "sqlite3",
      [
        "-json",
        pathToFileURL(database).href + "?mode=rw",
        "PRAGMA query_only=ON; SELECT document FROM task_checkpoint_context",
      ],
      { encoding: "utf8" },
    ),
  );
  assert.equal(contexts.length, 1, "missing or duplicate private native launch context");
  const context = JSON.parse(contexts[0].document);
  assert.equal(context.version, 2);
  assert.equal(context.request.cwd, project);
  assert.match(context.identity.digest, /^[a-f0-9]{64}$/);
  assert.equal(context.identity.reason, null);
  assert.equal(context.request.agent.instanceId, instanceId);
  assert.ok(
    !contexts[0].document.includes("synthetic-private-qa-auth"),
    "auth bytes leaked into saved context identity",
  );
  assert.equal(context.state_root, join(dataRoot, "agent-state"));
  assert.deepEqual(
    context.request.mcpServers,
    [],
    "ephemeral injected MCP credentials were saved for replay",
  );
  const turn = context.request.logicalTurn;
  assert.equal(turn.version, 1);
  assert.equal(turn.userMessageId, report.logicalTurn.userId);
  assert.equal(turn.assistantMessageId, report.logicalTurn.assistantId);
  assert.equal(turn.nativeKey, report.logicalTurn.nativeKey);
  assert.deepEqual(turn.beforeIds, []);
  assert.equal(turn.historyDigest, createHash("sha256").update("[]").digest("hex"));
  assert.match(turn.userDigest, /^[a-f0-9]{64}$/);
  assert.equal(
    (await stat(database)).mode & 0o777,
    0o600,
    "native context database is not private",
  );
  assert.equal(
    (await stat(dataRoot)).mode & 0o777,
    0o700,
    "native context directory is not private",
  );
  const bindings = JSON.parse(
    execFileSync(
      "sqlite3",
      [
        "-json",
        pathToFileURL(database).href + "?mode=rw",
        "PRAGMA query_only=ON; SELECT * FROM task_checkpoint_activities",
      ],
      { encoding: "utf8" },
    ),
  );
  assert.equal(bindings.length, 1);
  const binding = bindings[0];
  assert.equal(binding.root, await realpath(project));
  assert.equal(binding.git_dir, await realpath(join(project, ".git")));
  assert.equal(binding.session_id, "qa");
  const ledgerPath = activityLedgerPath();
  assert.match(
    ledgerPath.slice(join(homedir(), ".lumo/worktree-runtime").length),
    /^\/[a-f0-9]{64}\/activity\.sqlite$/,
  );
  const ledger = pathToFileURL(ledgerPath).href + "?mode=rw";
  let activities;
  for (let attempt = 0; attempt < 100; attempt++) {
    activities = JSON.parse(
      execFileSync(
        "sqlite3",
        ["-json", ledger, "PRAGMA query_only=ON; SELECT * FROM activities ORDER BY start_sequence"],
        { encoding: "utf8" },
      ),
    );
    if (activities.length === 2 && activities.every((a) => a.state === "completed")) break;
    await new Promise((done) => setTimeout(done, 30));
  }
  assert.equal(activities.length, 2);
  const agentActivity = activities.find((a) => a.kind === "agent"),
    terminalActivity = activities.find((a) => a.kind === "terminal");
  assert.equal(agentActivity.id, binding.activity_id);
  assert.equal(agentActivity.owner, binding.owner);
  assert.equal(agentActivity.run_id, binding.run_id);
  assert.equal(agentActivity.state, "completed");
  assert.equal(agentActivity.overlapped, 0);
  assert.ok(agentActivity.end_sequence > agentActivity.start_sequence);
  assert.equal(activePtyEvidence, true, "real PTY had no live worktree lease");
  assert.equal(terminalActivity.state, "completed", "PTY lease survived child exit");
  assert.ok(terminalActivity.start_sequence > agentActivity.end_sequence);
  assert.equal((await stat(ledgerPath)).mode & 0o777, 0o600);
  const evidence = {
    ...report,
    unchangedRealIndex: true,
    unchangedHead: true,
    oneActualCliTurn: true,
    privateOriginalContext: true,
    privateAccountAndCliIdentity: true,
    noAuthBytesInIdentity: true,
    noTransientMcpReplay: true,
    realAgentWorktreeLease: true,
    leaseIncludesAfterCapture: true,
    realPtyWorktreeLease: true,
    ptyLeaseReleasedOnExit: true,
    privateCrossInstanceTimeline: true,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/agent-install-research/checkpoints-native-result.json",
    JSON.stringify(evidence, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", evidence);
} finally {
  native?.kill();
  server.close();
  try {
    const ledger = activityLedgerPath();
    const base = join(homedir(), ".lumo/worktree-runtime");
    assert.ok(ledger.startsWith(base + "/"));
    assert.match(ledger.slice(base.length), /^\/[a-f0-9]{64}\/activity\.sqlite$/);
    await rm(resolve(ledger, ".."), { recursive: true, force: true });
  } catch {}
  await rm(temp, { recursive: true, force: true });
}
