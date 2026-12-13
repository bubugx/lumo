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
  output = resolve("work/local-preview-20261118/native");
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
await mkdir(fixture + "/source/src", { recursive: true });
await writeFile(
  fixture + "/source/package.json",
  JSON.stringify({ type: "module", devDependencies: { vite: "^6.3.0" } }),
);
await writeFile(
  fixture + "/source/index.html",
  '<div id="root"></div><script type="module" src="/src/main.jsx"></script>',
);
await writeFile(
  fixture + "/source/src/main.jsx",
  `import React from 'react';import{createRoot}from'react-dom/client';createRoot(document.getElementById('root')).render(<h1>Vite JSX 本地预览成功</h1>);setTimeout(()=>parent.postMessage({qa:'vite',text:document.body.innerText},'*'),300);`,
);
await writeFile(fixture + "/note.md", "# 本地 Markdown 预览成功\n\n浏览器地址栏支持非 HTML 文件。");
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
import{portableHTML}from'./apps/desktop/src/lib/portable-html';import React,{useState}from'react';import{createRoot}from'react-dom/client';import{FileWorkbench}from'./apps/desktop/src/components/FileWorkbench';import{Browser}from'./apps/desktop/src/components/Browser';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const invoke=window.__TAURI_INTERNALS__.invoke,endpoint=${JSON.stringify(endpoint)};
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),assert=(ok,message)=>{if(!ok)throw Error(message)};
const report=row=>fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify(row)});
const wait=async(fn,label)=>{for(let i=0;i<200;i++){if(fn())return;await sleep(40);}throw Error('Timeout '+label)};
let html,vite;
window.addEventListener('message',e=>{if(e.data?.qa==='vite')vite=e.data;if(e.data?.qa==='html'){html=e.data;report({check:'html-script',...html})}});
window.addEventListener('unhandledrejection',e=>report({check:'rejection',error:String(e.reason)}));
(async()=>{try{
await invoke('plugin:window|set_focus',{label:'main'});const portable=await portableHTML(${JSON.stringify(fixture)},'index.html',await invoke('read_workspace_file',{cwd:${JSON.stringify(fixture)},path:'index.html'}));const doc=new DOMParser().parseFromString(new TextDecoder().decode(Uint8Array.from(atob(portable.data),c=>c.charCodeAt(0))),'text/html');assert(doc.querySelector('link').getAttribute('href').startsWith('data:text/css;base64,'),'CSS not embedded');const script=atob(doc.querySelector('script').getAttribute('src').split(',')[1]);assert(script.includes('data:text/javascript;base64,')&&script.includes('data:application/json;base64,'),'module/fetch dependencies not embedded');await report({check:'portable-html',bytes:portable.bytes});window.__qaState={...initial,plugins:[],sessions:[],workspaces:[],notify:message=>report({check:'notice',message}),save:async()=>{},update:()=>{}};
let mode,mirror,cold;function App(){const[m,setM]=useState(false),[browser,setB]=useState(false),[key,setKey]=useState(0);mode=setB;mirror=setM;cold=()=>{setM(true);setKey(k=>k+1)};return browser?<div className={m?'tool-mirror-card':''} style={m?{position:'absolute',right:24,top:280,width:292,height:220}:{position:'absolute',left:30,top:100,width:960,height:650}}><Browser key={key} visible tab={{id:'qa-browser',kind:'browser',sessionId:'qa',url:endpoint+'/browser',revision:1}} mirror={m} surfaceSize={{width:960,height:610}}/></div>:<div id="file"><FileWorkbench cwd=${JSON.stringify(fixture)} tab={{id:'qa-file',kind:'file',sessionId:'qa',path:'index.html',revision:1}}/></div>};createRoot(document.getElementById('root')).render(<App/>);
await wait(()=>document.querySelector('.artifact-html'),'iframe mounted');await sleep(1800);const frame=document.querySelector('.artifact-html');await report({check:'html-preview',capture:'html-preview',src:frame.src,rect:JSON.stringify(frame.getBoundingClientRect()),html});assert(html?.color==='rgb(12, 34, 56)','HTML local CSS/script did not load');assert(html.height>400,'HTML frame collapsed');
const sourcePreview=await invoke('open_html_preview',{cwd:${JSON.stringify(fixture)},path:'source/index.html',content:await invoke('read_preview_file',{cwd:${JSON.stringify(fixture)},path:'source/index.html'})});
frame.src=sourcePreview.url;await wait(()=>vite?.text.includes('Vite JSX'),'Vite JSX rendered');await report({check:'vite-jsx',capture:'vite-jsx',vite});
await invoke('close_html_preview',{id:sourcePreview.id});
mode(true);await sleep(1500);
const input=document.querySelector('input[aria-label="浏览器地址"]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,${JSON.stringify("file://" + fixture + "/note.md")});input.dispatchEvent(new Event('input',{bubbles:true}));await sleep(100);document.querySelector('.browser-bar').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
await wait(()=>document.querySelector('.browser-local-file')?.textContent.includes('本地 Markdown 预览成功'),'Markdown browser viewer');await report({check:'markdown-browser',capture:'markdown-browser'});
await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,html,vite,markdown:true})});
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
  console.log("PASS native WebKit static HTML, Vite JSX, Markdown local browser viewer");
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
