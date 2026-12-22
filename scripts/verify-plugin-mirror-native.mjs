// Real WebKit plugin mirror with isolated synthetic data; no user documents are touched.
import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
const exec = promisify(execFile),
  output = resolve(process.env.LUMO_QA_OUTPUT || "work/search-mirror-followup-20261115/native");
await mkdir(output, { recursive: true });
const identifier = "studio.lumo.qa.mirror-" + Date.now();
const qaRoot = resolve(homedir(), ".lumo/instances", identifier);
let finish, child, timeout;
const done = new Promise((r) => (finish = r)),
  progress = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const row = JSON.parse(raw);
    if (req.url === "/done") finish(row);
    else {
      progress.push(row);
      console.log(JSON.stringify(row));
      if (row.capture) {
        const { stdout } = await exec("swift", [output + "/window-id.swift", String(child.pid)]);
        await exec("screencapture", [
          "-x",
          "-l" + stdout.trim(),
          output + "/" + row.capture + ".png",
        ]);
      }
    }
    res.end("ok");
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
    finish({ passed: false, error: String(error) });
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
await writeFile(
  output + "/window-id.swift",
  `import CoreGraphics
import Foundation
let pid=Int(CommandLine.arguments[1])!
let rows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]
if let row=rows.first(where:{($0[kCGWindowOwnerPID as String] as? Int)==pid && ($0[kCGWindowLayer as String] as? Int)==0}) {print(row[kCGWindowNumber as String]!)}
`,
);
const fixture = output + "/plugin";
await mkdir(fixture, { recursive: true });
await writeFile(
  fixture + "/lumo.plugin.json",
  JSON.stringify({
    apiVersion: 1,
    id: "qa.mirror",
    name: "原生镜像验收",
    version: "1.0.0",
    entry: "index.js",
    panel: "panel.html",
    permissions: [],
  }),
);
await writeFile(
  fixture + "/panel.html",
  '<style>body{margin:0!important;background:#d5eee4!important}.content{padding:28px}h1{color:#126044}.block{height:120px;padding:20px;background:#afd6c8;border-radius:12px}textarea{width:90%;height:100px;background:white!important;color:#12452e!important}@media(max-width:500px){body{background:red!important}}</style><div class="content"><h1>设计稿 · 正常宽度镜像</h1><textarea id="draft">未提交的设计草稿</textarea><div class="block">原始工具布局应完整保留，窄屏重排会显示红色。</div><p id="tick"></p></div>',
);
await writeFile(
  fixture + "/index.js",
  `document.querySelector('#draft').value='未提交的设计草稿 · 编辑已保留';setInterval(()=>document.querySelector('#tick').textContent='实时画面 '+Date.now(),300);`,
);
await writeFile(
  output + "/index.html",
  '<meta charset="utf-8"><link rel="stylesheet" href="test.css"><style>html,body,#root{height:100%;margin:0}nav{height:48px;background:#f7f7f7;display:flex;align-items:center;justify-content:space-between;padding:0 24px}main{height:calc(100% - 48px)}nav button{padding:8px 14px;background:white;border:1px solid #ddd;border-radius:8px}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  jsx: "automatic",
  alias: { react: resolve("node_modules/react"), "react-dom": resolve("node_modules/react-dom") },
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import{GlobalSearch}from'./apps/desktop/src/components/GlobalSearch';import{ToolSurface}from'./apps/desktop/src/components/ToolSurface';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const invoke=window.__TAURI_INTERNALS__.invoke,endpoint=${JSON.stringify(endpoint)};
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),assert=(ok,message)=>{if(!ok)throw Error(message)};
const report=row=>fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify(row)});
window.addEventListener('error',e=>report({check:'error',error:e.message}));window.addEventListener('unhandledrejection',e=>report({check:'rejection',error:String(e.reason)}));
const wait=async(fn,label)=>{for(let i=0;i<200;i++){if(fn())return;await sleep(40);}throw Error('Timeout '+label)};
(async()=>{try{
await invoke('plugin:window|set_focus',{label:'main'});let plugin=await invoke('install_plugin',{directory:${JSON.stringify(fixture)}});plugin.enabled=true;window.__qaState={...initial,plugins:[plugin],sessions:[],workspaces:[],notify:()=>{},save:async()=>{},update:()=>{}};
let mirror,summary,cold,resize,search;function App(){const[m,setM]=useState(false),[height,setH]=useState(170),[size,setSize]=useState({width:960,height:480}),[key,setKey]=useState(0),[searchRequest,setSearch]=useState(0);search=()=>setSearch(value=>value+1);mirror=setM;summary=setH;resize=setSize;cold=()=>{setM(true);setKey(k=>k+1)};return <><nav><strong>原生工具镜像验收</strong></nav><aside id="execution" style={{position:'absolute',right:24,top:68,width:292,height,background:'#e6e9ed',borderRadius:16,padding:20}}>执行概览 · 应始终无遮挡</aside><div className="tool-mirror-card" style={m?{position:'absolute',right:24,top:height+84,width:292,height:200}:{position:'absolute',left:40,top:100,width:size.width,height:size.height+30}}><header className="tool-mirror-heading">设计稿</header><ToolSurface mirrored={m} surfaceSize={size}><PluginHost key={key} plugin={plugin} mirrored={m}/></ToolSurface></div>{!!searchRequest&&<GlobalSearch sessions={[]} request={searchRequest} onClose={()=>setSearch(0)} onSelect={()=>setSearch(0)}/>}</>};createRoot(document.getElementById('root')).render(<App/>);
await wait(()=>document.querySelector('[data-plugin-instance]')&&!document.querySelector('.plugin-runtime-loading'),'plugin ready');await sleep(200);
const instance=document.querySelector('[data-plugin-instance]').dataset.pluginInstance;
const before=await invoke('plugin_surface_diagnostic',{instance});await report({check:'expanded',capture:'expanded',pid:before.webProcessId});
for(let round=0;round<3;round++){
resize([{width:360,height:640},{width:1040,height:380},{width:960,height:480}][round]);await sleep(180);mirror(true);await wait(()=>document.querySelector('.plugin-native-backdrop img')?.naturalWidth>500,'native mirror pixels');
let image=document.querySelector('.plugin-native-backdrop img'),first=image.src;
assert(image.naturalWidth>=640&&image.naturalHeight>=200,'snapshot resized to card');
await wait(()=>document.querySelector('.plugin-native-backdrop img')?.src!==first,'live mirror update');
const current=await invoke('plugin_surface_diagnostic',{instance});assert(current.webProcessId===before.webProcessId,'plugin process replaced');
assert(document.querySelector('[data-plugin-instance]').dataset.pluginInstance===instance,'plugin instance replaced');
const bounds=()=>{
  const card=document.querySelector('.tool-mirror-card').getBoundingClientRect();
  const execution=document.querySelector('#execution').getBoundingClientRect();
  const viewport=document.querySelector('.tool-surface-viewport').getBoundingClientRect();
  const surface=document.querySelector('.tool-scaled-mirror');
  const image=document.querySelector('.plugin-native-backdrop img'),rect=image.getBoundingClientRect();
  const scale=Math.min(viewport.width/surface.offsetWidth,viewport.height/surface.offsetHeight);
  assert(Math.abs(rect.width-surface.offsetWidth*scale)<1&&Math.abs(rect.height-surface.offsetHeight*scale)<1,'plugin mirror scales the axes differently');
  assert(Math.abs(rect.left+rect.right-viewport.left-viewport.right)<2&&Math.abs(rect.top+rect.bottom-viewport.top-viewport.bottom)<2,'plugin mirror is not centered');
  assert(getComputedStyle(image).objectFit==='contain','plugin source pixels are stretched');
  assert(card.top>=execution.bottom,'mirror overlaps execution summary');
  assert(rect.left>=card.left-1&&rect.right<=card.right+1&&rect.top>=card.top-1&&rect.bottom<=card.bottom+1,'mirror image escapes card');
  return {card:{top:card.top,width:card.width,height:card.height},image:{width:rect.width,height:rect.height}};
};
await report({check:'mirror',round,...bounds(),capture:round===0?'mirror':undefined,naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,pid:current.webProcessId});
summary(250);await sleep(100);bounds();if(round===0)await report({check:'summary-resize',capture:'summary-resize'});
mirror(false);await wait(()=>!document.querySelector('.plugin-native-backdrop img'),'expanded restores real view');await sleep(120);assert(document.querySelector('[data-plugin-instance]').dataset.pluginInstance===instance,'restore recreated plugin');assert(!document.querySelector('.plugin-runtime-loading'),'restore reloads plugin');summary(170);
}
await report({check:'restored',capture:'restored',instance,pid:before.webProcessId});

for(let round=0;round<3;round++){
  search();await wait(()=>document.querySelector('.global-search-modal[data-state="open"]:not([data-preparing])'),'native search prepared');
  assert(document.activeElement?.getAttribute('aria-label')==='搜索客户端','search input did not focus');
  assert(document.querySelector('.plugin-native-backdrop img')?.naturalWidth>500,'search has no painted plugin backdrop');
  assert(getComputedStyle(document.querySelector('.global-search-modal')).animationName==='search-enter','search entry animation missing');
  if(round===0)await report({check:'search-overlay',capture:'search-overlay'});
  const close=()=>document.querySelector('.global-search-modal .modal-header button').click();
  close();assert(document.querySelector('.global-search-modal')?.dataset.state==='open'||document.querySelector('.global-search-modal')?.dataset.state==='closed','search vanished without exit');
  if(round===1){search();await wait(()=>document.querySelector('.global-search-modal[data-state="open"]'),'reopen while exiting');close();}
  await wait(()=>!document.querySelector('.global-search-modal'),'search exit complete');
  await wait(()=>!document.querySelector('.plugin-native-backdrop img'),'native plugin restored after search');
  const current=await invoke('plugin_surface_diagnostic',{instance});assert(current.webProcessId===before.webProcessId,'search replaced the native plugin process');
  await report({check:'search-restored',round,capture:round===2?'search-restored':undefined,pid:current.webProcessId});
}

cold();await wait(()=>document.querySelector('.plugin-native-backdrop img')?.naturalWidth>=640,'cold mirror normal viewport');await report({check:'cold-mirror',capture:'cold-mirror',naturalWidth:document.querySelector('.plugin-native-backdrop img').naturalWidth});
await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,rounds:3,instance,pid:before.webProcessId,coldMirror:true})});
}catch(error){await report({check:'failed',capture:'failed',body:document.body.innerText.slice(0,500)});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:false,error:String(error.message||error),stack:error.stack})});}})();
`,
  },
  bundle: true,
  format: "iife",
  outfile: output + "/test.js",
  plugins: [
    {
      name: "qa-store",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: "store", namespace: "qa" }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=s=>s(window.__qaState);useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};",
          loader: "js",
        }));
      },
    },
  ],
});
await mkdir(qaRoot, { recursive: true });
await writeFile(
  qaRoot + "/workspace.json",
  JSON.stringify({
    version: 1,
    agents: [],
    profiles: [],
    roles: [],
    resources: [],
    plugins: [],
    sessions: [],
    workspaces: [],
  }),
);
const config = output + "/tauri.qa.json";
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [
        {
          label: "main",
          title: "Lumo Native Mirror QA",
          width: 1200,
          height: 850,
          titleBarStyle: "Overlay",
          hiddenTitle: true,
          trafficLightPosition: { x: 12, y: 26 },
        },
      ],
    },
  }),
);
try {
  await new Promise((done, reject) => {
    const build = spawn(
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
        env: { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" },
      },
    );
    build.on("error", reject);
    build.on("exit", (code) =>
      code === 0 ? done() : reject(Error("Native build failed " + code)),
    );
  });
  child = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
  });
  const result = await Promise.race([
    done,
    new Promise(
      (r) =>
        (timeout = setTimeout(() => r({ passed: false, error: "native mirror timeout" }), 60000)),
    ),
  ]);
  await writeFile(output + "/result.json", JSON.stringify({ ...result, progress }, null, 2));
  assert.equal(result.passed, true, JSON.stringify(result));
  console.log(
    "PASS live native mirror preserves viewport, instance and process, stays below execution, restores, and cold-opens",
  );
} finally {
  clearTimeout(timeout);
  if (child && child.exitCode === null) {
    const ended = new Promise((r) => child.once("exit", r));
    child.kill();
    await ended;
  }
  await rm(qaRoot, { recursive: true, force: true });
  server.close();
}
