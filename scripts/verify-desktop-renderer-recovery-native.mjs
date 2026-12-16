// Real Tauri/WebKit, native pointer input and a deterministic CLI peer. All
// workspace data and child processes belong to a separate QA application ID.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { build } from "vite";

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const root = resolve(import.meta.dirname, "..");
const output = resolve(option("--output", "work/deploy/desktop-renderer-recovery"));
const tempRoot = option("--temp-root", tmpdir());
await mkdir(output, { recursive: true });
await mkdir(tempRoot, { recursive: true });
const temp = await mkdtemp(join(tempRoot, "renderer-recovery-"));
const site = join(temp, "site");
const identifier = "studio.lumo.qa.renderer-recovery-" + Date.now();
const qaRoot = join(homedir(), ".lumo/instances", identifier);
const project = join(temp, "project");
const runLog = join(temp, "launches.jsonl");
await mkdir(project);
const exec = promisify(execFile);
let phase = 0,
  child,
  finish,
  timer;
const done = new Promise((resolve) => (finish = resolve));
const checks = [];
const clicker = join(temp, "pointer.swift");
await writeFile(
  clicker,
  `import AppKit
import ApplicationServices
let pid=Int32(CommandLine.arguments[1])!
if CommandLine.arguments[2]=="window" {
 let windows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]
 if let row=windows.first(where:{($0[kCGWindowOwnerPID as String] as? Int32)==pid && ($0[kCGWindowLayer as String] as? Int)==0}){print(row[kCGWindowNumber as String]!)}
 exit(0)
}
guard CGPreflightPostEventAccess(),let app=NSRunningApplication(processIdentifier:pid) else{exit(2)}
app.activate(options:[])
Thread.sleep(forTimeInterval:0.25)
let point=CGPoint(x:Double(CommandLine.arguments[2])!,y:Double(CommandLine.arguments[3])!)
for type in [CGEventType.mouseMoved,.leftMouseDown,.leftMouseUp]{
 CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:point,mouseButton:.left)!.post(tap:.cghidEventTap)
 Thread.sleep(forTimeInterval:0.06)
}
`,
);
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    if (req.url === "/phase") {
      res.end(JSON.stringify({ phase }));
      return;
    }
    if (req.url === "/browser") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end("<!doctype html><h1>隔离浏览器恢复验收</h1><p>隐藏后，原生点击应到达主界面。</p>");
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const row = JSON.parse(raw);
    if (req.url === "/click") {
      assert(child && child.exitCode === null);
      await exec("swift", [clicker, String(child.pid), String(row.x), String(row.y)]);
    } else if (req.url === "/capture") {
      assert(/^[a-z-]+$/.test(row.name));
      const { stdout } = await exec("swift", [clicker, String(child.pid), "window"]);
      await exec("screencapture", ["-x", "-l" + stdout.trim(), join(output, row.name + ".png")]);
    } else if (req.url === "/reload") phase = row.phase;
    else if (req.url === "/crash") {
      assert.equal(row.hostProcessId, child.pid);
      assert(Number.isInteger(row.webProcessId) && row.webProcessId > 1);
      assert.notEqual(row.webProcessId, child.pid);
      phase = 2;
      // Only the PID returned by this isolated application's native diagnostic.
      process.kill(row.webProcessId, "SIGKILL");
    } else if (req.url === "/check") {
      checks.push(row);
      console.log("PASS", row.name);
    } else if (req.url === "/done") finish(row);
    res.end("ok");
  } catch (error) {
    res.writeHead(500).end(String(error));
    finish({ passed: false, error: String(error) });
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "QA Codex",
  protocol: "codex",
  command: process.execPath,
  args: [join(root, "apps/desktop/tests/fixtures/recovery-peer.mjs")],
  env: { LUMO_QA_RUN_LOG: runLog },
};
const source = `
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{SessionList}from'./components/SessionList';import{createNavigationSelector}from'./lib/navigation-sessions';
import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';
import{getCurrentWindow}from'@tauri-apps/api/window';import'./styles.less';import'./theme.less';
const endpoint=${JSON.stringify(endpoint)},state=()=>useHub.getState(),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const post=async(path,row)=>{const response=await fetch(endpoint+path,{method:'POST',body:JSON.stringify(row)});if(!response.ok)throw Error(await response.text());};
const assert=(ok,label)=>{if(!ok)throw Error(label)};
const until=async(fn,label)=>{for(let i=0;i<150;i++){if(await fn())return;await sleep(50);}throw Error('Timeout: '+label)};
const pass=(name,extra={})=>post('/check',{name,...extra});
const navigation=createNavigationSelector();let clicks=0;
function Fixture(){const s=useHub();const[count,setCount]=useState(0);return <div style={{display:'flex',height:'100vh'}}><aside className='sidebar' style={{width:330,flex:'0 0 330px',position:'relative',padding:12,overflowY:'auto'}}><h2>原生恢复验收</h2><SessionList sessions={navigation(s)} workspaces={s.workspaces} activeId={s.activeSession} onSelect={id=>s.update({activeSession:id})} onAddProject={()=>{}}/></aside><main style={{padding:40,flex:1}}><h1>重载后仍可操作</h1><button id='probe' style={{padding:20,fontSize:20}} onClick={()=>{clicks++;setCount(clicks)}}>原生点击验证 · {count}</button><p>状态：{s.sessions.find(x=>x.id==='run-a')?.status}</p><p>隔离的真实宿主任务；未连接模型服务。</p></main></div>}
const order=()=>[...document.querySelectorAll('[data-sort-scope="workspace:qa"]')].map(n=>n.dataset.sortId);
const pointer=async(label)=>{const node=document.getElementById('probe'),box=node.getBoundingClientRect();const win=getCurrentWindow(),scale=await win.scaleFactor(),origin=(await win.innerPosition()).toLogical(scale);const before=clicks;await post('/click',{x:origin.x+box.left+box.width/2,y:origin.y+box.top+box.height/2});await until(()=>clicks===before+1,label);await pass(label);};
const bounds={x:350,y:50,width:650,height:500};
const show=()=>call('browser_open',{url:endpoint+'/browser',bounds,tabId:'recovery',mirror:false,visible:true});
(async()=>{try{
const {phase}=await fetch(endpoint+'/phase').then(r=>r.json());
useHub.setState({detect:async()=>{},scan:async()=>{}});
if(phase===0){
 const make=(id,name)=>({id,name,workspaceId:'qa',created:1,mode:'single',agentId:'codex',profileId:'',roleIds:[],nativeIds:{},status:'idle',messages:[]});
 await call('save_state',{snapshot:{...initial,petEnabled:false,agents:[${JSON.stringify(agent)}],workspaces:[{id:'qa',name:'隔离验收项目',path:${JSON.stringify(project)}}],sessions:[make('history-a','历史任务一'),make('history-b','历史任务二'),make('history-c','历史任务三'),make('run-a','执行中 · 重启恢复验证'),make('history-d','历史任务四'),make('history-e','历史任务五')],activeSession:'run-a',activeWorkspace:'qa'}});
 localStorage.setItem('lumo.sidebar-order.v1',JSON.stringify({'workspace:qa':['history-a','history-b','history-c','run-a','history-d','history-e']}));
}
await state().init();
useHub.setState({detections:[{id:'codex',installed:true}]});
createRoot(document.getElementById('root')).render(<Fixture/>);
await until(()=>document.getElementById('probe'),'render');
if(phase===0){
 void state().send('HALT_NOW');
 await until(()=>state().sessions.find(s=>s.id==='run-a').messages.some(m=>m.blocks.some(b=>b.text==='RECOVERY_PENDING')),'real host task started');
 await until(()=>order()[0]==='run-a','running task promoted');await state().save();
 await pass('原生侧栏将真实执行任务前移并保存');
 await pointer('浏览器打开前的真实鼠标点击');
 await show();await call('browser_layout',{bounds,tabId:'recovery',visible:false});
 await pointer('隐藏浏览器后主界面接收真实鼠标点击');
 await show();await post('/reload',{phase:1});location.reload();return;
}
const running=state().sessions.find(s=>s.id==='run-a');
await until(()=>order()[0]==='run-a','retained sidebar order');
if(phase===1){
 assert(running.status==='thinking','navigation replay interrupted native task');
 await pointer('页面重载清理旧视图后接收真实鼠标点击');
 await pass('页面重载保留原任务与项目内顺序');
 await show();
 const instance=crypto.randomUUID();await call('plugin_surface_open',{instance,document:'<!doctype html><title>Recovery QA</title><p>旧插件实例必须在重载后关闭</p>',bounds:{x:400,y:500,width:250,height:100}});
 localStorage.setItem('qa-plugin-instance',instance);
 const process=await call('plugin_surface_diagnostic',{instance:null});localStorage.setItem('qa-main-pid',String(process.webProcessId));
 await post('/crash',process);return;
}
if(phase===2){
 const process=await call('plugin_surface_diagnostic',{instance:null});
 assert(String(process.webProcessId)!==localStorage.getItem('qa-main-pid'),'renderer PID did not change');
 assert(running.status==='thinking','renderer crash interrupted native task');
 const receipt=await call('host_command_receipt',{commandId:running.messages.find(m=>m.status==='thinking').runId});
 assert(receipt.status==='running','host receipt stopped');
 const stale=await call('plugin_surface_diagnostic',{instance:localStorage.getItem('qa-plugin-instance')}).then(()=>true,()=>false);
 assert(!stale,'stale plugin survived renderer recovery');
 await pointer('内容进程被终止并恢复后接收真实鼠标点击');
 await pass('原生宿主保持运行，旧插件关闭，执行任务与侧栏顺序恢复',process);
 await post('/capture',{name:'recovered-running'});
 await state().stop('run-a');await until(()=>state().sessions.find(s=>s.id==='run-a').status!=='thinking','task stop');await state().save();
 await post('/reload',{phase:3});location.reload();return;
}
assert(running.status!=='thinking','task remained running after stop');
await pointer('任务结束并再次重载后按钮仍然响应');
await pass('任务结束后重新加载仍保留前移顺序');
await post('/capture',{name:'completed-retained'});
await post('/done',{passed:true,order:order(),hostProcessId:(await call('plugin_surface_diagnostic',{instance:null})).hostProcessId});
}catch(error){await post('/done',{passed:false,error:String(error),stack:error.stack});}})();
`;

