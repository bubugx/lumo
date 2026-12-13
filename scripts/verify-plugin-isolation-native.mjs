// Real macOS Tauri/WebKit process fault injection, with isolated synthetic data.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "./lib/build-frontend.mjs";
import assert from "node:assert/strict";
const output = resolve("work/plugin-isolation-native");
await mkdir(output, { recursive: true });
const events = [];
let finish;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const data = JSON.parse(raw || "{}");
  if (req.url === "/kill") {
    assert.ok(data.pid > 1);
    process.kill(data.pid, "SIGKILL");
  } else if (req.url === "/done") finish(data);
  else {
    events.push(data);
    console.log("PROGRESS", JSON.stringify(data));
  }
  res.end("ok");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const fixtures = [];
for (const name of ["one", "two"]) {
  const dir = resolve(output, name);
  await mkdir(dir, { recursive: true });
  const manifest = {
    apiVersion: 1,
    id: "qa.isolation-" + name,
    name: "进程隔离 " + name,
    version: "1.0.0",
    permissions: ["session.read", "storage"],
    panel: "panel.html",
    entry: "index.js",
  };
  await writeFile(dir + "/lumo.plugin.json", JSON.stringify(manifest));
  await writeFile(dir + "/panel.html", "<h1>隔离实例 " + name + '</h1><p id="status">等待连接</p>');
  await writeFile(
    dir + "/index.js",
    `if(window.__TAURI_INTERNALS__||window.ipc||window.isTauri)throw Error('Native IPC leaked into sandbox');const qaWorker=new Worker(URL.createObjectURL(new Blob(["postMessage('worker-ready')"],{type:'text/javascript'})));qaWorker.onmessage=e=>{qaWorker.terminate();void lumo.invoke('storage.set',{key:'qa-worker',value:e.data})};lumo.on('qa.block',()=>{while(true){}});lumo.on('qa.flood',()=>{for(let i=0;i<200;i++)port.postMessage({id:100000+i,method:'context.read',args:{}})});lumo.on('qa.throw',()=>{setTimeout(()=>{throw Error('QA 插件运行异常')},0)});setInterval(()=>lumo.invoke('context.read').then(x=>{document.getElementById('status').textContent=x.sessionId}),500);`,
  );
  fixtures.push(dir);
}
await writeFile(
  output + "/index.html",
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="__TAURI_SCRIPT_NONCE__"><meta name="lumo-plugin-style-nonce" content="__TAURI_STYLE_NONCE__"><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from'react';import{createRoot}from'react-dom/client';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const endpoint=${JSON.stringify(endpoint)};const invoke=window.__TAURI_INTERNALS__.invoke;const sleep=ms=>new Promise(r=>setTimeout(r,ms));const report=data=>fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify(data)});const wait=async(fn,label)=>{for(let i=0;i<180;i++){if(await fn())return;await sleep(100)}throw Error('Timeout '+label)};
(async()=>{try{const plugins=[];for(const directory of ${JSON.stringify(fixtures)}){const p=await invoke('install_plugin',{directory});p.enabled=true;plugins.push(p)}window.__qaState={...initial,plugins,activeSession:'qa-main',notify:()=>{},save:async()=>invoke('save_state',{snapshot:window.__qaState})};await window.__qaState.save();const restored=await invoke('load_state');for(let i=0;i<plugins.length;i++){if(!restored.plugins[i].assetsDeferred||restored.plugins[i].script)throw Error('Managed code was not deferred');plugins[i]=restored.plugins[i]}window.__qaState.plugins=plugins;let ticks=0;const times=[];let last=performance.now();setInterval(()=>{ticks++;times.push(performance.now()-last);last=performance.now()},50);const root=createRoot(document.getElementById('root'));let generation=0;const render=()=>root.render(<main style={{height:'100%',display:'grid',gridTemplateColumns:'1fr 1fr'}}><section data-qa="one"><PluginHost key={generation} plugin={plugins[0]}/></section><section data-qa="two"><PluginHost plugin={plugins[1]}/></section></main>);render();await wait(()=>document.querySelectorAll('[data-plugin-instance]').length===2,'mount');await wait(()=>document.querySelectorAll('.plugin-runtime-loading').length===0,'ready');const ids=()=>[...document.querySelectorAll('[data-plugin-instance]')].map(n=>n.dataset.pluginInstance);const main=await invoke('plugin_surface_diagnostic',{instance:null});const pid=async instance=>(await invoke('plugin_surface_diagnostic',{instance})).webProcessId;const first=await pid(ids()[0]),second=await pid(ids()[1]);if(!first||!second||first===second||first===main.webProcessId||second===main.webProcessId)throw Error('WebContent processes are shared '+JSON.stringify({main,first,second}));await report({check:'distinct-native-processes',main,first,second});await wait(async()=>await invoke('plugin_storage',{pluginId:plugins[1].id,key:'qa-worker',value:null,write:false})==='worker-ready','worker compatibility');await report({check:'lazy-assets-and-blob-worker'});const before=ticks;await invoke('plugin_surface_send',{instance:ids()[0],message:{event:'qa.block'}});await wait(()=>document.querySelector('[data-qa=one] [role=alert]'),'blocked fault');if(ticks-before<100)throw Error('Host event loop blocked');if(await pid(ids()[1])!==second)throw Error('Healthy sibling process replaced');await report({check:'infinite-loop-contained',mainTicks:ticks-before,maxTickMs:Math.max(...times)});generation++;render();await wait(()=>!document.querySelector('[data-qa=one] .plugin-runtime-loading'),'restart');const restarted=await pid(ids()[0]);if(restarted===first)throw Error('Restart reused hung process');await fetch(endpoint+'/kill',{method:'POST',body:JSON.stringify({pid:restarted})});await wait(()=>document.querySelector('[data-qa=one] [role=alert]'),'crash fault');if(await pid(ids()[1])!==second)throw Error('Crash affected sibling');await report({check:'renderer-crash-contained',killed:restarted});generation++;render();await wait(()=>!document.querySelector('[data-qa=one] .plugin-runtime-loading'),'second restart');await invoke('plugin_surface_send',{instance:ids()[0],message:{event:'qa.throw'}});await wait(()=>document.querySelector('[data-qa=one] [role=alert]'),'runtime error');await report({check:'runtime-error-contained'});generation++;render();await wait(()=>!document.querySelector('[data-qa=one] .plugin-runtime-loading'),'flood restart');await invoke('plugin_surface_send',{instance:ids()[0],message:{event:'qa.flood'}});await wait(()=>document.querySelector('[data-qa=one] [role=alert]'),'flood containment');if(await pid(ids()[1])!==second)throw Error('Flood affected sibling');await report({check:'message-flood-contained'});root.unmount();await sleep(300);await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,main,first,second,maxTickMs:Math.max(...times),events:times.length})});}catch(error){await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:false,error:String(error),body:document.body.innerText})})}})();`,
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
const config = output + "/tauri.qa.json";
await writeFile(
  config,
  JSON.stringify({
    identifier: "studio.lumo.qa.plugin-isolation-" + Date.now(),
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [
        { label: "main", title: "Lumo Plugin Process Isolation QA", width: 1200, height: 800 },
      ],
    },
  }),
);
let child;
try {
  if (process.env.LUMO_QA_SKIP_BUILD !== "1")
    await new Promise((done, reject) => {
      const p = spawn(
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
      p.on("error", reject);
      p.on("exit", (code) =>
        code === 0 ? done() : reject(Error("Native QA build failed " + code)),
      );
    });
  child = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  const timeout = setTimeout(
    () => finish({ passed: false, error: "Native process QA timed out", events }),
    90000,
  );
  const result = await done;
  clearTimeout(timeout);
  await writeFile(output + "/report.json", JSON.stringify({ ...result, checks: events }, null, 2));
  assert.equal(result.passed, true, JSON.stringify(result));
  console.log(
    "PASS real native plugin process isolation and fault recovery",
    JSON.stringify(result),
  );
} finally {
  child?.kill();
  server.close();
}
