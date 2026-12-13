import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { build } from "./lib/build-frontend.mjs";
import assert from "node:assert/strict";
const install = process.env.LUMO_OFFICE_INSTALL === "1";
const output = resolve(install ? "work/office-installed-native" : "work/office-native");
await mkdir(output, { recursive: true });
let finish;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const c of req) data += c;
  if (req.url === "/result") finish(JSON.parse(data));
  res.end("ok");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const fixture = JSON.parse(await readFile("work/office-qa/fixture.json"));
const frameQA = String.raw`
;(async()=>{const checks=[];try{const wait=async(test)=>{for(let i=0;i<160;i++){if(test())return;await new Promise(r=>setTimeout(r,100))}throw Error('UI did not update')};const button=label=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(label));await wait(()=>document.querySelector('canvas')&&document.querySelector('[aria-label="展开成员列表"]'));await new Promise(r=>setTimeout(r,1700));const snapshot=await lumo.invoke('collaboration.snapshot');if(snapshot.roles.length!==4)throw Error('missing team');if(JSON.stringify(snapshot).includes('PRIVATE'))throw Error('private fields leaked');checks.push('Native install and permission-scoped snapshot, secrets omitted');const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2');if(!gl||gl.isContextLost())throw Error('WebGL renderer unavailable');checks.push('Real WebKit WebGL2 office rendered');if(snapshot.version!==2||snapshot.run.selectionMode!=='auto'||snapshot.availableRoleCount!==5)throw Error('automatic role projection missing');document.querySelector('[aria-label="查看任务分工"]').click();await wait(()=>document.querySelector('[aria-label="角色任务分工"]'));if(!document.querySelector('[aria-label="角色任务分工"]').textContent.includes('实现任务界面'))throw Error('assignment board missing');if(!document.querySelector('[aria-label="角色任务分工"]').textContent.includes('总调度 · 产品负责人')||!document.querySelector('[aria-label="协作工作流水线"]'))throw Error('coordinator pipeline missing');if(document.querySelectorAll('[data-task-node]').length!==5||document.querySelectorAll('.pipeline-edge').length!==5)throw Error('pipeline nodes or edges missing');if(!document.querySelector('.pipeline-edge[data-from="t1"][data-to="t2"]')||!document.querySelector('.pipeline-edge[data-from="t3"][data-to="t2"]'))throw Error('fork join edges missing');const elapsed=document.querySelector('[data-task-node="t1"] .node-duration'),before=elapsed.textContent;await new Promise(r=>setTimeout(r,1300));if(elapsed.textContent===before)throw Error('execution timer did not advance');button('适应宽度').click();await wait(()=>{const e=document.querySelector('.pipeline-scroll');return e.scrollWidth<=e.clientWidth+1});checks.push('Connected task pipeline with real fork/join, advancing execution time and fit to width');document.querySelector('[aria-label="查看任务分工"]').click();checks.push('Automatic participants and assignment board in native WebKit');if(document.querySelector('[aria-label="办公室员工"]'))throw Error('members should be collapsed');if(canvas.clientHeight<innerHeight-2)throw Error('scene is not full height: '+JSON.stringify({canvas:canvas.clientHeight,inner:innerHeight,body:document.body.clientHeight,root:document.querySelector('#root').clientHeight,main:document.querySelector('main').clientHeight,stage:document.querySelector('.office-stage').clientHeight,styles:getComputedStyle(document.documentElement).height}));document.querySelector('[aria-label="展开成员列表"]').click();await wait(()=>button('开发工程师'));button('开发工程师').click();await wait(()=>document.querySelector('[aria-label="员工执行详情"]'));if(!document.querySelector('[aria-label="员工执行详情"]').textContent.includes('实现任务界面'))throw Error('member detail missing');if(!document.querySelector('[aria-label="关闭员工详情"] svg'))throw Error('missing close icon');if(!document.querySelector('[aria-label="员工执行详情"]').textContent.includes('原始目标 · 角色交接 1'))throw Error('dispatch context sources missing');checks.push('Host-authored handoff and readable dispatch context sources');checks.push('Full window scene, collapsed members and execution drawer with icon close');document.querySelector('[aria-label="关闭员工详情"]').click();document.querySelector('[aria-label="播放回放"]').click();await wait(()=>document.querySelector('[aria-label="暂停回放"]'));document.querySelector('[aria-label="暂停回放"]').click();document.querySelector('[aria-label="展开回放时间轴"]').click();await wait(()=>button('回到实时'));const speed=document.querySelector('[role="combobox"][aria-label="回放速度"]');if(!speed||!speed.classList.contains('lumo-select-trigger'))throw Error('shared Select missing');if(!document.querySelector('input.lumo-slider'))throw Error('shared Slider missing');checks.push('Lumo UI Select, Slider and buttons rendered in native WebKit');button('回到实时').click();await wait(()=>document.querySelector('.status').textContent.includes('协作中'));checks.push('Playback, pause and return live');await lumo.invoke('qa.report',{report:{passed:true,checks}})}catch(e){await lumo.invoke('qa.report',{report:{passed:false,checks,error:String(e.message)+String(e.stack||e)}})}})();`;
// Instrument only the QA copy; native surfaces load their assets from disk.
// qa.report is intercepted in this test build, with normal API routing intact.
const qaPlugin = resolve(output, "qa-plugin");
if (!install) {
  await rm(qaPlugin, { recursive: true, force: true });
  await mkdir(qaPlugin, { recursive: true });
  const files = JSON.parse(await readFile("plugins/office/package.json", "utf8")).files;
  for (const file of ["package.json", ...files])
    await copyFile(resolve("plugins/office", file), resolve(qaPlugin, file));
  await writeFile(
    resolve(qaPlugin, "index.js"),
    (await readFile(resolve("plugins/office/index.js"), "utf8")) + frameQA,
  );
}
await writeFile(
  resolve(output, "index.html"),
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="__TAURI_SCRIPT_NONCE__"><meta name="lumo-plugin-style-nonce" content="__TAURI_STYLE_NONCE__"><style>html,body,#root,.plugin-runtime-container,iframe{margin:0;height:100%;width:100%;border:0}.plugin-runtime-loading{display:none}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from'react';import{createRoot}from'react-dom/client';import{create}from'zustand';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import{initial}from'./apps/desktop/src/lib/hub-defaults';(async()=>{const invoke=window.__TAURI_INTERNALS__.invoke;try{const p=await invoke('install_plugin',{directory:${JSON.stringify(install ? resolve("plugins/office") : qaPlugin)}});p.enabled=true;${install ? `const previous=await invoke('load_state');if(!previous)throw Error('本机工作区不存在');await invoke('save_state',{snapshot:{...previous,plugins:[...(previous.plugins||[]).filter(x=>x.id!==p.id),p]}});` : ""}const fixture=${JSON.stringify(fixture)};window.__store=create(()=>({...initial,roles:fixture.roles,sessions:[fixture.session],activeSession:fixture.session.id,plugins:[p],notify:()=>{},save:async()=>{}}));${install ? "" : `const snapshot=window.__store.getState();await invoke('save_state',{snapshot});`}window.addEventListener('message',async e=>{if(e.data?.officeQA)await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify(e.data.officeQA)});});${install ? `const renderAssets=await invoke('plugin_surface_assets',{pluginId:p.id});` : ""}createRoot(document.getElementById('root')).render(<PluginHost plugin={${install ? `{...p,...renderAssets,assetsDeferred:false,script:renderAssets.script+${JSON.stringify(frameQA)}}` : "p"}}/>)}catch(e){await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify({passed:false,error:String(e.stack)})})}})();`,
  },
  bundle: true,
  format: "iife",
  outfile: resolve(output, "test.js"),
  plugins: [
    {
      name: "qa-store",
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
const identifier = install ? "studio.lumo.desktop" : "studio.lumo.qa.office-" + Date.now();
const config = resolve(output, "tauri.qa.json");
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false, createUpdaterArtifacts: false },
    app: { windows: [{ label: "main", title: "协作办公室原生验收", width: 1200, height: 1000 }] },
  }),
);
const run = (args, cwd = process.cwd()) =>
  new Promise((r, j) => {
    const p = spawn(process.execPath, args, { cwd, stdio: "inherit" });
    p.on("exit", (c) => (c === 0 ? r() : j(Error("build " + c))));
    p.on("error", j);
  });
let native;
try {
  await run(
    [
      resolve("node_modules/@tauri-apps/cli/tauri.js"),
      "build",
      "--debug",
      "--no-bundle",
      "--config",
      config,
    ],
    resolve("apps/desktop"),
  );
  await copyFile(
    resolve("apps/desktop/src-tauri/target/debug/lumo"),
    resolve(output, "native-lumo"),
  );
  native = spawn(resolve(output, "native-lumo"), [], { stdio: "inherit" });
  let timer;
  const report = await Promise.race([
    done,
    new Promise((_, j) => (timer = setTimeout(() => j(Error("Native QA timeout")), 90000))),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify({ ...report, identifier }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
}
