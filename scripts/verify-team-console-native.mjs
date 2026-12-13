import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { build } from "./lib/build-frontend.mjs";
import assert from "node:assert/strict";
const output = resolve("work/team-console-native");
await mkdir(output, { recursive: true });
let finish;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const chunk of req) data += chunk;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(data));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const fixture = JSON.parse(await readFile("work/team-console-qa/fixture.json"));
const qa = String.raw`; (async()=>{const checks=[];try{const until=async test=>{for(let i=0;i<150;i++){if(test())return;await new Promise(r=>setTimeout(r,100))}throw Error('Native UI timeout')};await until(()=>document.querySelector('[data-role-node]'));const snapshot=await lumo.invoke('collaboration.snapshot');if(snapshot.roles.length!==4||JSON.stringify(snapshot).includes('PRIVATE'))throw Error('projection scope failed');checks.push('Native production snapshot: actual participants and no secrets');if(document.querySelectorAll('[data-role-node]').length!==4||document.querySelectorAll('.network-edge').length!==5)throw Error('dependency network missing');if(![...document.querySelectorAll('.network-edge')].every(p=>p.getAttribute('d').includes(' C ')))throw Error('non-curved network');checks.push('Four role cards with directional relations in WebKit');const root=document.documentElement;if(root.scrollHeight>root.clientHeight+1||root.scrollWidth>root.clientWidth+1)throw Error('page overflow');if(document.querySelector('[aria-label="执行阻塞与故障"]'))throw Error('header should be collapsed');const attention=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('需要关注'));attention.click();await until(()=>document.querySelector('[aria-label="执行阻塞与故障"]'));if(!document.querySelector('[aria-label="执行阻塞与故障"]').textContent.includes('HTTP 502'))throw Error('upstream failure hidden');document.querySelector('[aria-label="收起顶部信息"]').click();checks.push('Fixed native viewport and collapsed expandable fault');document.querySelector('[data-role-node="dev"]').click();await until(()=>document.querySelector('dialog[open]'));const drawer=document.querySelector('dialog');if(!drawer.textContent.includes('objective、brief')||!drawer.textContent.includes('configured-model'))throw Error('task detail/model missing');document.querySelector('[aria-label="关闭详情"]').click();checks.push('Native modal task detail: context, times and effective model');for(const button of document.querySelectorAll('.icon-control')){const b=button.getBoundingClientRect(),svg=button.querySelector('svg'),r=svg?.getBoundingClientRect();if(b.width&&r&&(Math.abs(r.left+r.width/2-b.left-b.width/2)>.6||Math.abs(r.top+r.height/2-b.top-b.height/2)>.6))throw Error('Native control not centered: '+button.getAttribute('aria-label'))}checks.push('Native icon controls centered horizontally and vertically');await lumo.invoke('qa.report',{report:{passed:true,checks}})}catch(error){await lumo.invoke('qa.report',{report:{passed:false,checks,error:String(error.message)+' '+String(error.stack),body:document.body.innerText.slice(0,5000)}})}})();`;
await writeFile(
  resolve(output, "index.html"),
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="__TAURI_SCRIPT_NONCE__"><meta name="lumo-plugin-style-nonce" content="__TAURI_STYLE_NONCE__"><style>html,body,#root,.plugin-runtime-container,iframe{width:100%;height:100%;margin:0;border:0}.plugin-runtime-loading{display:none}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from'react';import{createRoot}from'react-dom/client';import{create}from'zustand';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import{initial}from'./apps/desktop/src/lib/hub-defaults';(async()=>{const invoke=window.__TAURI_INTERNALS__.invoke;try{const p=await invoke('install_plugin',{directory:${JSON.stringify(resolve("plugins/team-console"))}});p.enabled=true;const fixture=${JSON.stringify(fixture)};window.__store=create(()=>({...initial,roles:fixture.roles,sessions:[fixture.session],activeSession:fixture.session.id,plugins:[p],save:async()=>{},notify:()=>{}}));await invoke('save_state',{snapshot:window.__store.getState()});const assets=await invoke('plugin_surface_assets',{pluginId:p.id});createRoot(document.getElementById('root')).render(<PluginHost plugin={{...p,...assets,assetsDeferred:false,script:assets.script+${JSON.stringify(qa)}}}/>)}catch(error){await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify({passed:false,error:String(error.message)+' '+String(error.stack),body:document.body.innerText.slice(0,5000)})})}})();`,
  },
  bundle: true,
  define: { "import.meta.env": "{}" },
  format: "iife",
  outfile: resolve(output, "test.js"),
  plugins: [
    {
      name: "qa",
      setup(b) {
        b.onLoad({ filter: /\/lib\/plugins\/dispatcher\.ts$/ }, async (args) => ({
          contents: (await readFile(args.path, "utf8")).replace(
            "    const requestStartedAt = performance.now();",
            `    if(method==='qa.report'){await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify(args.report)});return null;}\n    const requestStartedAt = performance.now();`,
          ),
          loader: "ts",
          resolveDir: dirname(args.path),
        }));
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: "store", namespace: "qa" }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=s=>window.__store(s);useHub.getState=()=>window.__store.getState();useHub.subscribe=(...a)=>window.__store.subscribe(...a);",
          loader: "js",
        }));
      },
    },
  ],
});
const config = resolve(output, "tauri.qa.json");
await writeFile(
  config,
  JSON.stringify({
    productName: "Lumo Team Console QA",
    identifier: "studio.lumo.qa.team-console-" + Date.now(),
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false, createUpdaterArtifacts: false },
    app: { windows: [{ label: "main", title: "团队执行台原生验收", width: 1200, height: 1000 }] },
  }),
);
let native;
try {
  await new Promise((resolveRun, reject) => {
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
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    p.on("error", reject);
    p.on("exit", (c) => (c === 0 ? resolveRun() : reject(Error("native build " + c))));
  });
  await copyFile(
    resolve("apps/desktop/src-tauri/target/debug/lumo"),
    resolve(output, "native-lumo"),
  );
  native = spawn(resolve(output, "native-lumo"), [], { stdio: "inherit" });
  let timer;
  const report = await Promise.race([
    done,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("Native acceptance timeout")), 60000)),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(resolve(output, "result.json"), JSON.stringify(report, null, 2));
  assert(report.passed, JSON.stringify(report));
  console.log("PASS native team console", report);
} finally {
  native?.kill();
  server.close();
}
