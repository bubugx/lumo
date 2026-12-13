// Real WebKit plugin mirror with isolated synthetic data; no user documents are touched.
import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, rm, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
const exec = promisify(execFile),
  output = resolve("work/file-access-20261116/native");
await mkdir(output, { recursive: true });
const identifier = "studio.lumo.qa.file-access-" + Date.now();
const qaRoot = resolve(homedir(), ".lumo/instances", identifier);
let finish, child, timeout;
const done = new Promise((r) => (finish = r)),
  progress = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method === "GET") {
      const name = req.url === "/browser" ? "index.html" : req.url.slice(1);
      if (!["index.html", "site.css", "app.js", "module.js", "metrics.json"].includes(name)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader(
        "content-type",
        name.endsWith(".css")
          ? "text/css"
          : name.endsWith(".js")
            ? "text/javascript"
            : name.endsWith(".json")
              ? "application/json"
              : "text/html",
      );
      res.end(await readFile(output + "/site/" + name, "utf8"));
      return;
    }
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
const fixture = output + "/site";
await mkdir(fixture, { recursive: true });
await mkdir(output + "/workspace", { recursive: true });
await writeFile(fixture + "/notes.md", "# 外部文档预览\n\n工作区外也可以阅读。");
await writeFile(
  fixture + "/pixel.svg",
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>',
);
await writeFile(
  fixture + "/site.css",
  "body{margin:0;background:#d5eee4;color:rgb(12,34,56)}h1{padding:24px} @media(max-width:500px){body{background:red}}",
);
await writeFile(fixture + "/metrics.json", '{"ok":true}');
await writeFile(fixture + "/module.js", "export const label='HTML样式和脚本正常'");
await writeFile(
  fixture + "/app.js",
  "import{label}from './module.js';const metrics=await fetch('./metrics.json').then(r=>r.json());localStorage.getItem('preview-theme');document.querySelector('h1').textContent='HTML样式和脚本正常';parent.postMessage({qa:'html',color:getComputedStyle(document.body).color,width:innerWidth,height:innerHeight},'*')",
);
await writeFile(
  fixture + "/index.html",
  `<meta charset="utf-8"><link rel="stylesheet" href="site.css"><h1>正在加载脚本</h1><script type="module" src="app.js"></script>`,
);
await writeFile(
  output + "/index.html",
  '<meta charset="utf-8"><link rel="stylesheet" href="test.css"><style>html,body,#root{height:100%;margin:0}#file{position:absolute;left:30px;top:100px;width:1100px;height:650px}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  jsx: "automatic",
  alias: { react: resolve("node_modules/react"), "react-dom": resolve("node_modules/react-dom") },
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{FileWorkbench}from'./apps/desktop/src/components/FileWorkbench';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const invoke=window.__TAURI_INTERNALS__.invoke,endpoint=${JSON.stringify(endpoint)},cwd=${JSON.stringify(output + "/workspace")},external=${JSON.stringify(fixture)},path=external+'/notes.md';
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),assert=(ok,message)=>{if(!ok)throw Error(message)};
const report=row=>fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify(row)});
const wait=async(fn,label)=>{for(let i=0;i<200;i++){if(fn())return;await sleep(40);}throw Error('Timeout '+label)};
const denied=async(p,label)=>{let rejected=false;try{await p;}catch{rejected=true;}assert(rejected,label)};
let html;window.addEventListener('message',e=>{if(e.data?.qa==='html')html=e.data});
(async()=>{try{
await invoke('plugin:window|set_focus',{label:'main'});
const snapshot={...initial,version:1,plugins:[],agents:[],roles:[],profiles:[],resources:[],workspaces:[{id:'w',path:cwd}],sessions:[{id:'s',workspaceId:'w',permissionMode:'auto',messages:[]},{id:'empty',permissionMode:'full',messages:[]}]};
await invoke('save_state',{snapshot});
assert((await invoke('read_preview_file',{cwd,path})).includes('外部文档预览'),'external markdown');
assert((await invoke('read_preview_file',{cwd:'',path})).includes('外部文档预览'),'preview without project');
assert((await invoke('read_preview_asset',{cwd:'',path:external+'/pixel.svg'})).bytes>20,'external binary asset');
await denied(invoke('read_workspace_asset',{cwd,path:external+'/pixel.svg'}),'workspace-only asset scope widened');
assert(!(await invoke('file_preview_access',{cwd,path,sessionId:'s'})).editable,'auto allowed external editing');
await denied(invoke('write_workspace_file',{cwd,path,sessionId:'s',content:'wrong'}),'auto external save');
await report({check:'external-preview-and-restricted-write'});
snapshot.sessions[0].permissionMode='full';await invoke('save_state',{snapshot});
assert((await invoke('file_preview_access',{cwd,path,sessionId:'s'})).editable,'full access not editable');
await invoke('write_workspace_file',{cwd,path,sessionId:'s',content:'# 外部文档预览\\n完全访问保存成功'});
assert((await invoke('read_preview_file',{cwd,path})).includes('完全访问保存成功'),'full external save');
await invoke('write_workspace_file',{cwd:'',path:external+'/empty.md',sessionId:'empty',content:'no project save'});
assert(await invoke('read_preview_file',{cwd:'',path:external+'/empty.md'})==='no project save','full no-project save');
await report({check:'full-access-save-with-and-without-project'});
snapshot.sessions[0].permissionMode='auto';await invoke('save_state',{snapshot});
window.__qaState={...snapshot,activeSession:'s',notify:message=>report({check:'notice',message}),save:()=>invoke('save_state',{snapshot}),update:()=>{}};
let change;function App(){const[p,setP]=useState(path);change=setP;return <div id="file"><FileWorkbench cwd={cwd} tab={{id:'qa-file',kind:'files',sessionId:'s',path:p,revision:p}}/></div>};createRoot(document.getElementById('root')).render(<App/>);
await wait(()=>document.querySelector('.artifact-markdown')?.textContent.includes('完全访问保存成功'),'readonly markdown in viewer');
await sleep(300);assert(document.querySelector('button[aria-label="保存文件"]')?.disabled,'readonly save enabled');
await report({check:'external-markdown-ui',capture:'external-markdown'});
change(external+'/index.html');await wait(()=>html?.color==='rgb(12, 34, 56)','external HTML CSS/modules/storage');
await report({check:'external-html',capture:'external-html',html});
await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,externalMarkdown:true,externalAssets:true,fullWrite:true,noProjectWrite:true,html})});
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
        // This fixture exercises Markdown and HTML previews. Monaco workers are bundled by Vite.
        b.onResolve({ filter: /^\.\/WorkspaceCodeEditor$/ }, () => ({
          path: "editor",
          namespace: "qa-editor",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa-editor" }, () => ({
          contents:
            'export function WorkspaceCode() { throw Error("Unexpected code editor in file preview fixture"); }',
          loader: "js",
        }));
        b.onResolve({ filter: /(?:^|\/)store$/ }, () => ({ path: "store", namespace: "qa" }));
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
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), output + "/lumo-qa");
  child = spawn(output + "/lumo-qa", [], {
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
    "PASS external previews, scoped writes, full-access no-project saves and real WebKit HTML",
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
