// Actual installed CLI, upstream model, production store and native scheduler.
// The only injected behavior is QA bootstrap/reporting and UI inspection.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, cp, rm, readdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join, basename } from "node:path";
import assert from "node:assert/strict";
import { PNG } from "pngjs";

const exec = promisify(execFile);
const output = resolve(process.env.LUMO_COLLAB_QA_OUTPUT || "work/collaboration-real-20261214");
const timeoutMs = Math.min(
  1800000,
  Math.max(180000, Number(process.env.LUMO_COLLAB_QA_TIMEOUT_MS) || 1200000),
);
const identifier = `studio.lumo.qa.collaboration-${Date.now()}-${randomBytes(4).toString("hex")}`;
const qaRoot = join(homedir(), ".lumo/instances", identifier);
const privateRoot = await mkdtemp(join(tmpdir(), "lumo-collaboration-real-"));
const project = join(privateRoot, "project");
const token = randomBytes(32).toString("hex");
const productionFile = join(homedir(), ".lumo/workspace.json");
const productionBytes = await readFile(productionFile);
const productionDigest = createHash("sha256").update(productionBytes).digest("hex");
const workspace = JSON.parse(productionBytes);
const configured = workspace.profiles?.find(
  (profile) => profile.name?.toLowerCase() === "deepseek" && profile.model === "deepseek-v4-pro",
);
assert(configured, "The configured DeepSeek profile is unavailable");
const credentialName = createHash("sha256").update(`model:${configured.id}`).digest("hex");
// Read exactly the selected credential. It is never serialized into build assets.
const secret = JSON.parse(
  await readFile(join(homedir(), ".lumo/credentials", `${credentialName}.json`), "utf8"),
).value;
assert(
  typeof secret === "string" && secret.length > 0,
  "The selected model credential is unavailable",
);
const codex = execFileSync("which", ["codex"], { encoding: "utf8" }).trim();
const profile = {
  id: "qa-deepseek",
  name: "DeepSeek QA",
  model: configured.model,
  baseUrl: configured.baseUrl,
  protocol: configured.protocol || "auto",
  hasKey: true,
};
const agent = {
  id: "codex",
  name: "Codex 真实协作验收",
  protocol: "codex",
  command: codex,
  args: [],
  env: {},
  color: "#777777",
  description: "隔离项目中的真实模型验收",
};
const roles = [
  [
    "architect",
    "项目统筹",
    "只负责目标分析、明确验收、分派并收齐回执，不代替执行者写文件。并行的两项任务要有独立文件范围和明确的共同输入基线。",
  ],
  [
    "qa-alpha",
    "资料作者甲",
    "负责 alpha.json，按指派写入准确内容、实际读取核对，只修改自己的目标文件，汇报实际路径与摘要。",
  ],
  [
    "qa-beta",
    "资料作者乙",
    "负责 beta.json，按指派写入准确内容、实际读取核对，只修改自己的目标文件，汇报实际路径与摘要。",
  ],
  [
    "reviewer",
    "独立质量复核员",
    "独立读取宿主提供的组合工作副本，实际运行 JSON 和字段校验，逐项对照验收。只读复核，不修改任何产物。不能只相信执行者回执。",
  ],
].map(([id, name, identity]) => ({
  id,
  name,
  identity,
  agentId: "codex",
  profileId: profile.id,
  reasoningEffort: "low",
  color: "#777777",
}));
const objective =
  '完成一个很小的资料归档任务，实际交付两份独立 JSON 文件。由资料作者甲创建 alpha.json，JSON 严格等于 {"side":"alpha","value":17}；资料作者乙创建 beta.json，JSON 严格等于 {"side":"beta","value":25}。这是两项没有前后依赖的文本资料整理，kind 使用 general，两个作者必须同批并行，各任务声明精确且互不重叠的文件 paths。使用宿主为本次任务提供的独立 cwd，只以该 cwd 的相对路径写入文件；若宿主规定交付子目录，两个任务仍精确声明各自文件路径。保留 README.md 基线，不读取项目以外的文件、不使用网络、不安装依赖。回执简洁登记真实 artifacts，包括路径、title 和内容摘要。独立质量复核员在两个作者完成后，读取组合版本的实际文件并用已有 Node.js 或 Python JSON 解析验证两个完整对象，再按两项验收给出实际证据；宿主自动安排最终独立复核，不需要额外重复的全量复核任务。总调度收齐两份已验收文件后正式交付，完整登记两个 final artifacts。无需确认、无需新建角色，无需创建额外 README 或软件。所有阶段用必要工具一次完成，回复简洁，不能只写计划。';

