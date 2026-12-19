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
const temp = await mkdtemp(join(tmpdir(), "lumo-concierge-native-"));
const project = join(temp, "project");
await mkdir(project);
const identifier = "studio.lumo.qa.concierge." + Date.now();
const stateRoot = join(homedir(), ".lumo/instances", identifier);
let finish;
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
  } else {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}/result`;
const realModel = process.env.LUMO_CONCIERGE_REAL_MODEL === "1";
const routingOnly = realModel && process.env.LUMO_CONCIERGE_ROUTING_EVAL === "1";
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
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent}from'./lib/store';import{call}from'./lib/bridge';import{listen}from'@tauri-apps/api/event';import{createHostStream}from'./lib/host-stream';import{initializeTheme}from'./lib/theme';import{openLumo}from'./lib/lumo';import{refreshTaskInbox}from'./lib/task-inbox';import{projectQueue}from'./lib/host-queue';import{projectHostSessions}from'./lib/host-sessions';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';import'./motion.less';import'@lumo/ui/style.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const state=()=>useHub.getState(),wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(v,m)=>{if(!v)throw Error(m)};
const until=async(fn,label)=>{const started=Date.now();while(Date.now()-started<180000){if(await fn())return;const s=state().sessions.find(s=>s.id===state().activeSession);const last=s?.messages.filter(m=>m.role==='assistant').at(-1);if(last?.status==='error')throw Error(label+': '+JSON.stringify(last));await wait(80)}throw Error('等待超时：'+label)};
const report=data=>fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify(data)});
(async()=>{try{
 const stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind==='session.changed'){state().update(projectHostSessions(state(),event));return}if(event.kind.startsWith('queue.'))state().update({sessions:projectQueue(state().sessions,event)});else if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:error=>console.error(error)});await listen('host-event',event=>stream.receive(event.payload));
 const workspace={version:1,agents:[${JSON.stringify(agent)},${JSON.stringify({ ...agent, id: "qa-worker", name: "专职项目分析" })}],profiles:[],roles:[{id:'qa-reviewer',name:'项目评审',identity:'擅长一次性项目检查与解释',agentId:'qa-worker',profileId:'',color:'#587963'}],resources:[],plugins:[],workspaces:[{id:'qa-project',name:'验收项目',path:${JSON.stringify(project)}}],sessions:[],activeSession:'',activeWorkspace:'',defaultPermissionMode:'full',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:false,page:'workbench',tool:null,hostEventCursor:0,hostSessionRevision:0};
 await call('save_state',{snapshot:workspace});useHub.setState({...workspace,ready:true,init:async()=>{},detections:[{id:'codex',installed:true}]});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>document.querySelector('[aria-label="Lumo 统一管家"]'),'Lumo 入口');
 document.querySelector('[aria-label="Lumo 统一管家"]').click();await until(()=>state().sessions.some(s=>s.kind==='lumo'),'固定管家会话');
 const id=state().activeSession;openLumo();check(state().sessions.filter(s=>s.kind==='lumo').length===1,'入口重复创建会话');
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
 await refreshTaskInbox();await until(()=>document.querySelector('.lumo-tasks'),'任务跟踪入口');
 openLumo();check(state().activeSession===id,'再次打开未回到原管家');
 for(const [prompt,marker] of [['ONEOFF_LUMO：由项目评审角色执行一次性项目检查。','ONEOFF_LUMO_OK'],['ONEOFF_LUMO_REPLAY：查询刚才项目检查的结果，复用原会话。','ONEOFF_REPLAY_OK']]) {
   await state().send(prompt);await until(()=>state().sessions.find(s=>s.id===id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes(marker))),marker);
 }
 check((await call('task_inbox_list',{offset:0,limit:20})).total===2,'一次性会话错误地创建了任务卡片');
 const children=state().sessions.filter(s=>s.lumoDelegation?.parentSessionId===id&&s.lumoDelegation.kind==='session');check(children.length===1,'重试创建重复子会话');check(children[0].agentId==='qa-worker','角色执行器选择无效');

 const projectSession=state().newSession('single','qa-project');check(projectSession,'项目会话创建失败');await state().save();
 await state().send('PROJECT_LUMO_ORCHESTRATE：在当前项目完成独立工作并汇总。',[],{mentionIds:['lumo:guide']});
 await until(()=>state().sessions.find(s=>s.id===projectSession.id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('PROJECT_LUMO_OK'))),'项目内管家执行完成');
 check(state().sessions.find(s=>s.id===projectSession.id).messages.some(m=>m.blocks.some(b=>b.text?.includes('PROJECT_LUMO_OK'))),'项目内管家链路未通过：'+JSON.stringify(state().sessions.find(s=>s.id===projectSession.id).messages.at(-1)));
 const projectTasks=await call('task_inbox_list',{offset:0,limit:20});check(projectTasks.total===4,'跨会话去重或项目内派发错误');
 check(projectTasks.items.filter(t=>t.source.id==='lumo:'+projectSession.id).length===2,'项目内任务归属错误');
 await refreshTaskInbox();await until(()=>document.querySelector('.lumo-tasks'),'项目内任务跟踪入口');
 const stopSession=state().newSession('single','qa-project');await state().save();await state().send('STOP_LUMO_PARENT：验证手动停止。',[],{mentionIds:['lumo:guide']});
 await until(()=>state().sessions.find(s=>s.id===stopSession.id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('STOP_LUMO_QUEUED'))),'停止场景受理');
 await until(async()=>{const p=await call('task_inbox_list',{offset:0,limit:100});return p.items.some(t=>t.source.id==='lumo:'+stopSession.id&&t.executionStatus==='running')},'子任务进入真实执行');
 const parent=state().sessions.find(s=>s.id===stopSession.id).messages.filter(m=>m.role==='assistant').at(-1);await call('stop_agent',{runId:parent.runId});
 await until(async()=>{const p=await call('task_inbox_list',{offset:0,limit:100});return p.items.some(t=>t.source.id==='lumo:'+stopSession.id&&['cancelled','error','interrupted'].includes(t.executionStatus))},'手动停止执行');
 await wait(5500);
 const continuous=state().newSession('single','qa-project');
 state().update({lumoSettings:{maxTasks:1,maxElapsedMs:1,maxTokens:1,maxToolCalls:1,maxContinuations:1}});await state().save();
 await state().send('CONTINUOUS_LUMO_PARENT：持续派发并检测22轮，超过旧数量和自动续接上限后仍继续。',[],{mentionIds:['lumo:guide']});
 await until(()=>state().sessions.find(s=>s.id===continuous.id)?.messages.some(m=>m.blocks.some(b=>b.text?.includes('CONTINUOUS_LUMO_OK'))),'22轮持续执行与自动续接');
 const finalTasks=await call('task_inbox_list',{offset:0,limit:100});check(finalTasks.total===27,'持续派发任务数不符');
 const continuousTasks=finalTasks.items.filter(t=>t.source.id==='lumo:'+continuous.id);check(continuousTasks.length===22&&continuousTasks.every(t=>t.executionStatus==='completed'),'持续派发未全部完成');
 const work=await call('lumo_work_list',{parentId:continuous.id});check(work.items.length===22,'子任务不能独立管理查看');
 await report({passed:true,directRoleWithoutTask:true,oneOffSessionWithoutTask:true,roleExecutorSelection:true,automaticRolesEnabledByDefault:true,oneOffReplaySuppressed:true,realNativeQueue:true,deferredMcpDispatch:true,projectAssignment:true,duplicateSuppressed:true,failedReplayDoesNotRestart:true,ordinaryTaskDenied:true,realCompletionAndFailure:true,boundedProviderContext:true,originalHistoryReadable:true,taskLedgerRestored:true,persistentEntry:true,projectMentionDispatch:true,projectInherited:true,sessionLedgerIsolated:true,automaticResultContinuation:true,dependencyDispatch:true,workingCheckpointRestored:true,directoryYieldWithoutDeadlock:true,crossTurnStepDedupe:true,parentStopCancelsChild:true,legacyLimitsIgnored:true,continuousDispatches:22,childWorkIndividuallyVisible:true,continuousSessionId:continuous.id,taskCount:finalTasks.total});
 }catch(error){await report({passed:false,error:String(error),stack:error.stack,body:document.body.innerText.slice(-2500)})}})();`;
