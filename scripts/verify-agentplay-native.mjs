import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import assert from "node:assert/strict";
const output = resolve("work/deploy/agentplay-native");
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-agentplay-js-qa-"));
await mkdir(join(temp, "project/.git"), { recursive: true });
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/progress") console.log("PROGRESS", body);
  else finish(JSON.parse(body));
  res.end("ok");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const frameQA = `;setTimeout(()=>parent.postMessage({agentplayDebug:true,text:document.body.innerText.slice(0,1500)},'*'),5000);addEventListener('error',e=>parent.postMessage({agentplayDebug:true,error:String(e.message)},'*'));addEventListener('unhandledrejection',e=>parent.postMessage({agentplayDebug:true,error:String(e.reason)},'*'));(async()=>{try{for(let i=0;i<100;i++){await new Promise(r=>setTimeout(r,200));const s=await(await fetch('/api/sessions?pageSize=100')).json();if(s.sessions?.length!==16)continue;const maps=await Promise.all(s.sessions.map(async x=>await(await fetch('/api/map-doc?id='+encodeURIComponent(x.sessionId))).json()));if(maps.some(m=>!m.events.some(e=>e.kind==='run_end')))continue;if(maps.some(m=>!m.session.id.startsWith('lumo:')||!m.session.title.startsWith('Lumo 会话')))throw Error('会话标识不正确');if(JSON.stringify(maps).includes('PRIVATE_QA_PROMPT'))throw Error('原始提示词泄漏');if(maps.find(m=>m.session.agentTool==='codex')?.totals.tokens!==120)throw Error('Codex 用量错误');parent.postMessage({agentplayQA:true,passed:true,maps:maps.map(m=>({id:m.session.id,agent:m.session.agentTool,tokens:m.totals.tokens,title:m.session.title}))},'*');return;}throw Error('执行轨迹未完成');}catch(e){parent.postMessage({agentplayQA:true,passed:false,error:String(e)},'*');}})();`;
await writeFile(
  join(output, "index.html"),
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="__TAURI_SCRIPT_NONCE__"><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from 'react';import{createRoot}from'react-dom/client';import{listen}from'@tauri-apps/api/event';import{AGENTS,initial}from'./apps/desktop/src/lib/hub-defaults';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import'./apps/desktop/src/styles.css';import'./apps/desktop/src/theme.css';
(async()=>{const invoke=window.__TAURI_INTERNALS__.invoke;try{const plugin=await invoke('install_plugin',{directory:${JSON.stringify(resolve(process.env.LUMO_AGENTPLAY_PACKAGE || "plugins/agentplay"))}});plugin.enabled=true;window.__qaState={...initial,notify:()=>{},plugins:[plugin],sessions:AGENTS.map(agent=>({id:'qa-'+agent.id,name:'Lumo 会话 · '+agent.id,created:Date.now(),directory:${JSON.stringify(join(temp, "project"))},agentId:agent.id,messages:[],status:'idle'}))};window.__qaState.save=async()=>invoke('save_state',{snapshot:window.__qaState});await window.__qaState.save();window.addEventListener('message',async e=>{if(e.data?.agentplayDebug)await fetch(${JSON.stringify(endpoint + "/progress")},{method:'POST',body:JSON.stringify(e.data)});if(e.data?.agentplayQA)await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify(e.data)});});createRoot(document.getElementById('root')).render(<div style={{height:'100%'}}><PluginHost plugin={{...plugin,script:plugin.script+${JSON.stringify(frameQA)}}}/></div>);const done=new Set();await listen('agent-event',e=>{if(e.payload.kind==='done')done.add(e.payload.runId);});for(const agent of AGENTS){const runId='qa-run-'+agent.id;await invoke('run_agent',{request:{runId,sessionId:'qa-'+agent.id,cwd:${JSON.stringify(join(temp, "project"))},prompt:'PRIVATE_QA_PROMPT',agent:{...agent,command:${JSON.stringify(process.execPath)},args:[${JSON.stringify(resolve("plugins/agentplay/tests/agent-peer.mjs"))},agent.protocol]},nativeModel:'fixture-model',profile:null,resumeId:null}});for(let i=0;i<200&&!done.has(runId);i++)await new Promise(r=>setTimeout(r,30));if(!done.has(runId))throw Error('协议未完成：'+agent.id);}}catch(e){await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({passed:false,error:String(e)})});}})();`,
  },
  bundle: true,
  format: "iife",
  outfile: join(output, "test.js"),
  plugins: [
    {
      name: "qa-store",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({
          path: "store",
          namespace: "qa",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents: `export const useHub=selector=>selector(window.__qaState);useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};`,
          loader: "js",
        }));
      },
    },
  ],
});
const config = join(output, "tauri.qa.json");
await writeFile(
  config,
  JSON.stringify({
    identifier: "studio.lumo.qa.agentplay-js-" + Date.now(),
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [
        {
          label: "main",
          title: "执行分析 JavaScript 验收",
          width: 1280,
          height: 850,
        },
      ],
    },
  }),
);
let native;
try {
  await new Promise((done, reject) => {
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
    child.on("exit", (code) =>
      code === 0 ? done() : reject(Error("原生构建失败 " + code)),
    );
  });
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
    stdio: "inherit",
  });
  let timer;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("原生验收超时")), 90000);
    }),
  ]).finally(() => clearTimeout(timer));
  assert.equal(report.passed, true, JSON.stringify(report));
  await writeFile(
    "work/agentplay-js-native.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    "PASS actual macOS WebKit sandbox and 16 Agent protocol traces, no Python runtime",
  );
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