let native, finish;
const completed = new Promise((done) => {
  finish = done;
});
const progress = [];
const captures = [];
const captureErrors = [];
const scrub = (value) => {
  if (typeof value === "string")
    return value.replaceAll(secret, "[redacted]").replaceAll(token, "[qa-token]");
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !/^(key|secret|token|authorization|env|profiles|agents)$/i.test(key))
        .map(([key, item]) => [key, scrub(item)]),
    );
  return value;
};
const git = (args) =>
  execFileSync("git", args, {
    cwd: project,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
await mkdir(output, { recursive: true });
await mkdir(project);
await writeFile(
  join(project, "README.md"),
  "# Isolated collaboration acceptance\nBaseline must remain unchanged until explicit finalization.\n",
);
for (const args of [
  ["init"],
  ["config", "user.name", "Lumo QA"],
  ["config", "user.email", "qa@local.invalid"],
  ["add", "README.md"],
  ["commit", "-m", "QA baseline"],
])
  git(args);
const baseCommit = git(["rev-parse", "HEAD"]);
const windowProbe = join(privateRoot, "window-id.swift");
await writeFile(
  windowProbe,
  `import CoreGraphics\nimport Foundation\nlet pid=Int(CommandLine.arguments[1])!\nlet rows=CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]\nif let row=rows.first(where:{($0[kCGWindowOwnerPID as String] as? Int)==pid && ($0[kCGWindowLayer as String] as? Int)==0 && (($0[kCGWindowBounds as String] as? [String:Any])?["Width"] as? Int ?? 0)>800 && (($0[kCGWindowBounds as String] as? [String:Any])?["Height"] as? Int ?? 0)>400}) {print(row[kCGWindowNumber as String]!)}\n`,
);
async function capture(stage) {
  assert(
    ["console-roles", "console-devices", "console-handoffs", "role-memory"].includes(stage),
    "Unknown capture stage",
  );
  try {
    if (process.platform !== "darwin")
      throw Error("Window capture is available only on macOS in this script");
    const { stdout } = await exec("swift", [windowProbe, String(native.pid)], { timeout: 20000 });
    const windowId = stdout.trim();
    assert(/^\d+$/.test(windowId), "QA window unavailable");
    const file = join(output, `${stage}.png`);
    await exec("screencapture", ["-x", "-o", `-l${windowId}`, file], { timeout: 10000 });
    const png = PNG.sync.read(await readFile(file));
    assert(png.width > 800 && png.height > 400, "Native capture must include the content window");
    captures.push(`${stage}.png`);
  } catch {
    captureErrors.push({ stage, error: "Native QA window capture unavailable" });
  }
}
const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (
    origin &&
    !["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"].includes(origin)
  ) {
    res.writeHead(403);
    res.end();
    return;
  }
  res.setHeader("Access-Control-Allow-Origin", origin || "tauri://localhost");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store");
  if (!req.url?.startsWith(`/${token}/`)) {
    res.writeHead(404);
    res.end();
    return;
  }
  if (req.method === "OPTIONS") {
    res.end();
    return;
  }
  const route = req.url.slice(token.length + 2);
  try {
    if (route === "bootstrap" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ profile, key: secret, agent, roles }));
      return;
    }
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 16 * 1024 * 1024) throw Error("QA report exceeds limit");
    }
    const row = raw ? JSON.parse(raw) : {};
    if (route === "capture") await capture(row.stage);
    else if (route === "before-finalize") {
      assert.equal(
        git(["status", "--porcelain=v1", "--untracked-files=all"]),
        "",
        "Source project changed before explicit finalization",
      );
      assert.equal(
        git(["rev-parse", "HEAD"]),
        baseCommit,
        "Source branch changed before explicit finalization",
      );
    } else if (route === "progress") {
      const safe = scrub(row);
      progress.push(safe);
      console.log("COLLAB_QA", JSON.stringify(safe));
    } else if (route === "result") finish(scrub(row));
    else throw Error("Unknown QA route");
    res.setHeader("Content-Type", "application/json");
    res.end('{"ok":true}');
  } catch (error) {
    res.writeHead(500);
    res.end(JSON.stringify({ error: scrub(String(error)) }));
    finish({ passed: false, error: scrub(String(error)) });
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}/${token}/`;
const consoleProbe = `;(async()=>{const wait=ms=>new Promise(r=>setTimeout(r,ms));const until=async fn=>{const end=Date.now()+45000;while(Date.now()<end){if(fn())return;await wait(100)}throw Error('Console did not become ready')};try{await until(()=>document.querySelector('[data-testid="console-view-roles"]'));const snapshot=await lumo.invoke('collaboration.snapshot');if(snapshot.version!==2||!snapshot.attempts.length||!snapshot.manifests.length)throw Error('Real execution projection unavailable');for(const view of ['roles','devices','handoffs']){document.querySelector('[data-testid="console-view-'+view+'"]').click();await until(()=>document.querySelector('[data-testid="console-view-'+view+'"]').getAttribute('aria-selected')==='true');await lumo.invoke('qa.collaboration.capture',{stage:'console-'+view});}await lumo.invoke('qa.collaboration.console',{passed:true,roles:snapshot.roles.length,attempts:snapshot.attempts.length,manifests:snapshot.manifests.length,devices:snapshot.devices.length,handoffs:snapshot.handoffs.length});}catch(error){await lumo.invoke('qa.collaboration.console',{passed:false,error:String(error)})}})();`;
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';import{initializeTheme}from'./lib/theme';import{useToolDock}from'./lib/tool-dock';import{selectRoleMemoryContext}from'./lib/role-records';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';
const endpoint=${JSON.stringify(endpoint)},wait=ms=>new Promise(r=>setTimeout(r,ms)),state=()=>useHub.getState(),chat=id=>state().sessions.find(s=>s.id===id);
const post=async(path,data)=>{const response=await fetch(endpoint+path,{method:'POST',body:JSON.stringify(data)});if(!response.ok)throw Error('QA '+path+' rejected');return response.json()};
const check=(value,detail)=>{if(!value)throw Error(detail)};
const until=async(fn,label,limit=${timeoutMs})=>{const end=Date.now()+limit;while(Date.now()<end){if(await fn())return;await wait(150)}throw Error('等待超时：'+label)};
const snapshot=session=>({id:session.id,name:session.name,workspaceId:session.workspaceId,mode:session.mode,status:session.status,created:session.created,teamRun:session.teamRun,messages:session.messages.map(m=>({id:m.id,role:m.role,name:m.name,roleId:m.roleId,runId:m.runId,teamRunId:m.teamRunId,teamTaskId:m.teamTaskId,teamTaskTitle:m.teamTaskTitle,status:m.status,time:m.time,finishedAt:m.finishedAt,agentReadyAt:m.agentReadyAt,agentConfiguration:m.agentConfiguration,blocks:m.blocks.filter(b=>b.type==='text'||b.type==='tool').map(b=>({type:b.type,title:b.title,text:b.text?.slice(0,5000),status:b.status}))}))});
localStorage.setItem('lumo.telemetry','false');initializeTheme();
(async()=>{let ticker,unlisten;const sessions=[];try{
 const bootstrap=await(await fetch(endpoint+'bootstrap')).json();await call('save_model_key',{profileId:bootstrap.profile.id,key:bootstrap.key});bootstrap.key='';
 const plugin=await call('install_plugin',{directory:${JSON.stringify(resolve("plugins/team-console"))}});plugin.enabled=true;
 const seed={...initial,agents:[bootstrap.agent],roles:bootstrap.roles,roleCatalogVersion:999,profiles:[bootstrap.profile],plugins:[plugin],resources:[],workspaces:[{id:'qa-project',name:'协作真实验收',path:${JSON.stringify(project)}}],sessions:[],activeWorkspace:'qa-project',activeSession:'',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null,hostEventCursor:0,roleRecords:{version:1,conversations:[],memories:[]}};
 await call('save_state',{snapshot:seed});useHub.setState(seed);createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>state().ready&&state().detections.some(d=>d.id==='codex'&&d.installed),'应用与真实CLI初始化',90000);
 let activeId='',parallelObserved=false;
 unlisten=useHub.subscribe(s=>{const run=s.sessions.find(x=>x.id===activeId)?.teamRun;if(run?.tasks.filter(t=>t.phase==='work'&&t.status==='running').length>=2)parallelObserved=true;});
 ticker=setInterval(()=>{const session=chat(activeId);void post('progress',{stage:'model-running',status:session?.teamRun?.status,tasks:session?.teamRun?.tasks.map(t=>({role:t.roleId,title:t.title,status:t.status})),parallelObserved}).catch(()=>{})},30000);
 const execute=async(nativeFallback=false)=>{
  const created=state().newSession('team','qa-project');check(created,'创建会话失败');activeId=created.id;parallelObserved=false;
  state().update({sessions:state().sessions.map(s=>s.id===activeId?{...s,permissionMode:'full',name:nativeFallback?'Codex 原生low真实协作':'DeepSeek low真实协作',renamed:true}:s)});
  await post('progress',{stage:'starting',engine:nativeFallback?'Codex native low':'Codex + DeepSeek v4 pro low'});
  await state().send(${JSON.stringify(objective)},[],{sessionId:activeId});
  await until(()=>['complete','waiting','error'].includes(chat(activeId)?.teamRun?.status),'真实并行执行和独立复核');
  const session=chat(activeId);sessions.push(snapshot(session));return session;
 };
 let session=await execute(false);
 if(session.teamRun.status!=='complete'){
  const failure=[session.teamRun.detail,...session.messages.flatMap(m=>m.blocks.map(b=>b.text||''))].join('\\n');
  if(!/quota|insufficient|balance|credit|billing|usage.limit|余额|额度|配额/i.test(failure))throw Error('真实任务未完成：'+session.teamRun.status+' '+session.teamRun.detail);
  await post('progress',{stage:'fallback',reason:'configured-model-quota'});await state().stop(activeId);
  state().update({roles:state().roles.map(r=>({...r,profileId:'',reasoningEffort:'low'}))});session=await execute(true);
 }
 check(session.teamRun.status==='complete','真实任务未完成');check(parallelObserved,'未观察到两个独立执行任务并行');
 const run=session.teamRun;check(run.review?.verdict==='pass','没有独立复核通过回执');check(run.tasks.some(t=>t.phase==='review'&&t.roleId==='reviewer'&&t.status==='completed'),'缺少独立复核执行');
 const writers=['qa-alpha','qa-beta'].map(roleId=>run.tasks.filter(t=>t.phase==='work'&&t.status==='completed'&&t.roleId===roleId).at(-1)).filter(Boolean);check(writers.length===2,'两个作者没有实际执行');
 const collaboration=await call('host_collaboration_read',{id:run.id,sessionId:session.id});
 check(collaboration?.policy==='git-task-isolated','未启用真实工作副本隔离');const attempts=writers.map(t=>collaboration.attempts.filter(a=>a.taskId===t.id).at(-1));
 check(attempts.every(Boolean)&&new Set(attempts.map(a=>a.workingDirectory)).size===2,'两个作者未使用不同工作副本');
 check(attempts.every(a=>a.workingDirectory!==${JSON.stringify(project)}),'执行误写源项目');
 check(writers.every(t=>collaboration.manifests.some(m=>m.taskId===t.id&&m.succeeded&&!m.checkpoint&&m.files.length)),'缺少作者的不可变成果清单');
 await post('before-finalize',{});
 const prepared=await call('host_collaboration_prepare_integration',{id:run.id,sessionId:session.id});
 const integration=prepared.teamRun?.collaboration?.integration||prepared.collaboration?.integration||(await call('host_collaboration_read',{id:run.id,sessionId:session.id})).integration;
 check(integration?.id,'未生成整合版本');
 await call('host_collaboration_finalize',{commandId:crypto.randomUUID(),id:run.id,sessionId:session.id,integrationId:integration.id});
 await until(()=>chat(session.id)?.teamRun?.collaboration?.integration?.state==='finalized','合入回执',30000);
 await until(()=>state().roleRecords?.memories.some(m=>m.state==='proposed'&&m.source.teamRunId===run.id),'已验收成果自动形成资料提议',30000);
 const proposals=state().roleRecords.memories.filter(m=>m.source.teamRunId===run.id);check(proposals.every(m=>m.scope.kind==='project'&&m.scope.workspaceId==='qa-project'&&m.source.reviewSnapshot===run.review.snapshot),'资料来源和项目范围错误');
 const assets=await call('plugin_surface_assets',{pluginId:plugin.id});state().update({plugins:state().plugins.map(p=>p.id===plugin.id?{...p,...assets,assetsDeferred:false,script:assets.script+${JSON.stringify(consoleProbe)}}:p),activeSession:session.id,activeWorkspace:'qa-project',tool:'files',toolWidth:800,pluginId:plugin.id,pluginSurface:'tool',page:'workbench'});
 useToolDock.getState().activateContext(session.id);useToolDock.getState().open('plugin',{sessionId:session.id,pluginId:plugin.id,title:'团队执行台'});
 await until(()=>window.__lumoCollaborationConsoleQa,'真实原生执行台',60000);check(window.__lumoCollaborationConsoleQa.passed,'执行台检查失败：'+window.__lumoCollaborationConsoleQa.error);
 const candidate=proposals.find(m=>['qa-alpha','qa-beta'].includes(m.roleId))||proposals[0];state().update({page:'settings',settingsTarget:{tab:'roles',itemId:candidate.roleId}});
 await until(()=>document.querySelector('.role-records'),'角色记录界面',30000);[...document.querySelectorAll('.role-records-segments button')].find(b=>b.textContent.includes('资料')).click();
 const row=()=>[...document.querySelectorAll('.role-memory-row')].find(node=>node.querySelector('.role-memory-content')?.textContent===candidate.content);
 await until(()=>row(),'真实资料提议行',15000);[...row().querySelectorAll('button')].find(b=>b.textContent.trim()==='采纳').click();
 await until(()=>state().roleRecords.memories.find(m=>m.id===candidate.id)?.state==='active','资料采纳');await state().save();
 await post('capture',{stage:'role-memory'});[...row().querySelectorAll('button')].find(b=>b.textContent.trim()==='撤回').click();
 await until(()=>state().roleRecords.memories.find(m=>m.id===candidate.id)?.state==='withdrawn','资料撤回');await state().save();
 check(!selectRoleMemoryContext(state().roleRecords,{roleId:candidate.roleId,workspaceId:'qa-project',query:'',budget:1600}).sources.some(s=>s.memoryId===candidate.id),'撤回资料仍被新输入选中');
 const durable=await call('load_state');check(durable.roleRecords.memories.find(m=>m.id===candidate.id)?.state==='withdrawn','角色资料未真实落盘');
 const final=chat(session.id);await post('result',{passed:true,engine:'installed Codex + real upstream model + production Tauri/WebKit/SQLite scheduler',parallelObserved,independentReview:true,isolatedWorkcopies:true,versionedManifests:true,explicitFinalization:true,automaticMemoryProposals:proposals.length,memoryAcceptedAndWithdrawn:true,console:window.__lumoCollaborationConsoleQa,sessions:[...sessions.slice(0,-1),snapshot(final)],roleRecords:{version:1,conversations:state().roleRecords.conversations,memories:state().roleRecords.memories}});
}catch(error){await post('result',{passed:false,error:String(error),sessions:state().sessions.map(snapshot)})}finally{clearInterval(ticker);unlisten?.()}})();`;

