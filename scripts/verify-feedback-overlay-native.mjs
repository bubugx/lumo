// Real WebKit plugin + production feedback dialog, with isolated synthetic data.
import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
const exec = promisify(execFile),
  output = resolve("work/feedback-overlay-20261115/native");
await mkdir(output, { recursive: true });
const identifier = "studio.lumo.qa.feedback-" + Date.now();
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
    id: "qa.feedback",
    name: "反馈覆盖验收",
    version: "1.0.0",
    entry: "index.js",
    panel: "panel.html",
    permissions: [],
  }),
);
await writeFile(
  fixture + "/panel.html",
  '<style>body{margin:0!important;background:#d5eee4!important}.content{padding:28px;height:100%;overflow:auto}h1{color:#126044}.block{height:140px;margin:12px 0;padding:20px;background:#afd6c8;border-radius:12px}textarea{width:100%;height:100px;background:white!important;color:#12452e!important}</style><div class="content"><h1>知识空间 · 保留当前页面</h1><textarea id="draft">未提交的研究笔记草稿</textarea><div class="block">打开反馈时，当前页面继续留在弹窗下面。</div><div class="block">关闭后，保留输入、滚动位置和插件实例。</div><div class="block">合成测试内容</div><div class="block">合成测试内容</div></div>',
);
await writeFile(
  fixture + "/index.js",
  `document.querySelector('#draft').value='未提交的研究笔记草稿 · 编辑已保留';window.__qaBoot=crypto.randomUUID();`,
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
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{PluginPages}from'./apps/desktop/src/components/PluginPages';import{Feedback}from'./apps/desktop/src/components/Feedback';import{preparePluginOverlay}from'./apps/desktop/src/lib/plugins/overlay';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const invoke=window.__TAURI_INTERNALS__.invoke,endpoint=${JSON.stringify(endpoint)};
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),assert=(ok,message)=>{if(!ok)throw Error(message)};
const report=row=>fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify(row)});
window.addEventListener('error',e=>report({check:'error',error:e.message}));window.addEventListener('unhandledrejection',e=>report({check:'rejection',error:String(e.reason)}));
const wait=async(fn,label)=>{for(let i=0;i<150;i++){if(fn())return;await sleep(40);}throw Error('Timeout '+label)};
(async()=>{try{
await invoke('plugin:window|set_focus',{label:'main'});let plugin=await invoke('install_plugin',{directory:${JSON.stringify(fixture)}});plugin.enabled=true;window.__qaState={...initial,plugins:[plugin],sessions:[],workspaces:[],notify:()=>{},save:async()=>{},update:()=>{}};
function App(){const[open,setOpen]=useState(false);return <><nav><strong>当前知识空间</strong><button onClick={async()=>{void report({check:'clicked'});await preparePluginOverlay();void report({check:'prepared',images:document.querySelectorAll('.plugin-native-backdrop img').length});setOpen(true)}}>问题反馈</button></nav><main className="main-shell"><PluginPages plugins={[plugin]} activeId={plugin.id}/></main>{open&&<Feedback onClose={()=>setOpen(false)}/>}</>};createRoot(document.getElementById('root')).render(<App/>);
await wait(()=>document.querySelector('[data-plugin-instance]')&&!document.querySelector('.plugin-runtime-loading'),'plugin ready');
const instance=document.querySelector('[data-plugin-instance]').dataset.pluginInstance;
const before=await invoke('plugin_surface_diagnostic',{instance});
await report({check:'before',capture:'before'});
for(let round=0;round<3;round++){
const at=performance.now();document.querySelector('nav button').click();await wait(()=>document.querySelector('[role=dialog]'),'feedback dialog');await wait(()=>document.querySelector('.plugin-native-backdrop img')?.complete,'backdrop pixels');await sleep(120);
const image=document.querySelector('.plugin-native-backdrop img');assert(image.naturalWidth>500&&image.naturalHeight>400,'missing real native pixels');assert(document.querySelector('main [data-plugin-instance]').dataset.pluginInstance===instance,'plugin recreated');
const current=await invoke('plugin_surface_diagnostic',{instance});assert(current.webProcessId===before.webProcessId,'plugin process replaced');
await report({check:'feedback-overlay',round,openMs:Math.round(performance.now()-at),backdropWidth:image.naturalWidth,backdropHeight:image.naturalHeight,pid:current.webProcessId,capture:round===0?'feedback-overlay':undefined});
const buttons=[...document.querySelectorAll('[role=dialog] button')];buttons.find(b=>b.textContent==='取消').click();await wait(()=>!document.querySelector('[role=dialog]'),'feedback close');await wait(()=>!document.querySelector('.plugin-native-backdrop img'),'snapshot released');await sleep(100);
assert(document.querySelector('[data-plugin-instance]').dataset.pluginInstance===instance,'plugin lost after close');assert(!document.querySelector('.plugin-runtime-loading'),'plugin reloaded');
}
// Removing an overlay while a snapshot is pending must not hide the restored page.
const shade=document.createElement('div');shade.setAttribute('role','dialog');shade.style.cssText='position:fixed;inset:0';document.body.append(shade);await sleep(20);shade.remove();await sleep(250);assert(!document.querySelector('.plugin-native-backdrop img'),'stale snapshot retained');
await report({check:'after',capture:'after',instance,pid:before.webProcessId});
await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,rounds:3,instance,pid:before.webProcessId})});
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
          title: "Lumo Feedback Overlay QA",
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
        (timeout = setTimeout(() => r({ passed: false, error: "native feedback timeout" }), 60000)),
    ),
  ]);
  await writeFile(output + "/result.json", JSON.stringify({ ...result, progress }, null, 2));
  assert.equal(result.passed, true, JSON.stringify(result));
  console.log("PASS feedback overlays the retained native plugin");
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
