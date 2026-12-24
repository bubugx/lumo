// Two real isolated Tauri instances and relay. A controlled stdio model peer
// exercises production dispatch, isolation, bundle import, review and finalize.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { createApp } from "../apps/server/src/app.ts";

const output = resolve("work/remote-collaboration-native-20261214");
const temp = await mkdtemp(join(tmpdir(), "lumo-remote-collab-"));
const projectA = join(temp, "project-a"),
  projectB = join(temp, "project-b");
const release = join(temp, "release-parent");
const logs = join(temp, "turns.jsonl");
await mkdir(projectA);
await mkdir(output, { recursive: true });
await writeFile(logs, "");
await writeFile(join(projectA, "README.md"), "# Shared immutable baseline\n");
const git = (cwd, args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
for (const args of [
  ["init"],
  ["config", "user.name", "QA"],
  ["config", "user.email", "qa@local.invalid"],
  ["add", "."],
  ["commit", "-m", "baseline"],
])
  git(projectA, args);
git(temp, ["clone", "--no-hardlinks", projectA, projectB]);
const base = git(projectA, ["rev-parse", "HEAD"]);
assert.equal(git(projectB, ["rev-parse", "HEAD"]), base);
const relay = await createApp({ database: join(temp, "relay.sqlite"), logger: false });
await relay.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${relay.server.address().port}`;
const room = (await relay.inject({ method: "POST", url: "/v1/pairings" })).json();
const config = { ...room, server: origin, key: randomBytes(32).toString("base64"), trusted: true };
const token = randomBytes(24).toString("hex");
let complete;
const done = new Promise((resolveDone) => {
  complete = resolveDone;
});
const progress = [];
const children = [];
const identifiers = [];
const bridge = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Cache-Control", "no-store");
  if (!request.url?.startsWith(`/${token}/`)) {
    response.writeHead(404);
    response.end();
    return;
  }
  const route = request.url.slice(token.length + 2);
  if (route === "bootstrap") {
    response.end(
      JSON.stringify({
        config,
        link: `lumo://pair?${new URLSearchParams({ server: origin, room: config.room, token: config.mobileToken, key: config.key })}`,
      }),
    );
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const result = raw ? JSON.parse(raw) : {};
  if (route === "release") {
    assert.equal(
      git(projectA, ["status", "--porcelain=v1", "--untracked-files=normal"]),
      "",
      "Parent source changed before finalize",
    );
    assert.equal(
      git(projectB, ["status", "--porcelain=v1", "--untracked-files=normal"]),
      "",
      "Remote source changed despite task isolation",
    );
    await writeFile(release, "ready");
  } else if (route === "progress") {
    progress.push(result);
    console.log("REMOTE_QA", JSON.stringify(result));
  } else if (route === "result") complete(result);
  response.end('{"ok":true}');
});
await new Promise((r) => bridge.listen(0, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${bridge.address().port}/${token}/`;
const agent = (side) => ({
  id: "codex",
  name: "Controlled native protocol QA",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/collaboration-remote-peer.mjs")],
  protocol: "codex",
  env: {
    LUMO_REMOTE_QA_SIDE: side,
    LUMO_REMOTE_QA_LOG: logs,
    LUMO_REMOTE_QA_RELEASE: release,
  },
  description: "Controlled stdio fixture; no model request",
  color: "#777777",
});
const roles = [
  ["architect", "项目统筹"],
  ["worker", "远端调度执行者"],
  ["reviewer", "独立复核员"],
].map(([id, name]) => ({
  id,
  name,
  identity: `${name}，使用实际回执与文件验证。`,
  agentId: "codex",
  profileId: "",
  color: "#777777",
}));
const common = `import React from'react';import{createRoot}from'react-dom/client';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';import{App}from'./App';import{desktopRemote}from'./lib/remote';import{devices,deviceCoordinator}from'./lib/devices';import{handleDeviceTool}from'./lib/device-conversation';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';
const endpoint=${JSON.stringify(endpoint)},wait=ms=>new Promise(r=>setTimeout(r,ms)),state=()=>useHub.getState();const post=async(route,data)=>{const response=await fetch(endpoint+route,{method:'POST',body:JSON.stringify(data)});if(!response.ok)throw Error('QA '+route+' failed');return response.json()};const until=async(test,label)=>{const end=Date.now()+120000;while(Date.now()<end){if(await test())return;await wait(100)}throw Error('Timed out: '+label+' notice='+state().notice)};const check=(v,m)=>{if(!v)throw Error(m)};`;
function source(side) {
  const remote = side === "remote";
  return (
    common +
    `
(async()=>{try{
 const bootstrap=await(await fetch(endpoint+'bootstrap')).json();
 const seed={...initial,agents:[${JSON.stringify(agent(side))}],roles:${JSON.stringify(roles)},roleCatalogVersion:999,profiles:[],plugins:[],resources:[],workspaces:[{id:'project',name:'协作映射项目',path:${JSON.stringify(remote ? projectB : projectA)}}],sessions:[],activeSession:'',activeWorkspace:'project',petEnabled:false,activityFloatEnabled:false,hostEventCursor:0};
 await call('save_state',{snapshot:seed});useHub.setState(seed);useHub.setState({detect:async()=>useHub.setState({detections:[{id:'codex',installed:true}],detecting:false}),scan:async()=>{}});createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);await until(()=>state().ready,'production store initialization');
 ${
   remote
     ? `const {startRemoteAccess}=await import('./lib/remote');await startRemoteAccess();await desktopRemote.rememberRemote(bootstrap.config);await desktopRemote.remoteStart(bootstrap.config);await post('progress',{side:'remote',ready:true});`
     : `
 await devices.connect(bootstrap.link);await until(()=>devices.state.status==='connected','remote trusted consent');const deviceId=devices.state.activeDeviceId;
 await until(()=>devices.snapshotFor(deviceId)?.snapshot.capabilities?.includes('collaboration_workcopies'),'remote capability snapshot');
 const created=state().newSession('team','project');const sessionId=created.id;
 state().update({sessions:state().sessions.map(s=>s.id===sessionId?{...s,permissionMode:'full',deviceTargets:[{deviceId,workspaceId:'project',agentId:'codex'}]}:s)});
 await state().send('请完成真实远端隔离JSON成果并取回，独立复核后交付。',[],{sessionId});
 await until(()=>state().sessions.find(s=>s.id===sessionId)?.teamRun?.tasks.some(t=>t.id==='remote-parent'&&t.status==='running'),'active parent task');
 const parent=()=>state().sessions.find(s=>s.id===sessionId);const work=parent().teamRun.tasks.find(t=>t.id==='remote-parent');
 await until(()=>parent().messages.some(m=>m.id===work.messageId&&m.runId),'real parent attempt ID');
 const runId=parent().messages.find(m=>m.id===work.messageId).runId;
 const dispatched=await handleDeviceTool(sessionId,'device_dispatch',{deviceId,instruction:'REMOTE_NATIVE_WRITE'},runId);const taskId=dispatched.tasks[0].id;
 await post('progress',{side:'parent',stage:'dispatched',taskId});
 let received;await until(async()=>{received=await handleDeviceTool(sessionId,'device_wait',{taskId},runId);return received.task.status==='completed'&&received.importedManifests?.length},'remote work -> manifest bundle -> import');
 check(parent().teamRun.collaboration.imports.length>0,'Import did not reach native parent state');
 await post('progress',{side:'parent',stage:'imported',count:received.importedManifests.length});await post('release',{});
 await until(()=>['complete','waiting','error'].includes(parent().teamRun.status),'combined independent review and delivery');check(parent().teamRun.status==='complete',JSON.stringify(parent().teamRun));
 check(parent().teamRun.review?.verdict==='pass','No independent passing review');
 const workflow=parent().teamRun.id;await call('host_collaboration_prepare_integration',{id:workflow,sessionId});const collaboration=await call('host_collaboration_read',{id:workflow,sessionId});
 await call('host_collaboration_finalize',{commandId:crypto.randomUUID(),id:workflow,sessionId,integrationId:collaboration.integration.id});
 await until(()=>parent().teamRun.collaboration.integration?.state==='finalized','finalization receipt');
 const remoteSession=devices.snapshotFor(deviceId)?.snapshot.sessions.find(s=>s.id===received.task.sessionId);
 await state().save();await post('result',{passed:true,parent:parent(),remoteSession,deviceTask:received.task,imports:parent().teamRun.collaboration.imports,review:parent().teamRun.review});
 `
 }
}catch(error){await post('result',{passed:false,side:${JSON.stringify(side)},error:String(error),sessions:state().sessions.map(s=>({id:s.id,status:s.status,deviceTask:s.deviceTask,teamRun:s.teamRun,messages:s.messages}))})}})();`
  );
}
try {
  for (const side of ["remote", "parent"]) {
    const frontend = join(output, `frontend-${side}`);
    await build({
      root: resolve("apps/desktop"),
      configFile: resolve("apps/desktop/vite.config.ts"),
      define: { "import.meta.env.VITE_LUMO_API": JSON.stringify(origin) },
      build: { outDir: frontend, emptyOutDir: true, reportCompressedSize: false },
      plugins: [
        {
          name: `remote-collaboration-${side}`,
          enforce: "pre",
          transform(code, id) {
            if (id === resolve("apps/desktop/src/main.tsx")) return source(side);
          },
        },
      ],
    });
    const identifier = `studio.lumo.qa.remote-collaboration-${side}-${Date.now()}`;
    identifiers.push(identifier);
    const config = join(temp, `${side}.json`);
    await writeFile(
      config,
      JSON.stringify({
        productName: `Lumo Remote ${side} QA`,
        identifier,
        build: { beforeBuildCommand: "", frontendDist: frontend },
        bundle: { active: false, createUpdaterArtifacts: false },
        app: {
          windows: [
            {
              label: "main",
              title: `远端协作${side}原生验收`,
              width: 1100,
              height: 760,
              focus: false,
            },
          ],
        },
      }),
    );
    await new Promise((doneBuild, reject) => {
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
          env: { ...process.env, VITE_LUMO_API: origin },
        },
      );
      child.on("error", reject);
      child.on("exit", (code) =>
        code === 0 ? doneBuild() : reject(Error(`Native build ${side}: ${code}`)),
      );
    });
    const executable = join(temp, `lumo-${side}`);
    await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), executable);
    children.push(
      spawn(executable, [], {
        stdio: "ignore",
        env: {
          ...process.env,
          NO_PROXY: "localhost,127.0.0.1,::1",
          no_proxy: "localhost,127.0.0.1,::1",
        },
      }),
    );
    console.log("REMOTE_QA", JSON.stringify({ stage: "native-started", side }));
  }
  let timer;
  const report = await Promise.race([
    done,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Remote collaboration native timeout")), 180000);
    }),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    join(output, "result.json"),
    JSON.stringify({ ...report, progress, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert(report.passed, report.error);
  assert.deepEqual(JSON.parse(await readFile(join(projectA, "remote.json"), "utf8")), {
    source: "remote-isolated",
    total: 42,
  });
  assert.equal(git(projectB, ["status", "--porcelain=v1", "--untracked-files=normal"]), "");
  assert.notEqual(git(projectA, ["rev-parse", "HEAD"]), base);
  assert(report.imports.some((item) => item.source.deviceTaskId === report.deviceTask.id));
  const verified = {
    passed: true,
    productionRpc: true,
    realRelay: true,
    nativeInstances: 2,
    isolatedDataDirectories: true,
    actualModel: false,
    controlledCliPeer: true,
    remoteSubsessionIsolated: true,
    immutableManifestTakenAndImported: true,
    parentAttemptMapping: true,
    independentCombinedReview: true,
    sourcePreservedUntilFinalize: true,
    finalJsonVerified: true,
    remoteSourcePreserved: true,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(join(output, "verified.json"), JSON.stringify(verified, null, 2));
  console.log("PASS remote collaboration native", JSON.stringify(verified));
} finally {
  for (const child of children) child.kill();
  await new Promise((doneDelay) => setTimeout(doneDelay, 300));
  await new Promise((close) => bridge.close(close));
  await relay.close();
  for (const identifier of identifiers)
    await rm(join(homedir(), ".lumo/instances", identifier), { recursive: true, force: true });
  await rm(temp, { recursive: true, force: true });
}
