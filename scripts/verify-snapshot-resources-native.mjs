import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/deploy/snapshot-resources-native");
const identifier = "studio.lumo.qa.snapshot." + Date.now();
const stateRoot = join(homedir(), ".lumo/instances", identifier);
const temp = await mkdtemp(join(tmpdir(), "lumo-snapshot-resources-"));
const project = join(temp, "project");
await mkdir(project);
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  res.end("{}");
  if (req.url === "/result") finish(JSON.parse(body));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const source = `
import{call}from'./lib/bridge';import{initial}from'./lib/hub-defaults';
localStorage.setItem('lumo.telemetry','false');
const check=(v,m)=>{if(!v)throw Error(m)};
(async()=>{try{
 const root=await call('library_directory');
 const snapshot={...initial,workspaces:[{id:'qa',name:'QA',path:${JSON.stringify(project)}}],sessions:[{id:'qa-session',name:'binary history',workspaceId:'qa',agentId:'codex',profileId:'',mode:'single',roleIds:[],status:'idle',nativeIds:{},created:1,messages:[{id:'unicode',role:'user',name:'你',time:1,blocks:[{id:'body',type:'text',text:'完整中文历史 👩‍💻'.repeat(150000)}]}]}],activeWorkspace:'qa',activeSession:'qa-session'};
 let frames=0,active=true;const frame=()=>{frames++;if(active)requestAnimationFrame(frame);};requestAnimationFrame(frame);
 await call('save_state',{snapshot});active=false;
 const loaded=await call('load_state');
 check(loaded.sessions[0].messages[0].blocks[0].text===snapshot.sessions[0].messages[0].blocks[0].text,'binary save lost history');
 check(loaded.hostEventCursor===snapshot.hostEventCursor,'binary save changed recovery cursor');
 await call('create_resource',{kind:'skill',name:'native-remove-skill',content:'---\\nname: native-remove-skill\\ndescription: test\\n---\\nKeep complete skill package'});
 const resource=(await call('scan_resources',{cwd:root})).find(r=>r.name==='native-remove-skill');check(resource,'created skill not discovered');
 const moved=await call('remove_resource',{cwd:root,path:resource.path});
 check(!(await call('scan_resources',{cwd:root})).some(r=>r.id===resource.id),'removed skill reappeared');
 const recovered=await call('read_workspace_file',{cwd:root,path:moved+'/SKILL.md'});check(String(recovered).includes('Keep complete skill package'),'recycle copy missing');
 let refused=false;try{await call('remove_resource',{cwd:'/',path:resource.path});}catch{refused=true;}check(refused,'unregistered root accepted');
 await fetch(${JSON.stringify(endpoint)}+'/result',{method:'POST',body:JSON.stringify({passed:true,engine:'actual macOS WebKit and native binary IPC',binarySaveUnicode:true,recoveryCursor:true,resourceRemoval:true,recoverableSkill:true,unregisteredRootRefused:true,framesDuringSave:frames})});
}catch(error){await fetch(${JSON.stringify(endpoint)}+'/result',{method:'POST',body:JSON.stringify({passed:false,error:String(error),stack:String(error.stack)})});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "snapshot-native-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [{ label: "main", title: "Lumo 状态与资源原生验证", width: 820, height: 600 }],
      },
    }),
  );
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
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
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
    result,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("native snapshot timeout")), 60000)),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    "work/deploy/snapshot-resources-native-result.json",
    JSON.stringify(report, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
  await rm(stateRoot, { recursive: true, force: true });
}
