// Real installed plugin distributions in separate native WebContent processes.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "./lib/build-frontend.mjs";
import assert from "node:assert/strict";
const output = resolve("work/plugin-panels-native");
await mkdir(output, { recursive: true });
let finish;
const done = new Promise((r) => (finish = r));
const checks = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const c of req) raw += c;
  const row = JSON.parse(raw || "{}");
  if (req.url === "/done") finish(row);
  else {
    checks.push(row);
    console.log("PLUGIN", JSON.stringify(row));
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
  '<meta charset="utf-8"><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from'react';import{createRoot}from'react-dom/client';import{PluginPages}from'./apps/desktop/src/components/PluginPages';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';const endpoint=${JSON.stringify(endpoint)};const invoke=window.__TAURI_INTERNALS__.invoke;const sleep=ms=>new Promise(r=>setTimeout(r,ms));const root=createRoot(document.getElementById('root'));(async()=>{try{const installed=[];for(const directory of ${JSON.stringify(directories)}){const p=await invoke('install_plugin',{directory});p.enabled=true;installed.push(p)}window.__qaState={...initial,plugins:installed,notify:()=>{},save:()=>invoke('save_state',{snapshot:window.__qaState})};await window.__qaState.save();const loaded=await invoke('load_state');window.__qaState.plugins=loaded.plugins;const main=await invoke('plugin_surface_diagnostic',{instance:null});const retained=new Map();for(const plugin of loaded.plugins){const start=performance.now();root.render(<PluginPages plugins={loaded.plugins} activeId={plugin.id}/>);for(let i=0;i<300;i++){await sleep(100);const page=document.querySelector('[data-plugin-page="'+plugin.id+'"]');if(page?.querySelector('[role=alert]'))throw Error(plugin.id+': '+page.innerText);const node=page?.querySelector('[data-plugin-instance]');if(node&&!page.querySelector('.plugin-runtime-loading')){const proc=await invoke('plugin_surface_diagnostic',{instance:node.dataset.pluginInstance});if(proc.webProcessId===main.webProcessId)throw Error('Shared process');retained.set(plugin.id,{instance:node.dataset.pluginInstance,pid:proc.webProcessId});await fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify({id:plugin.id,openMs:Math.round(performance.now()-start),process:proc.webProcessId})});break;}if(i===299)throw Error('Panel timeout '+plugin.id)}}const warm=loaded.plugins.at(-2);const previous=retained.get(warm.id);const start=performance.now();root.render(<PluginPages plugins={loaded.plugins} activeId={warm.id}/>);await sleep(100);const node=document.querySelector('[data-plugin-page="'+warm.id+'"] [data-plugin-instance]');if(node?.dataset.pluginInstance!==previous.instance)throw Error('Warm page process was recreated');const proc=await invoke('plugin_surface_diagnostic',{instance:node.dataset.pluginInstance});if(proc.webProcessId!==previous.pid)throw Error('Warm page PID changed');await fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify({check:'warm-page-reused',id:warm.id,switchMs:Math.round(performance.now()-start),process:proc.webProcessId})});root.unmount();await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true})})}catch(error){await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:false,error:String(error)})})}})();`,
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
    identifier: "studio.lumo.qa.panels-" + Date.now(),
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [{ label: "main", title: "Lumo Native Plugin Panels QA", width: 1200, height: 800 }],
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
    p.on("exit", (c) => (c === 0 ? done() : reject(Error("build failed " + c))));
  });
  child = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1" },
  });
  const result = await Promise.race([
    done,
    new Promise(
      (r) =>
        (timer = setTimeout(() => r({ passed: false, error: "native panel QA timeout" }), 90000)),
    ),
  ]);
  await writeFile(output + "/report.json", JSON.stringify({ ...result, checks }, null, 2));
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(checks.length, 7);
  console.log("PASS all six real native plugin panels");
} finally {
  clearTimeout(timer);
  child?.kill();
  server.close();
}
