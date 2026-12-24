import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath, copyFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { build } from "vite";

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const output = resolve(
  process.env.LUMO_REMOTE_CONVERSATION_QA_OUTPUT ||
    ".lumo/sessions/2e09a49e-ce78-432f-a958-ceee4200924e/artifacts/60138b8d-2159-4b16-a51a-3075bbd89c56",
);
const scratch =
  process.env.LUMO_QA_TEMP_ROOT ||
  "/var/folders/q9/r2x69szj1hdd0rq2yzy4g1h40000gn/T/lumo/52853/2e09a49e-ce78-432f-a958-ceee4200924e";
await mkdir(output, { recursive: true });
await mkdir(scratch, { recursive: true });
const temporary = await realpath(await mkdtemp(join(scratch, "remote-native-")));
const project = join(temporary, "project"),
  other = join(temporary, "other");
await mkdir(project);
await mkdir(other);
await writeFile(join(project, "notes.txt"), "original\n");
await writeFile(join(project, "deleted.txt"), "removed original\n");
await exec("git", ["init", "-q"], { cwd: project });
await exec("git", ["add", "."], { cwd: project });
await exec(
  "git",
  ["-c", "user.name=Lumo QA", "-c", "user.email=qa@localhost", "commit", "-qm", "fixture"],
  { cwd: project },
);
await writeFile(join(project, "notes.txt"), "current\n");
await rm(join(project, "deleted.txt"));
await writeFile(join(other, "notes.txt"), "other computer\n");
await writeFile(
  join(project, "site.css"),
  "body{background:rgb(226,239,230);color:rgb(24,72,45);font:20px system-ui;padding:32px}",
);
await writeFile(
  join(project, "app.js"),
  "document.querySelector('h1').textContent='远程 HTML 样式和脚本正常';parent.postMessage({qa:'remote-html',color:getComputedStyle(document.body).color},'*')",
);
await writeFile(
  join(project, "index.html"),
  '<meta charset="utf-8"><link rel="stylesheet" href="site.css"><h1>正在读取远程产物</h1><script src="app.js"></script>',
);
const identifier = "studio.lumo.qa.remote-conversation-" + Date.now();
const instance = join(homedir(), ".lumo/instances", identifier);
let finish, child, timeout, result;
const completion = new Promise((done) => {
  finish = done;
});
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  res.end("ok");
  if (req.url === "/done") finish(JSON.parse(body));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}/done`;
const source = `
import React from'react';import{createRoot}from'react-dom/client';
import{ArtifactPreview}from'./components/ArtifactPreview';import{ConversationSourceScope}from'./lib/conversation-source';
import{readComputerFile}from'./lib/computer-session-source';import{devices}from'./lib/devices';import{useComputerWorkspace}from'./lib/computer-workspace';
import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';import{createRemote}from'./lib/remote';import{useRemoteAccess}from'./lib/remote-access';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const checks=[],check=(value,name)=>{if(!value)throw Error(name);checks.push(name)},project=${JSON.stringify(project)},other=${JSON.stringify(other)};
const request=createRemote('qa-remote-preview');request.useRemote.setState({approved:true});useRemoteAccess.setState({access:{id:'qa-collaboration',accepting:true}});
const session={id:'owner',name:'Remote owner',agentId:'codex',profileId:'',workspaceId:'project',directory:project,status:'idle',mode:'single',roleIds:[],nativeIds:{},created:Date.now(),permissionMode:'ask',messages:[]};
const snapshot={...initial,workspaces:[{id:'project',name:'Remote project',path:project}],sessions:[session],activeSession:session.id,plugins:[],roles:[],resources:[]};
const save=async()=>call('save_state',{snapshot});
useHub.setState({...snapshot,save});
useComputerWorkspace.setState({computers:[{id:'qa',computerId:'qa-computer',name:'Remote QA',authorized:true}]});
devices.snapshotFor=()=>({status:'connected',authorization:'authorized'});
devices.requestToDevice=(device,method,args)=>request.dispatchRemote({type:'request',method,args});
const remote=(command,args={})=>readComputerFile('qa','owner',command,args);
const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
const wait=async fn=>{for(let i=0;i<400;i++){if(fn())return;await frames()}throw Error('native viewer timed out')};
(async()=>{try{
 await save();
 check(await remote('directory')===project,'remote workspace resolves the owning session directory through actual IPC');
 check(await remote('read_preview_file',{cwd:other,path:'notes.txt'})==='current\\n','remote reads ignore a substituted viewer directory');
 check(await remote('git_file_original',{path:'notes.txt'})==='original\\n','remote diff reads the original Git content');
 check(await remote('git_file_original',{path:'deleted.txt'})==='removed original\\n','deleted remote files retain their original side in the shared diff viewer');
 const access=await remote('file_preview_access',{path:'notes.txt'});check(access.editable,'remote editor uses the actual native session write authorization');
 await remote('write_workspace_file',{sessionId:'forged',cwd:other,path:'notes.txt',content:'saved remotely\\n'});
 check(await remote('read_preview_file',{path:'notes.txt'})==='saved remotely\\n','remote save reaches the owning native filesystem');
 let rejected=false;try{await remote('read_preview_file',{path:other+'/notes.txt'})}catch{rejected=true}check(rejected,'workspace reads reject paths from another computer/project');
 const html=await remote('read_preview_file',{path:'index.html'});let loaded;
 window.addEventListener('message',event=>{if(event.data?.qa==='remote-html')loaded=event.data});
 const owner={deviceId:'qa',session:{...session,id:'computer/qa/owner'},online:true,failed:new Set(),artifacts:new Map(),call:remote};
 createRoot(document.getElementById('root')).render(<ConversationSourceScope.Provider value={owner}><main style={{height:'100vh',padding:30}}><ArtifactPreview cwd="/not-this-computer" path="index.html" content={html}/></main></ConversationSourceScope.Provider>);
 await wait(()=>loaded);check(loaded.color==='rgb(24, 72, 45)','remote HTML runs its transferred CSS and JavaScript in the actual system WKWebView');
 const frame=document.querySelector('.artifact-html');check(frame.src.startsWith('http://127.0.0.1:')&&!frame.src.includes(project),'remote HTML uses the desktop preview lease without exposing a viewing-computer directory');
 await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({passed:true,engine:'actual Tauri IPC and macOS system WKWebView; in-process remote RPC route',checks,html:loaded,preview:frame.src})});
}catch(error){await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({passed:false,checks,error:String(error),stack:error.stack})})}})();
`;
try {
  const frontend = join(temporary, "frontend");
  await build({
    root: join(root, "apps/desktop"),
    configFile: join(root, "apps/desktop/vite.config.ts"),
    build: { outDir: frontend, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "remote-preview-native",
        enforce: "pre",
        transform(code, id) {
          if (id === join(root, "apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(temporary, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: frontend },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo Remote Conversation QA",
            width: 1100,
            height: 760,
            focus: false,
          },
        ],
      },
    }),
  );
  await new Promise((done, reject) => {
    const building = spawn(
      process.execPath,
      [
        join(root, "node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      { cwd: join(root, "apps/desktop"), stdio: "inherit" },
    );
    building.on("error", reject);
    building.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  const executable = join(temporary, "lumo-qa");
  await copyFile(join(root, "apps/desktop/src-tauri/target/debug/lumo"), executable);
  child = spawn(executable, [], { stdio: "inherit" });
  result = await Promise.race([
    completion,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error("native QA timeout")), 90000);
    }),
  ]);
  assert(result.passed, JSON.stringify(result));
  assert.equal(await readFile(join(project, "notes.txt"), "utf8"), "saved remotely\n");
  assert.equal(await readFile(join(other, "notes.txt"), "utf8"), "other computer\n");
  result.verifiedOnDisk = true;
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  result = { ...result, passed: false, error: String(error) };
  process.exitCode = 1;
  console.error(error);
} finally {
  clearTimeout(timeout);
  child?.kill();
  server.close();
  await writeFile(join(output, "native-results.json"), JSON.stringify(result, null, 2) + "\n");
  if (result?.passed) {
    await rm(instance, { recursive: true, force: true });
    await rm(temporary, { recursive: true, force: true });
  }
}