async function assertNoSecrets(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) await assertNoSecrets(path);
    else if (/\.(?:js|html|json|map)$/.test(item.name))
      assert(
        !(await readFile(path, "utf8")).includes(secret),
        "Credential must never occur in QA build assets",
      );
  }
}
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: join(output, "frontend"), emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "real-collaboration-qa",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
          if (id === resolve("apps/desktop/src/lib/plugins/dispatcher.ts")) {
            const anchor = "    const requestStartedAt = performance.now();";
            assert(code.includes(anchor), "QA dispatcher instrumentation anchor changed");
            return code.replace(
              anchor,
              `${anchor}\n    if(method==='qa.collaboration.capture'){await fetch(${JSON.stringify(endpoint + "capture")},{method:'POST',body:JSON.stringify(args)});return null;}\n    if(method==='qa.collaboration.console'){(window as any).__lumoCollaborationConsoleQa=args;return null;}`,
            );
          }
        },
      },
    ],
  });
  await assertNoSecrets(join(output, "frontend"));
  const config = join(privateRoot, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      productName: "Lumo Collaboration Real QA",
      identifier,
      build: { beforeBuildCommand: "", frontendDist: join(output, "frontend") },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          { label: "main", title: "Lumo 协作真实验收", width: 1440, height: 940, focus: false },
        ],
      },
    }),
    { mode: 0o600 },
  );
  console.log(
    "COLLAB_QA",
    JSON.stringify({
      stage: "native-build",
      identifier,
      model: profile.model,
      reasoningEffort: "low",
      isolated: true,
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
      code === 0 ? done() : reject(Error(`Native build failed (${code})`)),
    );
  });
  const executable = join(privateRoot, "lumo-collaboration-qa");
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), executable);
  native = spawn(executable, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let timer;
  const report = await Promise.race([
    completed,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(Error("Actual collaboration model acceptance timed out")),
        timeoutMs + 180000,
      );
    }),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      scrub({
        ...report,
        captures,
        captureErrors,
        progress,
        identifier,
        checkedAt: new Date().toISOString(),
      }),
      null,
      2,
    ),
  );
  assert(report.passed, report.error || "Native real-model collaboration did not pass");
  const finalSession = report.sessions.at(-1);
  const run = finalSession.teamRun;
  const delivery = (name) => {
    const path = run.governance.finalArtifacts.find((path) => basename(path) === name);
    assert(path, `Missing registered ${name}`);
    const absolute = resolve(project, path);
    assert(absolute.startsWith(project + "/"), "Final artifact must stay in the temporary project");
    return absolute;
  };
  assert.deepEqual(JSON.parse(await readFile(delivery("alpha.json"), "utf8")), {
    side: "alpha",
    value: 17,
  });
  assert.deepEqual(JSON.parse(await readFile(delivery("beta.json"), "utf8")), {
    side: "beta",
    value: 25,
  });
  assert.equal(
    git(["status", "--porcelain=v1", "--untracked-files=all"]),
    "",
    "Final source should be a clean committed integration",
  );
  assert.equal(run.collaboration.integration.state, "finalized");
  assert.notEqual(git(["rev-parse", "HEAD"]), baseCommit);
  const artifacts = join(output, "artifacts");
  await mkdir(artifacts, { recursive: true });
  for (const name of ["alpha.json", "beta.json"])
    await copyFile(delivery(name), join(artifacts, name));
  await cp(join(project, "README.md"), join(artifacts, "README.md"));
  const verified = {
    passed: true,
    actualModel: true,
    protocolFixture: false,
    modelPreference: profile.model,
    reasoningEffort: "low",
    parallelObserved: report.parallelObserved,
    independentReview: report.independentReview,
    sourceUnchangedUntilFinalized: true,
    finalArtifactsVerified: true,
    workcopyCount: run.collaboration.attempts.length,
    manifestCount: run.collaboration.manifests.length,
    automaticMemoryProposals: report.automaticMemoryProposals,
    acceptedAndWithdrawnPersisted: report.memoryAcceptedAndWithdrawn,
    console: report.console,
    captures,
    captureErrors,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(join(output, "verified.json"), JSON.stringify(verified, null, 2));
  console.log("PASS real collaboration", JSON.stringify(verified));
} catch (error) {
  await writeFile(
    join(output, "failure.json"),
    JSON.stringify(
      scrub({
        passed: false,
        error: String(error),
        progress,
        captures,
        captureErrors,
        checkedAt: new Date().toISOString(),
      }),
      null,
      2,
    ),
  );
  throw Error(scrub(String(error)));
} finally {
  if (native && native.exitCode === null) {
    native.kill();
    let timeout;
    await Promise.race([
      new Promise((done) => native.once("exit", done)),
      new Promise((done) => {
        timeout = setTimeout(done, 3000);
      }),
    ]).finally(() => clearTimeout(timeout));
    if (native.exitCode === null && native.signalCode === null) native.kill("SIGKILL");
  }
  await new Promise((done) => server.close(done));
  await rm(privateRoot, { recursive: true, force: true });
  await rm(qaRoot, { recursive: true, force: true });
  // The check is informational: a concurrently used production app may save its own state.
  const currentDigest = createHash("sha256")
    .update(await readFile(productionFile))
    .digest("hex");
  console.log(
    "COLLAB_QA",
    JSON.stringify({
      stage: "cleanup",
      isolatedInstanceRemoved: true,
      productionSnapshotUnchanged: currentDigest === productionDigest,
    }),
  );
}
