// Run the production React interaction fixture in an isolated Tauri/WebKit window.
// Native services in this fixture are deterministic; no user workspace is loaded.
import { cp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";

const output = resolve("work/interaction-performance/native");
await mkdir(output, { recursive: true });
await cp(resolve("work/interaction-performance/browser"), output, { recursive: true });
let finish, child, timeout;
const done = new Promise((resolve) => (finish = resolve));
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.end("ok");
  if (req.method === "POST") finish(JSON.parse(body));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = "http://127.0.0.1:" + server.address().port;
const identifier = "studio.lumo.qa.interaction-performance-" + Date.now();
const qaRoot = resolve(homedir(), ".lumo/instances", identifier);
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
await writeFile(
  output + "/native-run.js",
  `
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,label)=>{for(let i=0;i<300;i++){if(fn())return;await sleep(50);}throw Error('Timeout '+label);};
const check=(ok,label)=>{if(!ok)throw Error(label);};
(async()=>{try{
 await wait(()=>window.__qa?.hub.getState().ready&&document.querySelector('.chat-list'),'workbench');
 const hub=window.__qa.hub;
 const base=hub.getState().sessions[0];
 hub.setState({sessions:Array.from({length:100},(_,i)=>({...base,id:'native-'+i,name:'性能会话 '+i,workspaceId:'',messages:[]})),activeSession:'native-0'});
 await sleep(500);window.__perfRenders={};
 for(let i=0;i<20;i++){hub.setState({hostEventCursor:2000+i});await sleep(20);}
 check(!window.__perfRenders.App,'background event rendered App');
 const switches=[];
 for(let i=1;i<=10;i++){
   const start=performance.now();document.querySelector('button[title="性能会话 '+i+'"]').click();
   await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));switches.push(performance.now()-start);
   check(hub.getState().activeSession==='native-'+i,'switch failed');
 }
 const before=hub.getState().sessions.length;
 [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='新聊天').click();
 await sleep(200);check(hub.getState().sessions.length===before+1,'new session failed');
 await wait(()=>document.querySelector('.companion-canvas canvas'),'companion');await sleep(800);
 const visibleStart=window.__perfFrames||0;await sleep(350);const visibleFrames=(window.__perfFrames||0)-visibleStart;
 check(visibleFrames>0,'visible companion is not animating');
 document.querySelector('button[aria-label="设置"]').click();
 await wait(()=>document.querySelector('nav[aria-label="设置分类"]'),'settings');
 [...document.querySelectorAll('nav[aria-label="设置分类"] button')].find(b=>b.textContent.trim()==='团队角色').click();
 await wait(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='添加角色'),'roles');
 [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='添加角色').click();
 await wait(()=>document.querySelector('[role="dialog"]'),'role dialog');
 await sleep(500);const hiddenStart=window.__perfFrames||0;await sleep(350);const hiddenFrames=(window.__perfFrames||0)-hiddenStart;
 check(hiddenFrames===0,'hidden companion kept rendering');
 window.__perfRenders={};
 for(let i=0;i<20;i++){hub.setState({sessions:hub.getState().sessions.map((s,j)=>j?s:{...s,updated:i})});await sleep(20);}
 const renders={...window.__perfRenders};check(!renders.Roles&&!renders.RoleForm,'background stream rendered role editor');
 const dialog=document.querySelector('[role="dialog"]'),body=dialog.querySelector('.modal-body');
 for(let i=0;i<8;i++){body.scrollTop=i%2?0:body.scrollHeight;await new Promise(r=>requestAnimationFrame(r));}
 const input=dialog.querySelector('input:not([type="file"])');
 const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
 set.call(input,'原生性能验收角色');input.dispatchEvent(new Event('input',{bubbles:true}));
 const area=dialog.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(area,'测试角色编辑与滚动');area.dispatchEvent(new Event('input',{bubbles:true}));
 await sleep(100);dialog.querySelector('form').requestSubmit();
 await wait(()=>!document.querySelector('[role="dialog"]'),'save role');
 check(hub.getState().roles.some(r=>r.name==='原生性能验收角色'),'role save failed');
 hub.getState().update({page:'workbench'});await sleep(300);const resumeStart=window.__perfFrames||0;await sleep(350);check((window.__perfFrames||0)>resumeStart,'visible companion did not resume');
 await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({passed:true,engine:'Tauri WKWebView; production React/store; mocked native services',sessions:100,switchPaintMs:switches,visibleFrames,hiddenFrames,roleBackgroundRenders:renders,newSession:true,roleEditingAndScroll:true})});
}catch(error){await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({passed:false,error:String(error),stack:error.stack})});}})();
`,
);
const html = await readFile(output + "/index.html", "utf8");
await writeFile(output + "/index.html", html + '<script src="/native-run.js"></script>');
const config = output + "/tauri.qa.json";
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [
        { label: "main", title: "Lumo Interaction Performance QA", width: 1440, height: 950 },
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
  child = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], { stdio: "inherit" });
  const result = await Promise.race([
    done,
    new Promise(
      (r) =>
        (timeout = setTimeout(
          () => r({ passed: false, error: "native performance timeout" }),
          90000,
        )),
    ),
  ]);
  await writeFile(
    output + "/result.json",
    JSON.stringify({ ...result, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(result.passed, true, JSON.stringify(result));
  console.log("PASS", JSON.stringify(result));
} finally {
  clearTimeout(timeout);
  if (child && child.exitCode === null) {
    const ended = new Promise((r) => child.once("exit", r));
    child.kill();
    await ended;
  }
  await rm(qaRoot, { recursive: true, force: true });
  await new Promise((resolve) => server.close(resolve));
}
