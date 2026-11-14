// Actual WebKit iframe -> PluginHost -> Tauri -> SSH, with an isolated app identifier.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { tmpdir, homedir } from "node:os";
import { build } from "esbuild";
import assert from "node:assert/strict";
const project = await mkdtemp(resolve(tmpdir(), "lumo-deploy-native-")),
  output = resolve("work/deploy-plugin-20261114/native");
await mkdir(output, { recursive: true });
let finish;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/result") finish(JSON.parse(body));
  res.end("ok");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const privateKey = await readFile(process.env.LUMO_DEPLOY_TEST_KEY, "utf8"),
  port = Number(process.env.LUMO_DEPLOY_TEST_PORT || 22379);
const frameQA = `;(async()=>{const checks=[];try{const call=(a,args={})=>window.lumo.invoke('deploy.'+a,args);const wait=async test=>{for(let i=0;i<250;i++){if(await test())return;await new Promise(r=>setTimeout(r,80))}throw Error('native UI/SSH timeout')};
const fp=await call('fingerprint',{host:'127.0.0.1',port:${port}});const node=await call('server_save',{name:'原生验收节点',host:'127.0.0.1',port:${port},username:${JSON.stringify(process.env.USER)},os:'posix',auth:'key',privateKey:${JSON.stringify(privateKey)},fingerprint:fp.fingerprint});checks.push('native SSH handshake and host credentials');
const env=await call('environment_save',{name:'原生验收环境',kind:'cluster',stage:'staging',members:[{serverId:node.id,role:'control-plane'}]});await call('bind',{environmentId:env.id});const ctx=await call('context');if(ctx.environment.id!==env.id)throw Error('binding failed');if(JSON.stringify(await call('catalog')).includes('PRIVATE KEY'))throw Error('credential leaked');checks.push('global metadata, session binding and credentials excluded from bridge results');
const task=await call('exec',{serverId:node.id,commandId:'native-webkit',script:'printf native-webkit-ssh-ok'});let job;await wait(async()=>{job=await call('job',{id:task.id});return !['queued','running','cancelling'].includes(job.status)});if(job.status!=='succeeded'||!job.output.includes('native-webkit-ssh-ok'))throw Error(JSON.stringify(job));checks.push('real iframe deployment command completes through native SSH');
await wait(()=>[...document.querySelectorAll('.node strong')].some(e=>e.textContent==='原生验收节点'));const nav=[...document.querySelectorAll('.nav-item')].map(e=>({icon:e.querySelector('svg').getBoundingClientRect().left,text:e.querySelector('span').getBoundingClientRect().left}));if(innerWidth>600&&(Math.max(...nav.map(e=>e.icon))-Math.min(...nav.map(e=>e.icon))>1||Math.max(...nav.map(e=>e.text))-Math.min(...nav.map(e=>e.text))>1))throw Error('native nav alignment '+JSON.stringify(nav));checks.push('actual plugin overview renders target and aligned navigation');
parent.postMessage({deployQA:{passed:true,checks,viewport:innerWidth,jobId:task.id}},'*');}catch(e){parent.postMessage({deployQA:{passed:false,checks,error:String(e)+" "+String(e.stack||"" ),visible:document.getElementById('root')?.innerText.slice(-2000)}},'*')}})();`;
await writeFile(
  resolve(output, "index.html"),
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="__TAURI_SCRIPT_NONCE__"><meta name="lumo-plugin-style-nonce" content="__TAURI_STYLE_NONCE__"><style>html,body,#root{margin:0;height:100%}</style><link rel="stylesheet" href="test.css"><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from'react';import{createRoot}from'react-dom/client';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.css';import'./apps/desktop/src/theme.css';(async()=>{try{const invoke=window.__TAURI_INTERNALS__.invoke;const p=await invoke('install_plugin',{directory:${JSON.stringify(resolve("plugins/deploy"))}});p.enabled=true;window.__qaState={...initial,notify:()=>{},plugins:[p],workspaces:[{id:'p',name:'部署原生验收',path:${JSON.stringify(project)}}],sessions:[{id:'qa-deploy',name:'部署验收',workspaceId:'p',directory:${JSON.stringify(project)},agentId:'codex',messages:[],status:'idle',created:Date.now()}],activeSession:'qa-deploy',page:'plugin'};window.__qaState.save=async()=>invoke('save_state',{snapshot:window.__qaState});await window.__qaState.save();window.addEventListener('message',async e=>{if(e.data?.deployQA)await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify(e.data.deployQA)});});createRoot(document.getElementById('root')).render(<PluginHost plugin={{...p,script:p.script+${JSON.stringify(frameQA)}}}/>);}catch(e){await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify({passed:false,error:String(e.stack)})});}})();`,
  },
  bundle: true,
  format: "iife",
  outfile: resolve(output, "test.js"),
  plugins: [
    {
      name: "qa-store",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({
          path: "store",
          namespace: "qa",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=s=>s(window.__qaState);useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};",
          loader: "js",
        }));
      },
    },
  ],
});
const identifier = "studio.lumo.qa.deploy-" + Date.now(),
  config = resolve(output, "tauri.qa.json");
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false, createUpdaterArtifacts: false },
    app: {
      windows: [
        { label: "main", title: "部署空间原生验收", width: 1280, height: 900 },
      ],
    },
  }),
);
let native;
try {
  await new Promise((r, j) => {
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
    child.on("exit", (c) => (c === 0 ? r() : j(Error("build " + c))));
    child.on("error", j);
  });
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let timer;
  const report = await Promise.race([
    done,
    new Promise(
      (_, j) =>
        (timer = setTimeout(() => j(Error("native QA timeout")), 90000)),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify({ ...report, identifier }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("Native deployment passed", report.checks);
} finally {
  native?.kill();
  server.close();
  await rm(project, { recursive: true, force: true });
  await rm(resolve(output, "test.js"), { force: true });
  await rm(resolve(homedir(), ".lumo/instances", identifier), {
    recursive: true,
    force: true,
  });
}