if (realModel) {
  await writeFile(join(project, "seed.txt"), "42\n");
  source = (await readFile(resolve("scripts/fixtures/lumo-real-eval-main.tsx"), "utf8"))
    .replaceAll("__QA_ENDPOINT__", JSON.stringify(endpoint))
    .replaceAll("__QA_AGENT__", JSON.stringify(agent))
    .replaceAll("__QA_PROJECT__", JSON.stringify(project))
    .replaceAll("__QA_ROUTING_ONLY__", JSON.stringify(routingOnly));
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
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Lumo native timeout")), realModel ? 600000 : 300000);
    }),
  ]).finally(() => clearTimeout(timer));
  receivedReport = report;
  if (report.passed && !realModel) {
    const db = new DatabaseSync(join(stateRoot, "host-runtime/host.sqlite"), { readOnly: true });
    try {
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
    } finally {
      db.close();
    }
    await assert.rejects(readFile(join(project, "late-write-stop.txt")), { code: "ENOENT" });
    assert.equal(
      await readFile(join(project, "lumo-worker-proof.txt"), "utf8"),
      "verified native task output",
    );
  }
  if (report.passed && realModel && !routingOnly) {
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
    join(output, realModel ? "real-model-result.json" : "native-result.json"),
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
    join(output, realModel ? "real-model-result.json" : "native-result.json"),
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
