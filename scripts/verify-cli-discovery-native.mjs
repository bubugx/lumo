import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";

const repository = resolve(import.meta.dirname, "..");
const temporary = await mkdtemp(join(process.env.LUMO_CLI_QA_TEMP || tmpdir(), "cli-discovery-"));
const output = resolve(process.env.LUMO_CLI_QA_OUTPUT || "work/qa/cli-discovery");
const site = join(temporary, "site");
const project = join(temporary, "project");
const account = join(temporary, "account");
await Promise.all([mkdir(output, { recursive: true }), mkdir(project), mkdir(account)]);
const agent = {
  id: "codex",
  name: "Codex",
  protocol: "codex",
  command: process.execPath,
  args: [join(repository, "apps/desktop/tests/fixtures/connection-peer.mjs")],
  env: { CODEX_HOME: account },
  color: "#777",
  description: "Local protocol fixture",
};
let finish, child, timer;
const completion = new Promise((done) => {
  finish = done;
});
const server = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of request) raw += chunk;
  response.end("ok");
  if (request.url === "/done") finish(JSON.parse(raw));
  else console.log(raw);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const identifier = "studio.lumo.qa.cli-discovery-" + Date.now();
const source = String.raw`
import React from 'react';import{createRoot}from'react-dom/client';
import{useHub}from'./lib/store';import{initial,AGENTS}from'./lib/hub-defaults';
import{call}from'./lib/bridge';import{Conversation}from'./components/Conversation';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
localStorage.setItem('lumo.telemetry','false');
const endpoint=${JSON.stringify(endpoint)};
const post=(path,data)=>fetch(endpoint+path,{method:'POST',body:JSON.stringify(data)});
const wait=ms=>new Promise(done=>setTimeout(done,ms));
const until=async(predicate,label)=>{for(let i=0;i<800;i++){if(await predicate())return;await wait(30)}throw Error('Timeout '+label)};
const state=()=>useHub.getState(), checks=[];
const check=(value,name)=>{if(!value)throw Error(name);checks.push(name)};
let detectionCalls=0, releaseDetection;
window.__cliDetectionGate=()=>{detectionCalls++;return new Promise(done=>{releaseDetection=done})};
const session=id=>state().sessions.find(session=>session.id===id);
const text=id=>session(id).messages.flatMap(message=>message.blocks.map(block=>block.text)).join('\n');
(async()=>{try{
 const fixtureAgent=${JSON.stringify(agent)};
 const sessions=['startup','stale','missing'].map(id=>({id,name:'CLI 验收 '+id,workspaceId:'project',agentId:'codex',mode:'single',profileId:'',roleIds:[],nativeIds:{},messages:[],status:'idle',permissionMode:'ask',created:Date.now()}));
 await call('save_state',{snapshot:{...initial,agents:[fixtureAgent],resources:[],roles:[],plugins:[],profiles:[],providerInstances:[],sessions,workspaces:[{id:'project',name:'隔离验收项目',path:${JSON.stringify(project)}}],activeSession:'startup',activeWorkspace:'project',petEnabled:false,activityFloatEnabled:false,hostEventCursor:0}});
 await state().init();
 createRoot(document.getElementById('root')).render(<div style={{display:'flex',height:'100vh'}}><Conversation/></div>);
 await until(()=>state().detecting&&releaseDetection,'startup discovery in progress');
 check(state().detections.length===0,'startup begins with no discovery cache');
 const repeated=state().detect();
 await state().send('继续任务，检测尚未完成时发送',[], {sessionId:'startup'});
 await until(()=>session('startup').status==='completed'&&text('startup').includes('POOL_OUTPUT'),'startup task completes');
 check(state().detecting&&detectionCalls===1,'task completes while one shared startup discovery remains pending');
 check(!text('startup').includes('尚未检测到'),'no false CLI missing error during startup');
 await post('/progress',{checked:'native turn completed with detection still pending'});
 useHub.setState({detections:[{id:'codex',installed:false}]});
 await state().send('继续任务，检测缓存为未安装',[],{sessionId:'stale'});
 await until(()=>session('stale').status==='completed'&&text('stale').includes('POOL_OUTPUT'),'stale cache task completes');
 check(session('stale').messages.filter(message=>message.role==='user').length===1,'stale negative cache does not reject or duplicate the turn');
 state().update({agents:[{...fixtureAgent,command:${JSON.stringify(join(temporary, "missing-codex"))}}]});
 await state().send('真实缺少可执行文件时保留错误',[],{sessionId:'missing'});
 await until(()=>session('missing').status==='error','actual missing CLI failure');
 check(text('missing').includes('没有找到 Agent CLI'),'missing executable reports the actual native launch error');
 check(!session('missing').messages.some(message=>message.role==='assistant'&&message.status==='completed'),'failed native launch is not presented as completed');
 releaseDetection([{id:'codex',installed:true,path:fixtureAgent.command}]);
 await until(()=>detectionCalls===2,'configuration change triggers latest discovery');
 check(!state().detections.length,'old successful discovery result does not overwrite changed command');
 releaseDetection([{id:'codex',installed:false}]);
 await repeated;
 await until(()=>!state().detecting,'latest discovery settled');
 check(state().detections[0]?.installed===false,'latest discovery publishes the current CLI configuration');
 window.__cliDetectionGate=undefined;
 const explicit=await call('detect_agents',{agents:[fixtureAgent]});
 check(explicit[0]?.installed&&explicit[0]?.path===fixtureAgent.command,'explicit CLI paths remain detectable without a PATH installation');
 const actual=await call('detect_agents',{agents:[AGENTS.find(agent=>agent.id==='codex')]});
 const actualCLI=actual.find(result=>result.id==='codex');
 check(actualCLI?.installed===false||Boolean(actualCLI?.path),'default Codex detection reports installed or missing');
 check(!['/Applications/Codex.app/Contents/Resources/codex','/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'].includes(actualCLI?.path),"default detection does not borrow another application's private Codex");
 await post('/done',{passed:true,engine:'actual macOS WKWebView, IPC, host queue and local Codex protocol fixture',checks,detectionCalls,actualCLI:{installed:actualCLI.installed,path:actualCLI.path,version:actualCLI.version},statuses:sessions.map(({id})=>({id,status:session(id).status}))});
}catch(error){await post('/done',{passed:false,checks,error:String(error.stack||error),statuses:state().sessions.map(session=>({id:session.id,status:session.status})),notice:state().notice})}})();
`;
try {
  await build({
    root: join(repository, "apps/desktop"),
    configFile: join(repository, "apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: site, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "cli-discovery-acceptance",
        enforce: "pre",
        transform(code, id) {
          if (id === join(repository, "apps/desktop/src/main.tsx")) return source;
          if (id === join(repository, "apps/desktop/src/lib/bridge.ts"))
            return code.replace(
              "  if (desktop) {",
              '  if (command === "detect_agents" && (window as any).__cliDetectionGate) return (window as any).__cliDetectionGate(args);\n  if (desktop) {',
            );
        },
      },
    ],
  });
  const config = join(temporary, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: site },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "CLI 检测验收", width: 1100, height: 800 }] },
    }),
  );
  await new Promise((done, reject) => {
    const process = spawn(
      globalThis.process.execPath,
      [
        join(repository, "node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      {
        cwd: join(repository, "apps/desktop"),
        stdio: "inherit",
        env: { ...globalThis.process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" },
      },
    );
    process.on("error", reject);
    process.on("exit", (code) =>
      code === 0 ? done() : reject(Error("Native build failed " + code)),
    );
  });
  const binary = join(temporary, "native-lumo");
  await copyFile(join(repository, "apps/desktop/src-tauri/target/debug/lumo"), binary);
  child = spawn(binary, [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1" },
  });
  child.on("error", (error) => finish({ passed: false, error: String(error) }));
  const result = await Promise.race([
    completion,
    new Promise((done) => {
      timer = setTimeout(
        () => done({ passed: false, error: "Native acceptance timed out" }),
        90000,
      );
    }),
  ]);
  await writeFile(join(output, "cli-native-result.json"), JSON.stringify(result, null, 2) + "\n");
  assert.equal(result.passed, true, JSON.stringify(result));
  console.log("PASS", JSON.stringify(result, null, 2));
} finally {
  clearTimeout(timer);
  child?.kill();
  server.close();
}