let result = { passed: false };
try {
  await build({
    root: join(root, "apps/desktop"),
    configFile: join(root, "apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: site, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "renderer-recovery-fixture",
        enforce: "pre",
        transform(_code, id) {
          if (id === join(root, "apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(temp, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      productName: "Lumo Renderer Recovery QA",
      build: { beforeBuildCommand: "", frontendDist: site },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo 原生恢复验收",
            width: 1100,
            height: 800,
            titleBarStyle: "Overlay",
            hiddenTitle: true,
          },
        ],
      },
    }),
  );
  await new Promise((resolveBuild, reject) => {
    const compiler = spawn(
      process.execPath,
      [
        join(root, "node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      { cwd: join(root, "apps/desktop"), stdio: "inherit" },
    );
    compiler.once("error", reject);
    compiler.once("exit", (code) =>
      code === 0 ? resolveBuild() : reject(Error("native build " + code)),
    );
  });
  const binary = join(temp, "native-lumo");
  await copyFile(join(root, "apps/desktop/src-tauri/target/debug/lumo"), binary);
  child = spawn(binary, [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
  });
  result = await Promise.race([
    done,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("native recovery timeout")), 150_000)),
    ),
  ]);
  assert(result.passed, JSON.stringify(result));
  const launches = (await readFile(runLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(launches.length, 1, "renderer recovery relaunched the native task");
  result.launches = launches.length;
  assert(result.passed, JSON.stringify(result));
  assert.equal(checks.length, 9);
} catch (error) {
  result = { ...result, passed: false, failure: String(error) };
  throw error;
} finally {
  clearTimeout(timer);
  child?.kill();
  server.close();
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        ...result,
        checks,
        engine: "actual macOS Tauri/WebKit + production store/sidebar + native mouse input",
        identifier,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  await rm(qaRoot, { recursive: true, force: true });
}
