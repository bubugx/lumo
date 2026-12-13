import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const identifier = "studio.lumo.qa.session-publication";
const root = join(homedir(), ".lumo/instances", identifier);
const output = resolve("work/deploy/session-publication-native");
await rm(root, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const nativeRoot = resolve("apps/desktop/src-tauri");
const artifacts = execFileSync("cargo", ["test", "--lib", "--no-run", "--message-format=json"], {
  cwd: nativeRoot,
  encoding: "utf8",
  maxBuffer: 8 * 1024 * 1024,
});
const testBinary = artifacts
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
  .findLast(
    (row) => row.reason === "compiler-artifact" && row.profile.test && row.executable,
  )?.executable;
assert.ok(testBinary, "missing current Rust test executable");
const seed = (stage) =>
  execFileSync(
    testBinary,
    ["--exact", "host_sessions::tests::native_publication_fixture", "--ignored", "--nocapture"],
    { env: { ...process.env, LUMO_SESSION_NATIVE_STAGE: stage }, encoding: "utf8" },
  );
seed("seed");
const stale = JSON.parse(await readFile(join(root, "workspace.json"), "utf8"));
assert.equal(stale.hostSessionRevision, 0);
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of request) body += chunk;
  if (request.url === "/next") {
    try {
      seed("next");
      response.end("ok");
    } catch (error) {
      response.statusCode = 500;
      response.end(String(error));
    }
    return;
  }
  response.end("ok");
  if (request.url === "/result") finish(JSON.parse(body));
  else console.log("PROGRESS", body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const source = `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {App} from './App'; import {useHub} from './lib/store';
import {initial} from './lib/hub-defaults'; import {call} from './lib/bridge';
import {projectHostSessions} from './lib/host-sessions'; import {createHostStream} from './lib/host-stream';
import {initializeTheme} from './lib/theme';
import './styles.less'; import './theme.less'; import './pet.less'; import './onboarding.less'; import './quick-starts.less';
localStorage.setItem('lumo.telemetry','false'); initializeTheme();
const state=()=>useHub.getState(),wait=ms=>new Promise(done=>setTimeout(done,ms));
const check=(value,message)=>{if(!value)throw Error(message)};
const post=(path,value)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});
const until=async(fn,label)=>{for(let n=0;n<300;n++){if(fn())return;await wait(30);}throw Error('等待超时：'+label)};
(async()=>{let stream;try{
 const loaded=await call('load_state');
 check(loaded.hostSessionRevision===1&&loaded.hostEventCursor===4,'数据库提交后的恢复版本丢失');
 check(loaded.sessions.length===3&&loaded.sessions[0].nativeIds.codex===undefined,'新会话或原生失效状态丢失');
 check(loaded.sessions[0].messages[0].blocks[0].text==='原始历史','原始历史丢失');
 useHub.setState({...initial,...loaded,agents:initial.agents,ready:true,init:async()=>{},petEnabled:false,tool:null});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>document.querySelector('.chat-open[title="恢复会话"]'),'恢复会话进入真实侧边栏');
 const obsolete={...${JSON.stringify(stale)},hostEventCursor:4};
 let rejected=false;try{await call('save_state',{snapshot:obsolete});}catch(error){rejected=String(error).includes('会话列表尚未同步');}
 check(rejected,'相同事件游标的旧界面覆盖了宿主发布');
 await state().save();
 let cursor=state().hostEventCursor;
 const errors=[];
 stream=createHostStream({cursor:()=>state().hostEventCursor,replay:cursor=>call('host_event_replay',{cursor,limit:100}),
   apply:event=>{if(event.kind==='session.changed')state().update(projectHostSessions(state(),event));else state().update({hostEventCursor:event.sequence});},
   error:error=>errors.push(String(error))});
 check((await post('/next',{})).ok,'独立宿主事务未发布第二个会话');
 await stream.sync();
 check(errors.length===0,errors.join(';'));
 check(state().hostEventCursor===5&&state().hostSessionRevision===2,'实时回放未原子更新版本和游标');
 check(state().sessions.length===4,'断线回放丢失新会话');
 check(state().sessions.find(s=>s.id==='restored').nativeContextInvalidated.commandId==='live-publish','已有会话原生上下文未失效');
 check(state().activeSession==='source','宿主发布抢走当前会话');
 await until(()=>document.querySelector('.chat-open[title="实时发布会话"]'),'实时回放进入侧边栏');
 document.querySelector('.chat-open[title="实时发布会话"]').click();
 await until(()=>state().activeSession==='live-restored','新会话可正常切换');
 state().update({sessions:state().sessions.map(s=>s.id==='live-restored'?{...s,name:'用户修改名称'}:s)});
 await state().save();
 check((await call('load_state')).sessions.some(s=>s.name==='用户修改名称'),'后续重命名未保存');
 state().update({activeSession:'source',sessions:state().sessions.filter(s=>s.id!=='live-restored')});
 await state().save();
 await stream.sync();
 check(!state().sessions.some(s=>s.id==='live-restored'),'回放重新创建了已删除会话');
 await call('host_event_compact',{keepEvents:0});
 const recovery=await call('host_event_snapshot');
 check(!recovery.snapshot.sessions.some(s=>s.id==='live-restored'),'压缩快照重新创建已删除会话');
 check(recovery.snapshot.hostSessionRevision===2&&recovery.cursor===5,'压缩丢失会话变更版本');
 stream.stop();await post('/result',{passed:true,engine:'actual macOS WebKit App / SQLite / IPC',committedPublicationRecovery:true,equalCursorStaleSaveRejected:true,orderedLiveReplay:true,atomicVersionCursor:true,sourceHistoryPreserved:true,sourceNativeInvalidation:true,navigationPreserved:true,newSessionSelectable:true,renamePersisted:true,deletionNotResurrected:true,compactedRecovery:true,fixtureOnly:true});
}catch(error){stream?.stop();await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-4000)});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "session-publication-native-entry",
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
        windows: [{ label: "main", title: "Lumo 会话持久发布验收", width: 1180, height: 820 }],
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
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], { stdio: "inherit" });
  let timeout;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) =>
        (timeout = setTimeout(() => reject(Error("native publication timeout")), 60000)),
    ),
  ]).finally(() => clearTimeout(timeout));
  await writeFile(
    "work/agent-install-research/session-publication-native-result.json",
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
}
