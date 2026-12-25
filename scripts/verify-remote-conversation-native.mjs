import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  realpath,
  copyFile,
  symlink,
} from "node:fs/promises";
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
  other = join(temporary, "other"),
  worktree = join(temporary, "worktree");
await mkdir(project);
await mkdir(other);
await writeFile(join(project, "notes.txt"), "original\n");
await writeFile(join(project, "deleted.txt"), "removed original\n");
await exec("git", ["init", "-q", "-b", "remote-main"], { cwd: project });
await exec("git", ["add", "."], { cwd: project });
await exec(
  "git",
  ["-c", "user.name=Lumo QA", "-c", "user.email=qa@localhost", "commit", "-qm", "fixture"],
  { cwd: project },
);
await exec("git", ["worktree", "add", "-q", "-b", "remote-worktree", worktree], { cwd: project });
await writeFile(join(project, "notes.txt"), "current\n");
await rm(join(project, "deleted.txt"));
await writeFile(join(other, "notes.txt"), "other computer\n");
await writeFile(join(other, "delivery.md"), "# 工作区外的远程交付\n");
await writeFile(join(other, "delivery.html"), "<h1>工作区外的 HTML</h1>");
await writeFile(join(other, "delivery.csv"), "来源,工作区外\n".repeat(24000));
await symlink(join(other, "notes.txt"), join(other, "redirect.md"));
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
const checks=[],check=(value,name)=>{if(!value)throw Error(name);checks.push(name)},project=${JSON.stringify(project)},other=${JSON.stringify(other)},worktree=${JSON.stringify(worktree)};
const request=createRemote('qa-remote-preview');request.useRemote.setState({approved:true});useRemoteAccess.setState({access:{id:'qa-collaboration',accepting:true}});
const delivered=['delivery.md','delivery.html','delivery.csv','redirect.md'].map(name=>'[产物](<'+other+'/'+name+'>)').join(' ');
const message={id:'delivery',role:'assistant',status:'completed',time:Date.now(),blocks:[{id:'text',type:'text',text:delivered}]};
const session={id:'owner',name:'Remote owner',agentId:'codex',profileId:'',workspaceId:'project',directory:project,status:'idle',mode:'single',roleIds:[],nativeIds:{},created:Date.now(),permissionMode:'ask',messages:[message,{...message,id:'user',role:'user'}]};
const snapshot={...initial,workspaces:[{id:'project',name:'Remote project',path:project}],sessions:[session,{...session,id:'linked',directory:worktree},{...session,id:'non-repo',directory:other}],activeSession:session.id,plugins:[],roles:[],resources:[]};
const save=async()=>call('save_state',{snapshot});
useHub.setState({...snapshot,save});
useComputerWorkspace.setState({computers:[{id:'qa',computerId:'qa-computer',name:'Remote QA',authorized:true}]});
devices.snapshotFor=()=>({status:'connected',authorization:'authorized'});
devices.requestToDevice=(device,method,args)=>request.dispatchRemote({type:'request',method,args});
const remote=(command,args={})=>readComputerFile('qa','owner',command,args);
const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
const wait=async fn=>{for(let i=0;i<400;i++){if(fn())return;await frames()}throw Error('native viewer timed out')};
const denied=async(promise,name)=>{let rejected=false;try{await promise}catch{rejected=true}check(rejected,name)};
(async()=>{try{
 await save();
 const git=(sessionId,branchOnly)=>request.dispatchRemote({type:'request',method:'get_project_git',args:{sessionId,branchOnly,cwd:other}});
 check((await git('owner',true)).branch==='remote-main','the project label reads the owning computer’s Git branch');
 check((await git('linked',true)).branch==='remote-worktree','a linked session uses its own worktree branch');
 check((await git('linked')).worktree==='worktree','the full Git query still includes worktree details');
 check((await git('non-repo',true)).repository===false,'a non-Git project has no branch label');
 check(await remote('directory')===project,'remote workspace resolves the owning session directory through actual IPC');
 check(await remote('read_preview_file',{cwd:other,path:'notes.txt'})==='current\\n','remote reads ignore a substituted viewer directory');
 check(await remote('git_file_original',{path:'notes.txt'})==='original\\n','remote diff reads the original Git content');
 check(await remote('git_file_original',{path:'deleted.txt'})==='removed original\\n','deleted remote files retain their original side in the shared diff viewer');
 const access=await remote('file_preview_access',{path:'notes.txt'});check(access.editable,'remote editor uses the actual native session write authorization');
 await remote('write_workspace_file',{sessionId:'forged',cwd:other,path:'notes.txt',content:'saved remotely\\n'});
 check(await remote('read_preview_file',{path:'notes.txt'})==='saved remotely\\n','remote save reaches the owning native filesystem');
 const artifactMessageId='delivery', path=other+'/delivery.md';
 await denied(remote('read_preview_file',{path}),'ordinary remote file browsing stays within the workspace');
 await denied(remote('read_preview_file',{path,artifactMessageId:'forged'}),'forged message cannot authorize an outside file');
 await denied(remote('read_preview_file',{path,artifactMessageId:'user'}),'user message cannot authorize an assistant delivery');
 await denied(remote('read_preview_file',{path:other+'/notes.txt',artifactMessageId}),'a delivered file does not authorize its neighbors');
 await denied(remote('read_preview_file',{path:other+'/redirect.md',artifactMessageId}),'a delivered symlink cannot grant access to its target');
 check(await remote('read_preview_file',{path,artifactMessageId})==='# 工作区外的远程交付\\n','preview reads a delivered Markdown file outside the workspace');
 const assets=await remote('list_session_artifacts',{artifactMessageId,paths:[path,other+'/notes.txt']});
 check(assets.length===1&&assets[0].path===path,'inventory lists declared outside files without accepting caller-supplied neighbors');
 const csv=await remote('read_preview_file',{path:other+'/delivery.csv',artifactMessageId});
 check(csv==='来源,工作区外\\n'.repeat(24000),'multiple pages reconstruct an outside delivery with UTF-8 intact');
 const binary=await remote('read_preview_asset',{path:other+'/delivery.csv',artifactMessageId});
 check(new TextDecoder().decode(Uint8Array.from(atob(binary.data),c=>c.charCodeAt(0)))===csv,'binary preview paging transfers the actual outside file bytes');
 check(await remote('portable_html',{path:other+'/delivery.html',artifactMessageId})==='<h1>工作区外的 HTML</h1>','external HTML is available to the preview renderer');
 const mobile=await request.dispatchRemote({type:'request',method:'get_message_artifact',args:{sessionId:'owner',messageId:artifactMessageId,path,format:'text'}});
 check(mobile.data==='# 工作区外的远程交付\\n','message artifact paging also reads the outside delivery');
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
