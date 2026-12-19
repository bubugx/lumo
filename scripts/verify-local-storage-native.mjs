// Real WKWebView binary IPC and durable saves, using an isolated synthetic history.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { build } from "vite";
import { historyMessages } from "./lib/history-messages.mjs";

const release = process.env.LUMO_STARTUP_RELEASE === "1";
const target = resolve(process.env.CARGO_TARGET_DIR || "apps/desktop/src-tauri/target");
const cycles = Number(process.env.LUMO_STORAGE_QA_CYCLES || 1);
assert(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 50);
const light = process.env.LUMO_STORAGE_QA_LIGHT === "1";
const sessionCount = light ? 4 : 64;
const count = light ? 6 : 40;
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
    // A multi-byte character may span HTTP chunks in large transcript checks.
    req.setEncoding("utf8");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.url === "/stream") {
      const saved = JSON.parse(await readFile(join(data, "workspace.json"), "utf8"));
      const [message] = historyMessages(data, [saved.sessions[0].messages[0]]);
      const expected = JSON.parse(raw);
      assert.equal(message.id, "0-0");
      assert.equal(expected.length, 553);
      assert.deepEqual(message.blocks, expected);
      res.end("ok");
    } else if (req.url === "/verify") {
      const { revision, expectedText } = JSON.parse(raw);
      const index = await readFile(join(data, "workspace.json"));
      const saved = JSON.parse(index);
      assert.equal(saved.version, 2);
      assert.equal(typeof saved._historyGeneration, "string");
      assert.equal(saved.schedules[0].prompt, "保存版本 " + revision);
      assert.equal(saved.sessions.length, sessionCount);
      const pages = new Set();
      for (const session of saved.sessions) {
        assert.equal(session.messages.length, count);
        for (const message of historyMessages(data, session.messages)) {
          assert.equal(message._history.length, 1);
          pages.add(message._history[0]);
          const edited = revision >= 3 && message.id === "0-0";
          assert.equal(message.blocks.length, 1);
          assert.equal(
            message.blocks[0].text,
            expectedText + message.id + (edited ? " 已编辑" : ""),
          );
        }
      }
      assert.equal(pages.size, sessionCount * count);
      res.end(JSON.stringify({ indexBytes: index.byteLength, uniquePages: pages.size }));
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
const post=async(path,value)=>{const r=await fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});if(!r.ok)throw Error(await r.text());if(path==="/verify")return r.json()};
document.getElementById('root').innerHTML='<main style="font:16px system-ui;padding:40px"><h1>本地保存性能与完整性验收</h1><p id="status">隔离数据 · 不执行 Agent</p></main>';
(async()=>{try{
const text=('中文 👩‍💻 synthetic history '+('local save history ').repeat(3000)).slice(0,41000),count=${count},sessionCount=${sessionCount};
const snapshot={version:1,hostEventCursor:0,hostSessionRevision:0,agents:[],profiles:[],roles:[],resources:[],plugins:[],workspaces:[],schedules:[{id:'schedule',name:'本地保存验收',enabled:false,prompt:''}],sessions:Array.from({length:sessionCount},(_,s)=>({id:'session-'+s,name:'隔离会话',messages:Array.from({length:count},(_,m)=>({id:s+'-'+m,role:'assistant',status:'completed',blocks:[{type:'text',text:text+s+'-'+m}]}))}))};
const jsonBytes=new TextEncoder().encode(JSON.stringify(snapshot)).byteLength,samples=[];
const ipc=[];
window.Worker=class extends Worker{
 constructor(...args){
  super(...args);
  this.addEventListener('message',({data})=>{
   if(data?.bytes instanceof ArrayBuffer)ipc.push(data.bytes.byteLength);
  });
 }
};
let ticks=0;const timer=setInterval(()=>ticks++,20);
for(let revision=0;revision<6;revision++){
 snapshot.schedules[0].prompt='保存版本 '+revision;
 if(revision===3)snapshot.sessions[0].messages[0].blocks=[{type:'text',text:text+'0-0 已编辑'}];
 const start=performance.now();
 await call('save_state',{snapshot});
 const saveMs=performance.now()-start;
 const disk=await post('/verify',{revision,expectedText:text});
 samples.push({revision,saveMs,ipcBytes:ipc.at(-1),...disk});await post('/progress',samples.at(-1));
 document.getElementById('status').textContent='已验证 '+(revision+1)+' 次完整落盘';
}
if(ipc.length!==6||!ipc.every(n=>n>0)||ipc[1]>=ipc[0])throw Error("unchanged history was not skipped: "+ipc.join(","));
let refused=false;try{await call('save_state',{snapshot:{...snapshot,hostEventCursor:1}})}catch{refused=true}
if(!refused)throw Error('invalid future cursor was saved');
await post('/verify',{revision:5,expectedText:text});
const readings=[];
let restored;
for(let i=0;i<${cycles};i++){
 for(const pagedHistory of (i%2?[true,false]:[false,true])){
  const before=performance.now();
  const loaded=await call('load_state',{pagedHistory});
  const elapsed=performance.now()-before;
  const pending=loaded.sessions.flatMap(s=>s.messages).filter(m=>Object.getOwnPropertyDescriptor(m,"blocks")?.get).length;
  if(pending!==(pagedHistory&&jsonBytes>8*1024*1024?count*sessionCount:0))throw Error('unexpected number of cold messages '+pending);
  const open=performance.now();
  if(loaded.sessions[0].messages[0].blocks[0].text!==text+'0-0 已编辑')throw Error('active message incorrect');
  readings.push({pagedHistory,elapsed,pending,openMs:performance.now()-open});
  restored=loaded;
 }
}
if(!readings.at(-1).pagedHistory)restored=await call('load_state',{pagedHistory:true});
const reloadMs=readings.at(-1).elapsed;
if('_historyBase' in restored)throw Error('receipt leaked into state');
if(restored.version!==1||restored.sessions.length!==sessionCount||restored.schedules[0].prompt!=='保存版本 5')throw Error('load_state did not restore the latest valid snapshot');
restored.schedules[0].prompt='保存版本 6';
const resumed=performance.now();
await call('save_state',{snapshot:restored});
const afterReloadMs=performance.now()-resumed,afterReloadBytes=ipc.at(-1);
if(afterReloadBytes>=ipc[0])throw Error('full history resent after reload');
await post('/verify',{revision:6,expectedText:text});
const unreadAfterSave=restored.sessions.flatMap(s=>s.messages).filter(m=>Object.getOwnPropertyDescriptor(m,"blocks")?.get).length;
if(jsonBytes>8*1024*1024&&unreadAfterSave<count*sessionCount-1) throw Error("metadata save expanded cold pages");
const materializeStarted=performance.now();
for(const session of restored.sessions){
 if(session.messages.length!==count)throw Error('missing messages after reload');
 for(const message of session.messages){
  const expected=text+message.id+(message.id==='0-0'?' 已编辑':'');
  if(message._history||message.blocks[0].text!==expected)throw Error('history mismatch on reload: '+message.id);
 }
}
const materializeMs=performance.now()-materializeStarted;
const stream=[];
if(${cycles}>1){
 const message=restored.sessions[0].messages[0];
 message.status='thinking';
 message.blocks=Array.from({length:512},(_,i)=>({type:'tool',text:text.slice(0,8192)+i}));
 for(let i=0;i<41;i++){
  message.blocks=[...message.blocks,{type:'text',text:'追加 '+i}];
  const start=performance.now();
  await call('save_state',{snapshot:restored});
  stream.push({saveMs:performance.now()-start,ipcBytes:ipc.at(-1)});
 }
 await post('/stream',message.blocks);
 const latest=await call('load_state',{pagedHistory:true});
 const actual=latest.sessions[0].messages[0].blocks;
 // Rust may serialize object fields in a different order. Block order and all fields matter.
 if(actual.length!==message.blocks.length||actual.some((block,i)=>
   Object.keys(block).length!==2 || block.type!==message.blocks[i].type || block.text!==message.blocks[i].text
 ))throw Error('stream append mismatch');
 if(stream.at(-1).ipcBytes>=stream[0].ipcBytes)throw Error('no stream reuse');
}
clearInterval(timer);await post('/done',{passed:true,release:${release},readings,stream,materializeMs,unreadAfterSave,reloadMs,afterReloadMs,afterReloadBytes,engine:'real Tauri / system WKWebView / production bridge and native storage',jsonBytes,messagesPerSave:sessionCount*count,ticks,samples,invalidCursorRejected:true,verifiedEveryMessageOnDisk:true,verifiedReload:true});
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
        ...(release ? [] : ["--debug"]),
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
  child = spawn(
    join(target, release ? "release" : "debug", process.platform === "win32" ? "lumo.exe" : "lumo"),
    [],
    { stdio: "inherit" },
  );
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
