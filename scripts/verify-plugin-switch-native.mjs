// Exercise six actual distributions in isolated native WebContent processes.
import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/plugin-switch-20261115/native");
await mkdir(output, { recursive: true });
let finish;
const done = new Promise((r) => (finish = r));
const progress = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const row = JSON.parse(raw);
  if (req.url === "/done") finish(row);
  else {
    progress.push(row);
    console.log(JSON.stringify(row));
  }
  res.end("ok");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const directories = [
  "agentplay",
  "deploy",
  "figma",
  "knowledge-studio",
  "office",
  "requirements",
].map((p) => resolve("plugins", p));
await writeFile(
  output + "/index.html",
  '<meta charset="utf-8"><link rel="stylesheet" href="test.css"><style>html,body{margin:0;height:100%}#root{height:100%;margin-left:64px}aside{position:fixed;left:0;top:0;bottom:0;width:64px;background:#eee;font:12px sans-serif}</style><aside>切换验收</aside><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React from 'react';import{createRoot}from'react-dom/client';import{PluginPages}from'./apps/desktop/src/components/PluginPages';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const invoke=window.__TAURI_INTERNALS__.invoke,endpoint=${JSON.stringify(endpoint)};
const root=createRoot(document.getElementById('root'));const sleep=ms=>new Promise(r=>setTimeout(r,ms));window.__layoutTrace=[];
const assert=(ok,message)=>{if(!ok)throw Error(message)};
const report=row=>fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify(row)});
(async()=>{try{
 await invoke('plugin:window|set_focus',{label:'main'});
 const installed=[];for(const directory of ${JSON.stringify(directories)}){const p=await invoke('install_plugin',{directory});p.enabled=true;installed.push(p);}
 window.__qaState={...initial,plugins:installed,notify:()=>{},save:()=>invoke('save_state',{snapshot:window.__qaState})};await window.__qaState.save();
 const state=await invoke('load_state');window.__qaState.plugins=state.plugins;
 const entries=new Map();let active='';
 const select=id=>root.render(<PluginPages plugins={state.plugins} activeId={id}/>);
 for(const plugin of state.plugins){
  select(plugin.id);
  for(let i=0;i<300;i++){
   await sleep(50);const page=document.querySelector('[data-plugin-page="'+plugin.id+'"]');
   if(page?.querySelector('[role=alert]'))throw Error(plugin.id+': '+page.innerText);
   const node=page?.querySelector('[data-plugin-instance]');
   if(node&&!page.querySelector('.plugin-runtime-loading')){
    const instance=node.dataset.pluginInstance;const diagnostic=await invoke('plugin_surface_diagnostic',{instance});
    entries.set(plugin.id,{instance,pid:diagnostic.webProcessId});active=plugin.id;break;
   }
   if(i===299)throw Error('Initial load timeout '+plugin.id);
  }
 }
 assert(document.querySelectorAll('[data-plugin-page]').length===6,'Visited pages were evicted before cache capacity');
 await report({check:'six-real-plugins-ready',instances:[...entries.keys()]});
 for(let round=0;round<3;round++)for(const plugin of state.plugins){
  if(plugin.id===active)continue;
  const outgoing=entries.get(active),incoming=entries.get(plugin.id);window.__layoutTrace=[];const start=performance.now();select(plugin.id);
  const deadline=Date.now()+5000;
  for(let i=0;;i++){
   await sleep(5);
   if(window.__layoutTrace.some(e=>e.phase==='done'&&e.args.instance===incoming.instance&&e.args.visible))break;
   if(Date.now()>deadline)throw Error('Warm presentation timeout '+plugin.id);
  }
  const presented=performance.now()-start;
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await sleep(20);
  const page=document.querySelector('[data-plugin-page="'+plugin.id+'"]');
  assert(!page.querySelector('.plugin-runtime-loading'),'Warm page showed the loading screen');
  assert(page.querySelector('[data-plugin-instance]').dataset.pluginInstance===incoming.instance,'Warm instance recreated');
  const diagnostic=await invoke('plugin_surface_diagnostic',{instance:incoming.instance});
  assert(diagnostic.webProcessId===incoming.pid,'Warm WebContent process recreated');
  const calls=window.__layoutTrace.filter(e=>e.phase==='start');
  const showing=calls.findIndex(e=>e.args.instance===incoming.instance&&e.args.visible);
  const hiding=calls.findIndex(e=>e.args.instance===outgoing.instance&&!e.args.visible);
  assert(showing>=0&&hiding>showing,'Outgoing surface hidden before incoming presentation');
  const extraHide=calls.some(e=>e.args.instance===incoming.instance&&!e.args.visible);
  assert(!extraHide,'Incoming surface was hidden again during handoff');
  await report({check:'warm-handoff',round,id:plugin.id,presentationMs:Math.round(presented),instance:incoming.instance,pid:incoming.pid,showBeforeHide:true});
  active=plugin.id;
 }
 select('');await sleep(50);assert([...document.querySelectorAll('[data-plugin-page]')].every(p=>getComputedStyle(p).display==='none'),'Leaving plugins did not hide all pages');
 root.unmount();await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true})});
}catch(error){await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:false,error:String(error.message||error),stack:error.stack,trace:window.__layoutTrace})});}})();
`,
  },
  bundle: true,
  format: "iife",
  outfile: output + "/test.js",
  plugins: [
    {
      name: "qa-store-and-native-trace",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: "store", namespace: "qa" }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=s=>s(window.__qaState);useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};",
          loader: "js",
        }));
        b.onLoad({ filter: /\/lib\/bridge\.ts$/ }, async (args) => ({
          loader: "ts",
          contents: (await readFile(args.path, "utf8"))
            .replace(
              "if (desktop) {",
              'if (desktop) { if(command==="plugin_surface_layout")window.__layoutTrace.push({phase:"start",args,time:performance.now()});',
            )
            .replace(
              "      if (\n        !quietCommands.has(command)",
              '      if(command==="plugin_surface_layout")window.__layoutTrace.push({phase:"done",args,time:performance.now()});\n      if (\n        !quietCommands.has(command)',
            ),
        }));
      },
    },
  ],
});
const identifier = "studio.lumo.qa.switch-" + Date.now();
const config = output + "/tauri.qa.json";
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [{ label: "main", title: "Lumo Plugin Switching QA", width: 1200, height: 800 }],
    },
  }),
);
let child, timer;
try {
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
    p.on("exit", (c) => (c === 0 ? done() : reject(Error("Native build failed " + c))));
  });
  child = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1" },
  });
  const result = await Promise.race([
    done,
    new Promise(
      (r) =>
        (timer = setTimeout(() => r({ passed: false, error: "native switch timeout" }), 120000)),
    ),
  ]);
  await writeFile(
    output + "/result.json",
    JSON.stringify({ ...result, identifier, progress }, null, 2),
  );
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(progress.filter((r) => r.check === "warm-handoff").length, 18);
  console.log(
    "PASS six real plugins retain processes and present before hiding the outgoing surface",
  );
} finally {
  clearTimeout(timer);
  if (child && child.exitCode === null) {
    const ended = new Promise((r) => child.once("exit", r));
    child.kill();
    await ended;
  }
  server.close();
}
