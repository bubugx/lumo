// Real WKWebView binary IPC and durable saves, using an isolated synthetic history.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { build } from "vite";

const output = resolve(process.env.LUMO_STORAGE_QA_OUTPUT || "work/qa/local-storage");
const temp = await mkdtemp(join(process.env.LUMO_QA_TEMP || tmpdir(), "local-storage-"));
const site = join(temp, "site");
const identifier = "studio.lumo.qa.local-storage-" + Date.now();
const data = join(homedir(), ".lumo/instances", identifier);
await mkdir(output, { recursive: true });
let finish, child, timeout;
const done = new Promise((resolve) => (finish = resolve));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.url === "/verify") {
      const { revision, expectedText, count } = JSON.parse(raw);
      const saved = JSON.parse(await readFile(join(data, "workspace.json"), "utf8"));
      assert.equal(saved.schedules[0].prompt, "保存版本 " + revision);
      assert.equal(saved.sessions.length, 64);
      for (const session of saved.sessions) {
        assert.equal(session.messages.length, count);
        for (const message of session.messages) assert.equal(message.blocks[0].text, expectedText);
      }
      res.end("ok");
    } else {
      res.end("ok");
      if (req.url === "/done") finish(JSON.parse(raw));
      else console.log(raw);
    }
  } catch (error) {
    res.writeHead(500).end(String(error));
    finish({ passed: false, error: String(error) });
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `
import{call}from'./lib/bridge';
const post=async(path,value)=>{const r=await fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});if(!r.ok)throw Error(await r.text())};
document.getElementById('root').innerHTML='<main style="font:16px system-ui;padding:40px"><h1>本地保存性能与完整性验收</h1><p id="status">隔离数据 · 不执行 Agent</p></main>';
(async()=>{try{
const text=('中文 👩‍💻 synthetic history '+('local save history ').repeat(3000)).slice(0,41000),count=32;
const snapshot={version:1,hostEventCursor:0,hostSessionRevision:0,agents:[],profiles:[],roles:[],resources:[],plugins:[],workspaces:[],schedules:[{id:'schedule',name:'本地保存验收',enabled:false,prompt:''}],sessions:Array.from({length:64},(_,s)=>({id:'session-'+s,name:'隔离会话',messages:Array.from({length:count},(_,m)=>({id:s+'-'+m,role:'assistant',status:'completed',blocks:[{type:'text',text}]}))}))};
const jsonBytes=new TextEncoder().encode(JSON.stringify(snapshot)).byteLength,samples=[];
let ticks=0;const timer=setInterval(()=>ticks++,20);
for(let revision=0;revision<6;revision++){
 snapshot.schedules[0].prompt='保存版本 '+revision;
 const start=performance.now();
 await call('save_state',{snapshot});
 const saveMs=performance.now()-start;
 await post('/verify',{revision,expectedText:text,count});
 samples.push({revision,saveMs});await post('/progress',samples.at(-1));
 document.getElementById('status').textContent='已验证 '+(revision+1)+' 次完整落盘';
}
let refused=false;try{await call('save_state',{snapshot:{...snapshot,hostEventCursor:1}})}catch{refused=true}
if(!refused)throw Error('invalid future cursor was saved');
await post('/verify',{revision:5,expectedText:text,count});
clearInterval(timer);await post('/done',{passed:true,engine:'real Tauri / system WKWebView / production bridge and native storage',jsonBytes,messagesPerSave:64*count,ticks,samples,invalidCursorRejected:true,verifiedEveryMessageOnDisk:true});
}catch(error){await post('/done',{passed:false,error:String(error),stack:error.stack})}})();
`;
let result;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: site, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "storage-native-fixture",
        enforce: "pre",
        transform(_code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(temp, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: site },
      bundle: { active: false },
      app: {
        windows: [{ label: "main", title: "Lumo Local Storage QA", width: 1100, height: 760 }],
      },
    }),
  );
  await new Promise((resolveBuild, reject) => {
    const building = spawn(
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
    building.on("error", reject);
    building.on("exit", (code) =>
      code === 0 ? resolveBuild() : reject(Error("Native build failed " + code)),
    );
  });
  child = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], { stdio: "inherit" });
  child.on("exit", (code) => {
    if (code) finish({ passed: false, error: "Native process exited " + code });
  });
  result = await Promise.race([
    done,
    new Promise(
      (_, reject) => (timeout = setTimeout(() => reject(Error("Native save timeout")), 180_000)),
    ),
  ]);
  assert(result.passed, JSON.stringify(result));
  const times = result.samples.map((s) => s.saveMs).sort((a, b) => a - b);
  result.save = { medianMs: (times[2] + times[3]) / 2, minMs: times[0], maxMs: times[5] };
  result.phases = [];
  for (const file of await readdir(join(data, "logs"))) {
    if (!file.endsWith(".jsonl")) continue;
    for (const line of (await readFile(join(data, "logs", file), "utf8")).trim().split("\n")) {
      const value = JSON.parse(line);
      if (value.operation?.startsWith("snapshot_save")) result.phases.push(value);
    }
  }
  console.log(JSON.stringify(result));
} catch (error) {
  result = { ...result, passed: false, error: String(error) };
  throw error;
} finally {
  clearTimeout(timeout);
  child?.kill();
  server.close();
  await writeFile(join(output, "native-storage.json"), JSON.stringify(result, null, 2));
  if (result?.passed) await rm(data, { recursive: true, force: true });
}
