// Replay saved real-model results in the production Tauri App and native plugin WebView.
// This checks rendering only: it never starts a model or replays file mutations.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { PNG } from "pngjs";
import assert from "node:assert/strict";

const exec = promisify(execFile);
const output = resolve("work/collaboration-native-visual-20261214");
const recordedPath = resolve("work/collaboration-real-20261214-final/result.json");
const recorded = JSON.parse(await readFile(recordedPath, "utf8"));
assert(recorded.passed && recorded.sessions.at(-1).teamRun.status === "complete");
const privateRoot = await mkdtemp(join(tmpdir(), "lumo-collaboration-visual-"));
const identifier = `studio.lumo.qa.collaboration-visual-${Date.now()}`;
const qaRoot = join(homedir(), ".lumo/instances", identifier);
const token = randomBytes(24).toString("hex");
const captures = [];
let native, finish;
const done = new Promise((resolveDone) => {
  finish = resolveDone;
});
await mkdir(output, { recursive: true });
const probe = join(privateRoot, "window.swift");
await writeFile(
  probe,
  `import CoreGraphics
import Foundation
let pid=Int(CommandLine.arguments[1])!
let rows=CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]
if let row=rows.first(where:{row in
 let bounds=row[kCGWindowBounds as String] as? [String:Any] ?? [:]
 return (row[kCGWindowOwnerPID as String] as? Int)==pid && (row[kCGWindowLayer as String] as? Int)==0 && ((bounds["Width"] as? NSNumber)?.doubleValue ?? 0) > 800 && ((bounds["Height"] as? NSNumber)?.doubleValue ?? 0) > 400
}) {print(row[kCGWindowNumber as String]!)}
`,
);
async function capture(stage) {
  assert(
    /^(console-(roles|devices|handoffs)-(light|dark)|console-detail-dark|role-memory-light|workspace-summary-light)$/.test(
      stage,
    ),
  );
  const { stdout } = await exec("swift", [probe, String(native.pid)], { timeout: 20000 });
  assert(/^\d+$/.test(stdout.trim()), "Content window unavailable (menu bars are excluded)");
  const file = join(output, `${stage}.png`);
  await exec("screencapture", ["-x", "-o", `-l${stdout.trim()}`, file], { timeout: 15000 });
  const png = PNG.sync.read(await readFile(file));
  assert(png.width > 800 && png.height > 400, "Capture is not a full content window");
  captures.push({ stage, file: `${stage}.png`, width: png.width, height: png.height });
}
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.end();
    return;
  }
  if (!req.url?.startsWith(`/${token}/`)) {
    res.writeHead(404);
    res.end();
    return;
  }
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const row = raw ? JSON.parse(raw) : {};
    const route = req.url.slice(token.length + 2);
    console.log("NATIVE_VISUAL", route, row.stage || row.error || "");
    if (route === "capture") await capture(row.stage);
    else if (route === "result") finish(row);
    else throw Error("Unknown route");
    res.setHeader("Content-Type", "application/json");
    res.end('{"ok":true}');
  } catch (error) {
    res.writeHead(500);
    res.end(JSON.stringify({ error: String(error) }));
    finish({ passed: false, error: String(error) });
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${server.address().port}/${token}/`;
const consoleProbe = `;(async()=>{
 if(lumo.isRuntime)return;
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const until=async fn=>{for(let n=0;n<400;n++){if(fn())return;await wait(100)}throw Error('Native console not ready')};
 const painted=()=>wait(250);
 const errors=[];window.addEventListener('error',e=>errors.push(String(e.message)));window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
 try{
  let initialRetries=0;
  await until(()=>{
   if(document.querySelector('[data-testid="console-view-roles"]'))return true;
   const retry=[...document.querySelectorAll('[data-testid="console-empty"] button')].find(b=>b.textContent.includes('重新读取'));
   if(retry&&!retry.disabled&&initialRetries<3){initialRetries++;retry.click();}
   return false;
  });
  if(!await lumo.invoke('qa.visual.claim'))return;
  const snapshot=await lumo.invoke('collaboration.snapshot');
  if(snapshot.attempts.length!==6||snapshot.manifests.length!==5||snapshot.roles.length!==4)throw Error('Recorded execution projection changed');
  for(const theme of ['light','dark']){
   await lumo.invoke('qa.visual.theme',{mode:theme});
   await until(()=>document.documentElement.dataset.theme===theme);await painted();
   for(const view of ['roles','devices','handoffs']){
    document.querySelector('[data-testid="console-view-'+view+'"]').click();await painted();
    if(document.documentElement.scrollWidth>innerWidth+1)throw Error('Console horizontal overflow');
    await lumo.invoke('qa.visual.capture',{stage:'console-'+view+'-'+theme});
   }
  }
  document.querySelector('[data-testid="console-view-roles"]').click();await painted();
  document.querySelector('.task-open').click();await until(()=>document.querySelector('[data-testid="console-detail"]'));await painted();
  await lumo.invoke('qa.visual.capture',{stage:'console-detail-dark'});
  await lumo.invoke('qa.visual.console',{passed:true,roles:snapshot.roles.length,attempts:snapshot.attempts.length,manifests:snapshot.manifests.length,views:3,themePropagation:true,detail:true,initialRetries});
 }catch(error){await lumo.invoke('qa.visual.console',{passed:false,error:String(error),errors,body:document.body.innerText.slice(0,3000),html:document.body.innerHTML.slice(0,1000),snapshot:await lumo.invoke('collaboration.snapshot').catch(e=>String(e))})}
})();`;
const source = `
import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';import{initializeTheme,useTheme}from'./lib/theme';import{useToolDock}from'./lib/tool-dock';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';
const errors=[];const wait=ms=>new Promise(r=>setTimeout(r,ms)),state=()=>useHub.getState(),endpoint=${JSON.stringify(endpoint)};
const post=async(route,row)=>{const response=await fetch(endpoint+route,{method:'POST',body:JSON.stringify(row)});if(!response.ok)throw Error(await response.text());return response.json()};
const until=async(fn,label)=>{for(let n=0;n<600;n++){if(fn())return;await wait(100)}throw Error('Timed out '+label)};
localStorage.setItem('lumo.telemetry','false');initializeTheme();window.__visualTheme=mode=>useTheme.getState().set({mode});
(async()=>{try{
 const plugin=await call('install_plugin',{directory:${JSON.stringify(resolve("plugins/team-console"))}});plugin.enabled=true;
 const blank={...initial,plugins:[plugin],sessions:[],resources:[],petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null,hostEventCursor:0};
 await call('save_state',{snapshot:blank});useHub.setState(blank);createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>state().ready,'App initialization');
 const recorded=${JSON.stringify({ sessions: recorded.sessions, roleRecords: recorded.roleRecords })};
 const roles=[['architect','项目统筹'],['qa-alpha','资料作者甲'],['qa-beta','资料作者乙'],['reviewer','独立质量复核员']].map(([id,name])=>({id,name,agentId:'codex',profileId:'',identity:'',reasoningEffort:'low',color:'#777777'}));
 const session={...recorded.sessions.at(-1),roleIds:roles.map(r=>r.id),nativeIds:{},agentId:'codex',profileId:'',renamed:true};
 const assets=await call('plugin_surface_assets',{pluginId:plugin.id});
 state().update({sessions:[session],roles,roleCatalogVersion:999,roleRecords:recorded.roleRecords,workspaces:[{id:session.workspaceId,name:'协作真实验收记录',path:session.teamRun.collaboration.sourceRoot}],plugins:[{...plugin,...assets,assetsDeferred:false,script:assets.script}],activeSession:session.id,activeWorkspace:session.workspaceId,toolWidth:800,tool:null,pluginId:'',pluginSurface:'',page:'settings',sidebarCollapsed:true});
 await state().save();
 useToolDock.getState().activateContext(session.id);useToolDock.getState().open('plugin',{sessionId:session.id,pluginId:plugin.id,title:'团队执行台'});
 state().update({page:'workbench',tool:'files',pluginId:plugin.id,pluginSurface:'tool'});
 await until(()=>{const panel=document.querySelector('.app-tools:not(.is-floating)');return panel&&panel.getBoundingClientRect().width>600},'Full workbench tool panel');
 await until(()=>window.__visualConsole,'Native plugin');if(!window.__visualConsole.passed)throw Error(window.__visualConsole.error);
 useTheme.getState().set({mode:'light'});
 const candidate=state().roleRecords.memories.find(m=>m.state==='proposed');if(!candidate)throw Error('No real memory proposals');
 state().update({page:'settings',settingsTarget:{tab:'roles',itemId:candidate.roleId}});
 await until(()=>document.querySelector('.role-records'),'Role records');
 [...document.querySelectorAll('.role-records-segments button')].find(b=>b.textContent.includes('资料')).click();
 await until(()=>document.querySelector('.role-memory-row'),'Memory proposals');await wait(150);await post('capture',{stage:'role-memory-light'});
 state().update({page:'workbench',sessions:state().sessions.map(s=>({...s,collaborationView:'summary'}))});
 await until(()=>document.querySelector('[aria-label="协作摘要"]'),'Optional summary');await wait(150);await post('capture',{stage:'workspace-summary-light'});
 await post('result',{passed:true,visualReplay:true,actualModel:false,modelCalls:0,source:'work/collaboration-real-20261214-final/result.json',engine:'production App + native PluginHost in macOS Tauri/WebKit',console:window.__visualConsole,roleProposals:true,optionalSummary:true});
 }catch(error){await post('result',{passed:false,error:String(error),errors,console:window.__visualConsole,body:document.body.innerText.slice(0,3000)})}
})();`;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: join(output, "frontend"), emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "native-visual-qa",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
          if (id === resolve("apps/desktop/src/lib/plugins/sandbox.ts")) {
            assert(code.includes("${plugin.script}"));
            return code.replace(
              "${plugin.script}",
              "${plugin.script}${plugin.id==='lumo.team-console'?" +
                JSON.stringify(consoleProbe) +
                ":''}",
            );
          }
          if (id === resolve("apps/desktop/src/lib/plugins/dispatcher.ts")) {
            const anchor = "    const requestStartedAt = performance.now();";
            assert(code.includes(anchor));
            return code.replace(
              anchor,
              `${anchor}\n    if(method==='qa.visual.claim'){if((window as any).__visualClaimed)return false;(window as any).__visualClaimed=true;return true;}\n    if(method==='qa.visual.theme'){(window as any).__visualTheme(args.mode);return null;}\n    if(method==='qa.visual.capture'){await fetch(${JSON.stringify(endpoint + "capture")},{method:'POST',body:JSON.stringify(args)});return null;}\n    if(method==='qa.visual.console'){(window as any).__visualConsole=args;return null;}`,
            );
          }
        },
      },
    ],
  });
  const config = join(privateRoot, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      productName: "Lumo Collaboration Visual QA",
      identifier,
      build: { beforeBuildCommand: "", frontendDist: join(output, "frontend") },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          { label: "main", title: "Lumo 协作原生界面验收", width: 1440, height: 940, focus: true },
        ],
      },
    }),
  );
  await new Promise((r, reject) => {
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
    child.on("exit", (c) => (c === 0 ? r() : reject(Error("Native build " + c))));
  });
  const executable = join(privateRoot, "lumo-native-visual");
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), executable);
  native = spawn(executable, [], { stdio: "inherit" });
  console.log("NATIVE_VISUAL launched", native.pid);
  let timer;
  const report = await Promise.race([
    done,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Native visual timeout")), 180000);
    }),
  ]).finally(() => clearTimeout(timer));
  assert(report.passed, JSON.stringify(report));
  assert.equal(captures.length, 9);
  assert.equal(new Set(captures.map((c) => c.stage)).size, 9);
  await writeFile(
    join(output, "result.json"),
    JSON.stringify({ ...report, captures, checkedAt: new Date().toISOString() }, null, 2),
  );
  console.log("PASS native visual replay", JSON.stringify({ captures, modelCalls: 0 }));
} catch (error) {
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      { passed: false, error: String(error), captures, checkedAt: new Date().toISOString() },
      null,
      2,
    ),
  );
  throw error;
} finally {
  native?.kill();
  await new Promise((r) => server.close(r));
  await rm(privateRoot, { recursive: true, force: true });
  await rm(qaRoot, { recursive: true, force: true });
}
