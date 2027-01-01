import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, rm, copyFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve(process.env.LUMO_QA_BUILD_DIR || "work/deploy/host-team-native");
const reportPath = resolve(
  process.env.LUMO_QA_REPORT || "work/agent-install-research/host-team-native-result.json",
);
const qaInstance = join(homedir(), ".lumo/instances/studio.lumo.qa.host-team");
await rm(qaInstance, {
  recursive: true,
  force: true,
});
const temp = await mkdtemp(join(tmpdir(), "lumo-team-ui-"));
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
  restarts = 0,
  finish;
const result = new Promise((done) => (finish = done));
const launch = () =>
  spawn(join(output, "native-lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const chunk of req) data += chunk;
  res.end("ok");
  if (req.url === "/restart") {
    restarts++;
    native.once("exit", () => {
      native = launch();
    });
    native.kill("SIGKILL");
  } else if (req.url === "/result") finish(JSON.parse(data));
  else console.log("PROGRESS", data);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "团队原生验收",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/team-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_TEAM_LOG: log, LUMO_QA_TEAM_PROJECT: project, LUMO_QA_ROLE_CONTEXT: "1" },
  description: "本地协议验收",
  color: "#777",
};
const source = `
import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const check=(v,m)=>{if(!v)throw Error(m)},wait=ms=>new Promise(r=>setTimeout(r,ms));
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const until=async(fn,label)=>{for(let i=0;i<600;i++){const r=await fn();if(r)return r;await wait(40);}throw Error('等待超时：'+label+' / '+useHub.getState().notice)};
const state=()=>useHub.getState(),chat=id=>state().sessions.find(s=>s.id===id),text=m=>m.blocks.filter(b=>b.type==='text').map(b=>b.text).join('');
const create=id=>{const s={id,name:'团队 '+id,workspaceId:'project',agentId:'codex',mode:'team',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()};state().update({sessions:[...state().sessions,s],activeSession:id});return s;};
(async()=>{try{
 useHub.setState({detect:async()=>useHub.setState({detections:[{id:'codex',installed:true}],detecting:false}),scan:async()=>{}});
 if(localStorage.getItem('team-project')!==${JSON.stringify(project)}){
  localStorage.setItem('team-project',${JSON.stringify(project)});localStorage.removeItem('team-stage');
  // Fix the test capacity so expected overlap does not depend on system memory pressure.
  useHub.setState({agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],resources:[],roles:Array.from({length:52},(_,i)=>i).map(i=>({id:'role'+i,name:i?'成员'+i:'产品负责人',identity:'原生团队验收成员',agentId:'codex',profileId:'',color:'gray'})),profiles:[],plugins:[],workspaces:[{id:'project',name:'隔离团队项目',path:${JSON.stringify(project)}}],sessions:[],activeWorkspace:'project',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null,hostEventCursor:0,teamConcurrency:{mode:'custom',limit:3}});create('normal');await state().save();
 }
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>state().ready&&state().detections.some(d=>d.id==='codex'&&d.installed),'实际应用初始化');
 if(localStorage.getItem('team-stage')==='crash'){
  await until(()=>['crash','crashwrite'].every(id=>chat(id)?.teamRun?.status==='paused'),'宿主重启后的暂停投影');await wait(350);
  check(!chat('crash').teamRun.tasks.some(t=>t.status==='running'),'崩溃后未清除运行意图');
  await state().controlTeam('crashwrite','resume');
  await until(()=>chat('crashwrite')?.teamRun?.status==='error','中断写入缺少快照时拒绝重跑');
  const interrupted=chat('crashwrite').teamRun.collaboration?.attempts||[];
  check(interrupted.length===1&&interrupted[0].resultStatus==='interrupted','中断写入创建了新的执行');
  await state().controlTeam('crash','resume');await until(()=>chat('crash').teamRun?.status==='complete','显式恢复完成中断成员');
  localStorage.removeItem('team-stage');
  await post('/result',{passed:true,interruptedDirectory:interrupted[0].workingDirectory,engine:${JSON.stringify(`actual ${process.platform} ${process.arch} WebKit App/store/native CLI`)},nativeStore:true,webviewReload:true,parallelDisjointWriters:true,dagDependencies:true,independentReview:true,managerIntegration:true,finalDelivery:true,quotaFailureCancelsPeers:true,explicitResume:true,guidanceSupersedesOldPlan:true,liveFileProjection:true,hostGoal:true,hostLoop:true,hostCrashRecovery:true,noAutomaticRerun:true,legacyTeamMigration:true,guidanceDuringPreparation:true,concurrentMemberStatus:true,abandonedDraftSuperseded:true,noBuiltInGraph:true,hostAuthoredHandoffs:true,snapshotReviewReceipt:true,directMentionIsolation:true,steeredMentionIsolation:true,requirementsCoverage:true,automaticPlanRepair:true,missingCheckRepair:true,automaticCorrection:true,boundedRework:true});return;
 }
 if(!localStorage.getItem('team-stage')){
  state().update({sessions:state().sessions.map(s=>s.id==='normal'?{...s,messages:[{id:'history-contract',role:'user',name:'你',time:1,blocks:[{id:'h',type:'text',text:'RECALL_ONLY_CONTRACT: final output must preserve UTF-8 中文契约'}]}]}:s)});
  await state().send('CASE:normal');await until(()=>chat('normal').teamRun?.tasks.filter(t=>t.status==='running').length===2,'无冲突成员并行');
  check(chat('normal').teamRun.hostManaged,'团队未迁移到宿主');
  check(chat('normal').teamRun.selectionMode==='auto'&&chat('normal').teamRun.availableRoleIds.length===52,'未自动启用角色目录');
  check(chat('normal').roleIds.length<52,'把可用角色目录当成了实际参与者');
  await until(()=>document.querySelector('.team-progress-meta')?.textContent.includes('2 项执行中'),'并行成员的真实状态展示');
  check(!document.querySelector('.workflow-role-node,.team-workbench'),'客户端仍内置协作图谱');
  await until(()=>chat('normal').messages.some(m=>m.fileChanges?.some(f=>f.path==='b.md')),'执行中文件摘要');
  check(chat('normal').teamRun.tasks.find(t=>t.id==='b')?.status==='running','文件摘要只在完成后出现');
  await state().save();localStorage.setItem('team-stage','reload');location.reload();return;
 }
 await until(()=>chat('normal').teamRun?.status==='complete','重载后由宿主完成依赖图和复核');
 check(chat('normal').messages.some(m=>m.fileChanges?.some(f=>f.path==='a.md')),'成员文件变化未投影');
 check(chat('normal').messages.some(m=>text(m).includes('TEAM_RESULT_normal_review')),'缺少协调者复核');
 check(chat('normal').teamRun.review?.verdict==='pass','完成未携带快照复核回执');
 const realTasks=chat('normal').teamRun.tasks,work=realTasks.find(t=>t.id==='a'),review=realTasks.filter(t=>t.phase==='review').at(-1);
 check(work?.handoffFrom?.some(id=>realTasks.some(t=>t.id===id&&t.phase==='plan')),'缺少宿主派发来源');
 check(review?.roleId==='role3','宿主未派发给指定的独立复核角色');
 check(review?.handoffFrom?.includes('a')&&review?.handoffFrom?.includes('b'),'缺少实际工作提交复核关系');
 for(const id of ['standardtext','simpletext']){
  create(id);
  const selected=id==='simpletext'?['role0','role1','role2','role3']:[];
  await state().send('CASE:'+id+' 读取 notes.md 并回答第一行是什么。',[],{mentionIds:selected.map(roleId=>'role-assignment:'+roleId)});
  await until(()=>chat(id).teamRun?.status==='complete','只读回答完成：'+id);
  const {tasks,review,availableRoleIds,directed}=chat(id).teamRun;
  if(selected.length){
   check(!directed&&availableRoleIds.join(',')===selected.join(','),'手动多选没有限定规划范围');
   check(tasks.filter(t=>t.phase==='work').length===1&&tasks.every(t=>selected.includes(t.roleId)),'四个候选角色没有按计划只执行一项任务');
   await until(()=>document.querySelector('.team-progress-count')?.textContent==='已完成 1 / 1 项任务','原生进度按实际任务计数');
  }
  check(review?.verdict==='pass'&&review.evidence.some(e=>e.includes('# baseline')),'只读回答缺少核验证据');
  check(tasks.find(t=>t.phase==='work')?.roleId==='role0'&&tasks.find(t=>t.phase==='review')?.roleId==='role3','只读回答未由执行者和不同复核者完成');
  check(chat(id).messages.some(m=>m.teamTaskId===tasks.find(t=>t.phase==='deliver')?.id&&text(m).includes('# baseline')),'用户收不到最终文本交付');
  await until(()=>document.body.innerText.includes('已核对 notes.md，第 1 行为 # baseline。'),'真实界面显示文本交付');
 }
 create('direct');await state().send('@成员1 CASE:direct TEAM_TASK_DIRECT',[],{mentionIds:['role1']});await until(()=>chat('direct').teamRun?.status==='complete','点名直接回答');
 check(chat('direct').messages.filter(m=>m.role==='assistant').every(m=>m.roleId==='role1'),'点名后其他角色参与');check(chat('direct').teamRun.tasks.length===1,'点名成员擅自派发其他角色');
 create('pointed');await state().send('CASE:pointed');await until(()=>chat('pointed').teamRun?.tasks.some(t=>t.id==='hold'&&t.status==='running'),'运行中点名前置');
 await state().send('@成员2 请直接回复 TEAM_TASK_DIRECT',[],{mentionIds:['role2']});await until(()=>chat('pointed').teamRun?.status==='complete','运行中点名直接分配');
 const guideIndex=chat('pointed').messages.findLastIndex(m=>m.role==='user');check(chat('pointed').messages.slice(guideIndex+1).filter(m=>m.role==='assistant').every(m=>m.roleId==='role2'||m.teamTaskId==='hold'),'补充点名新增了无关角色');
 create('partial');await state().send('CASE:partial');await until(()=>chat('partial').teamRun?.status==='complete','提前完成规划及漏验收自动修复');
 check(chat('partial').teamRun.requirements?.length===3&&chat('partial').teamRun.review?.checks?.length===3,'完整验收清单未覆盖');
 check(chat('partial').teamRun.tasks.filter(t=>t.phase==='plan').length===2&&chat('partial').teamRun.tasks.filter(t=>t.phase==='review').length===2,'协议遗漏没有自动修复');
 create('correction');await state().send('CASE:correction');await until(()=>chat('correction').teamRun?.status==='complete','复核发现问题后自动返工并再次复核');
 check(chat('correction').teamRun.reworkRounds===1,'返工次数不准确');check(chat('correction').messages.some(m=>text(m).includes('TEAM_RESULT_correction_FIX')),'未执行返工任务');
 create('bounded');await state().send('CASE:bounded');await until(()=>chat('bounded').teamRun?.status==='waiting','五轮返工后有界暂停');
 check(chat('bounded').teamRun.reworkRounds===5&&!chat('bounded').teamRun.tasks.some(t=>t.id==='fix-6'),'超限后仍派发工作');
 check(chat('bounded').teamRun.review?.evidence.length,'有界暂停丢失复核证据');
 for(let index=0;index<12;index++){
  const id='handoff-'+index;create(id);await state().send('CASE:goal');
  await until(()=>chat(id).teamRun?.status==='complete','连续轮次完成交接 '+index);
 }
 state().update({activeSession:'normal'});await until(()=>document.querySelector('.team-progress-summary'),'返回原会话');
 await post('/progress',{passed:'真实界面重载、并行、依赖、文件摘要和协调者复核'});
 create('failure');await state().send('CASE:failure');await until(()=>chat('failure').teamRun?.status==='error','成员额度失败');
 await until(()=>chat('failure').teamRun.tasks.every(t=>t.status!=='running'),'失败取消其他成员');
 check(chat('failure').teamRun.tasks.find(t=>t.id==='c').status==='pending','失败后依赖任务仍被执行');
 await state().controlTeam('failure','resume');await until(()=>chat('failure').teamRun?.status==='complete','失败之后明确恢复');
 create('guide');await state().send('CASE:guide');await until(()=>chat('guide').teamRun?.tasks.some(t=>t.id==='hold'&&t.status==='running'),'补充场景开始');
 await state().send('补充后按新要求执行');await until(()=>chat('guide').teamRun?.status==='complete','补充要求持久接续');
 check(!chat('guide').messages.some(m=>text(m).includes('TEAM_BEGIN_guide_OBSOLETE')),'旧安排被继续执行');
 check(chat('guide').messages.some(m=>text(m).includes('TEAM_RESULT_guide_GUIDED')),'没有执行补充后的任务');
 check(chat('guide').teamRun.tasks.find(t=>t.id==='hold')?.status==='superseded','阶段交接被错误标为完成交付');
 check(chat('guide').messages.some(m=>m.blocks.some(b=>b.type==='text'&&b.text.includes('partial-handoff.md'))),'阶段交接产物没有保留');
 create('preparing');const preparing=state().send('CASE:preparing');await until(()=>window.__teamStartPending,'可控启动交接窗口');const supplement=state().send('补充后按新要求执行');await Promise.all([preparing,supplement]);
 await until(()=>chat('preparing').teamRun?.status==='complete','启动准备时的补充消息');
 check(chat('preparing').messages.some(m=>text(m).includes('TEAM_RESULT_preparing_GUIDED')),'启动准备时丢失补充消息');
 check(chat('preparing').messages.filter(m=>m.role==='user').length===2,'启动准备时补充消息重复或丢失');
 create('goal');await state().send('/goal CASE:goal');await until(()=>chat('goal').teamRun?.status==='complete','宿主团队目标完成');check(!chat('goal').execution,'目标完成后未自动移除');
 create('loop');await state().send('/loop 10s CASE:loop');await until(()=>chat('loop').execution?.iterations===1&&chat('loop').execution?.nextRun,'宿主团队循环等待');
 const after=Date.now();await until(()=>chat('loop').execution?.iterations===2,'宿主团队循环自动第二次');check(Date.now()-after>=9000,'循环没有遵循宿主计时');await state().controlExecution('loop','clear');check(!chat('loop').execution,'结束循环没有清除');
 await post('/progress',{passed:'额度失败取消同伴、显式恢复、补充重排、目标与循环'});
 create('legacy');
 state().update({sessions:state().sessions.map(s=>s.id==='legacy'?{...s,status:'cancelled',messages:[{id:'legacy-user',role:'user',name:'你',time:1,blocks:[{id:'b',type:'text',text:'CASE:legacy'}]}],teamRun:{id:'legacy-team',userMessageId:'legacy-user',coordinatorId:'role0',status:'paused',tasks:[{id:'prior',title:'之前的任务',instruction:'TEAM_TASK_OBSOLETE',roleId:'role1',phase:'work',status:'completed',access:'read',paths:[],dependsOn:[]},{id:'remaining',title:'迁移后接续',instruction:'TEAM_TASK_GUIDED',roleId:'role2',phase:'work',status:'pending',access:'read',paths:[],dependsOn:['prior']}]}}:s)});
 await state().controlTeam('legacy','resume');await until(()=>chat('legacy').teamRun?.status==='complete','旧版团队明确恢复迁移');check(chat('legacy').teamRun.hostManaged,'旧版团队未迁入宿主');
 check(chat('legacy').teamRun.tasks.find(t=>t.id==='prior')?.status==='completed','旧版已完成任务丢失');
 create('crashwrite');await state().send('CASE:crashwrite',[],{mentionIds:['role2']});
 await until(()=>chat('crashwrite').messages.some(m=>text(m).includes('TEAM_BEGIN_crashwrite_CRASH')),'强制退出前真实在途写任务');
 create('crash');await state().send('CASE:crash');
 await until(()=>chat('crash').messages.some(m=>text(m).includes('TEAM_BEGIN_crash_CRASH')),'强制退出前真实在途任务');
 await state().save();localStorage.setItem('team-stage','crash');await post('/restart',{});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-3500),sessions:state().sessions.map(s=>({id:s.id,status:s.status,teamRun:s.teamRun,execution:s.execution}))});}})();`;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "team-native-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
          if (id === resolve("apps/desktop/src/lib/bridge.ts")) {
            if (!code.includes("const started = performance.now();"))
              throw Error("Bridge instrumentation anchor changed");
            return code.replace(
              "const started = performance.now();",
              `if(command==='host_team_start' && (args as any)?.spec?.sessionId==='preparing'){(window as any).__teamStartPending=true;await new Promise(r=>setTimeout(r,300));}const started = performance.now();`,
            );
          }
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      productName: "Lumo Team QA",
      identifier: "studio.lumo.qa.host-team",
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [{ label: "main", title: "Lumo 团队宿主原生验收", width: 1080, height: 760 }],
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
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), join(output, "native-lumo"));
  native = launch();
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("native team timeout")), 180000)),
    ),
  ]).finally(() => clearTimeout(timer));
  if (!report.passed && native?.pid && process.platform === "darwin") {
    // Preserve the actual blocked stack before cleanup terminates the QA host.
    try {
      execFileSync(
        "sample",
        [
          String(native.pid),
          "1",
          "-file",
          resolve("work/agent-install-research/host-team-native-failure.sample"),
        ],
        { stdio: "ignore", timeout: 10000 },
      );
    } catch {}
  }
  const records = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const turns = records.filter((e) => e.kind === "turn");
  const normalRecords = records.filter((t) => t.caseName === "normal");
  const planDone = normalRecords.find((t) => t.kind === "done" && t.task === "plan").at;
  const firstWork = Math.min(
    ...normalRecords
      .filter((t) => t.kind === "turn" && ["A", "B"].includes(t.task))
      .map((t) => t.at),
  );
  const dependencyDone = Math.max(
    ...normalRecords
      .filter((t) => t.kind === "done" && ["A", "B"].includes(t.task))
      .map((t) => t.at),
  );
  const dependentStart = normalRecords.find((t) => t.kind === "turn" && t.task === "C").at;
  const evidence = {
    ...report,
    validated: false,
    handoffMs: firstWork - planDone,
    dependencyHandoffMs: dependentStart - dependencyDone,
    turns: turns.map((t) => ({ case: t.caseName, task: t.task, pid: t.pid, at: t.at })),
    checkedAt: new Date().toISOString(),
  };
  await writeFile(reportPath, JSON.stringify(evidence, null, 2));
  assert.equal(report.passed, true, JSON.stringify(report));
  assert(resolve(report.interruptedDirectory).startsWith(resolve(qaInstance) + "/"));
  assert.equal(
    await readFile(join(report.interruptedDirectory, "interrupted.md"), "utf8"),
    "Preserve uncommitted work.\n",
  );
  evidence.interruptedWriterPreserved = true;
  delete evidence.interruptedDirectory;
  assert(
    records.some((r) => r.kind === "context-recall" && r.verified),
    "未通过真实 MCP 按需读取共享上下文",
  );
  assert(
    !turns
      .find((t) => t.caseName === "normal" && t.task === "C")
      .prompt.includes("RECALL_ONLY_CONTRACT"),
    "无关历史预先注入了执行角色上下文",
  );
  assert(
    records.some((r) => r.kind === "steer" && r.caseName === "guide"),
    "active guidance was not cooperatively steered",
  );
  const byCase = (name) => {
    const sequence = turns
      .filter((t) => t.caseName === name && !["coordinate", "deliver"].includes(t.task))
      .map((t) => t.task);
    // Disjoint writers launch concurrently; OS process readiness can reverse A/B.
    // Dependency ordering and overlap are checked independently from timestamps.
    for (let i = 0; i < sequence.length - 1; i++)
      if (
        new Set([sequence[i], sequence[i + 1]]).size === 2 &&
        [sequence[i], sequence[i + 1]].every((t) => ["A", "B"].includes(t))
      ) {
        sequence.splice(i, 2, "A", "B");
        i++;
      }
    return sequence;
  };
  assert(turns.some((t) => t.caseName === "normal" && t.task === "deliver"));
  const allTurns = (name) => turns.filter((t) => t.caseName === name).map((t) => t.task);
  assert.deepEqual(allTurns("standardtext"), [
    "plan",
    "INSPECT",
    "coordinate",
    "review",
    "deliver",
  ]);
  assert.deepEqual(allTurns("simpletext"), ["plan", "INSPECT", "review", "deliver"]);
  evidence.readOnlyAnswerTurns = {
    standard: allTurns("standardtext"),
    simple: allTurns("simpletext"),
  };
  assert.deepEqual(byCase("direct"), ["DIRECT"]);
  assert.deepEqual(byCase("pointed"), ["plan", "HOLD", "DIRECT"]);
  assert.deepEqual(byCase("partial"), ["plan", "plan", "A", "B", "C", "review", "review"]);
  assert.deepEqual(byCase("normal"), ["plan", "A", "B", "C", "review"]);
  assert.deepEqual(byCase("correction"), ["plan", "A", "B", "C", "review", "FIX", "review"]);
  assert.deepEqual(byCase("bounded"), [
    "plan",
    "A",
    "B",
    "C",
    "review",
    ...Array.from({ length: 5 }, () => ["FIX", "review"]).flat(),
  ]);
  assert.deepEqual(byCase("failure"), ["plan", "A", "B", "A", "B", "C", "review"]);
  assert.deepEqual(byCase("guide"), ["plan", "HOLD", "plan", "GUIDED", "review"]);
  assert.deepEqual(
    byCase("preparing").filter((t) => !["plan", "HOLD"].includes(t)),
    ["GUIDED", "review"],
  );
  assert(!byCase("preparing").includes("OBSOLETE"));
  assert(byCase("preparing").filter((t) => t === "plan").length <= 2);
  assert.deepEqual(byCase("legacy"), ["GUIDED", "review"]);
  assert.deepEqual(byCase("crash"), ["plan", "CRASH", "CRASH", "review"]);
  assert.deepEqual(byCase("crashwrite"), ["CRASH"]);
  assert.equal(restarts, 1);
  const normal = records.filter((t) => t.caseName === "normal");
  assert(
    normal.find((t) => t.kind === "turn" && t.task === "B").at <
      normal.find((t) => t.kind === "done" && t.task === "A").at,
    "writers did not actually overlap",
  );
  const cancelledPeer = turns.find((t) => t.caseName === "failure" && t.task === "B");
  let peerAlive = false;
  try {
    process.kill(cancelledPeer.pid, 0);
    peerAlive = true;
  } catch {}
  assert(!peerAlive, "failed team retained the cancelled member process");
  evidence.validated = true;
  evidence.automaticRoleLibrary = 52;
  evidence.emptyRoster = true;
  evidence.liveMcpContextRecall = true;
  evidence.cooperativeGuidanceCheckpoint = true;
  await writeFile(reportPath, JSON.stringify(evidence, null, 2));
  console.log("PASS", evidence);
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
