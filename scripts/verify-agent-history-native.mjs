import { build } from "vite";
import { buildSync } from "esbuild";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as zlib from "node:zlib";
import assert from "node:assert/strict";

const temp = await mkdtemp(join(tmpdir(), "lumo-agent-history-"));
const project = join(temp, "project");
const output = resolve("work/deploy/agent-history-native");
const identifier = "studio.lumo.qa.agent-history-" + Date.now();
const dataRoot = join(homedir(), ".lumo/instances", identifier);
const defaults = buildSync({
  entryPoints: [resolve("apps/desktop/src/lib/hub-defaults.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { AGENTS: sourceAgents } = await import(
  "data:text/javascript;base64," + Buffer.from(defaults.outputFiles[0].text).toString("base64")
);
const peer = resolve("apps/desktop/tests/fixtures/history-peer.mjs");
const log = join(temp, "peer.jsonl");
await mkdir(project);
await mkdir(output, { recursive: true });
const directories = {};
const originals = new Map();
const user = { role: "user", content: "历史问题" };
const assistant = { role: "assistant", content: "历史回答" };
const codexResponse = (payload) => ({ type: "response_item", payload });
for (const { id } of sourceAgents) {
  const dir = join(temp, id, "sessions");
  await mkdir(dir, { recursive: true });
  directories[id] = dir;
  let rows;
  if (id === "codex")
    rows = [
      { type: "session_meta", payload: { id: "old-codex", cwd: project } },
      { type: "event_msg", payload: { type: "task_started", turn_id: "turn-1" } },
      codexResponse({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: user.content }],
      }),
      { type: "event_msg", payload: { type: "user_message", message: user.content } },
      codexResponse({
        type: "message",
        role: "assistant",
        phase: "commentary",
        content: [{ type: "output_text", text: "我会先检查文件。" }],
      }),
      codexResponse({
        type: "reasoning",
        summary: [{ type: "summary_text", text: "检查文件状态。" }],
        encrypted_content: "fixture-encrypted-content",
      }),
      codexResponse({
        type: "function_call",
        name: "exec_command",
        call_id: "command-1",
        arguments: JSON.stringify({ cmd: "cat fixture.txt" }),
      }),
      codexResponse({
        type: "custom_tool_call",
        name: "apply_patch",
        call_id: "patch-1",
        input: "*** Begin Patch\n*** Add File: fixture.txt\n+history fixture\n*** End Patch",
      }),
      codexResponse({
        type: "custom_tool_call",
        name: "exec",
        call_id: "batch-1",
        input: "run a command batch",
      }),
      codexResponse({
        type: "custom_tool_call_output",
        call_id: "patch-1",
        output: [{ type: "input_text", text: "已写入样本文件。" }],
      }),
      codexResponse({
        type: "custom_tool_call_output",
        call_id: "batch-1",
        output: [
          { type: "input_text", text: "批量执行结果" },
          {
            type: "input_text",
            text: JSON.stringify({
              chunk_id: "fixture-batch",
              wall_time_seconds: 0.1,
              exit_code: 1,
              output: "批量命令失败。",
            }),
          },
        ],
      }),
      codexResponse({
        type: "function_call_output",
        call_id: "command-1",
        output:
          "Chunk ID: fixture\nWall time: 0.0001 seconds\nProcess exited with code 2\nFinal output:\n无法读取样本文件。",
      }),
      codexResponse({
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text: assistant.content }],
      }),
      { type: "event_msg", payload: { type: "agent_message", message: assistant.content } },
      {
        type: "event_msg",
        payload: {
          type: "task_complete",
          turn_id: "turn-1",
          last_agent_message: assistant.content,
        },
      },
    ];
  else if (["pi", "omp"].includes(id))
    rows = [
      { type: "session", version: 3, id: "old-" + id, cwd: project },
      { type: "message", id: "u", parentId: null, message: user },
      { type: "message", id: "a", parentId: "u", message: assistant },
    ];
  else if (["claude", "codebuddy", "openclaude"].includes(id))
    rows = [
      { type: "user", uuid: "u", parentUuid: null, cwd: project, message: user },
      { type: "assistant", uuid: "a", parentUuid: "u", message: assistant },
    ];
  else if (id === "qwen")
    rows = [
      { type: "user", cwd: project, message: { role: "user", parts: [{ text: "历史问题" }] } },
      { type: "assistant", message: { role: "model", parts: [{ text: "历史回答" }] } },
    ];
  else rows = [{ cwd: project, ...user }, assistant];
  if (id === "dsh") {
    const rows = [
      {
        type: "session",
        version: 4,
        id: "old-dsh",
        cwd: project,
        createdAt: 1797292800000,
        isSeeded: false,
        delegationDepth: 0,
      },
      { type: "user/message", seq: 0, data: user },
      { type: "assistant/message", seq: 1, data: { message: assistant } },
    ];
    const raw = Buffer.from(rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    const compressed = typeof zlib.zstdCompressSync === "function";
    const file = join(dir, compressed ? "session.v4.jsonl.zstd" : "session.v4.jsonl");
    await writeFile(file, compressed ? zlib.zstdCompressSync(raw) : raw);
    originals.set(file, await readFile(file));
  } else if (["opencode", "hermes"].includes(id)) {
    const file = join(dir, "state.db");
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TABLE sessions(id TEXT,title TEXT,cwd TEXT); CREATE TABLE messages(id INTEGER,session_id TEXT,role TEXT,content TEXT,timestamp INTEGER)",
    );
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(id, "历史任务 · " + id, project);
    db.prepare("INSERT INTO messages VALUES(?,?,?,?,?)").run(
      1,
      id,
      "user",
      "历史问题",
      1797292800000,
    );
    db.prepare("INSERT INTO messages VALUES(?,?,?,?,?)").run(
      2,
      id,
      "assistant",
      "历史回答",
      1797292800001,
    );
    db.close();
    originals.set(file, await readFile(file));
  } else if (["gemini", "cline"].includes(id)) {
    const file = join(dir, "session.json");
    const value =
      id === "gemini"
        ? {
            sessionId: "old-gemini",
            directories: [project],
            messages: [
              { type: "user", content: "历史问题" },
              { type: "gemini", content: "历史回答" },
            ],
          }
        : [user, assistant];
    await writeFile(file, JSON.stringify(value));
    originals.set(file, await readFile(file));
  } else {
    const file = join(dir, "session.jsonl");
    await writeFile(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    originals.set(file, await readFile(file));
  }
}

let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of request) body += chunk;
  response.end("ok");
  if (request.url === "/result") finish(JSON.parse(body));
  else console.log("PROGRESS", body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{AgentImport}from'./components/AgentImport';import{MessageHistory}from'./components/MessageHistory';import{useHub,syncHostProjection}from'./lib/store';import{AGENTS,initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./onboarding.less';import'./management-catalog.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const post=(path,value)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});
const wait=ms=>new Promise(r=>setTimeout(r,ms));const check=(v,label)=>{if(!v)throw Error(label)};
const until=async(fn,label)=>{for(let i=0;i<600;i++){if(await fn())return;await wait(50);}throw Error('等待超时：'+label)};
const directories=${JSON.stringify(directories)};const project=${JSON.stringify(project)};
const agents=AGENTS.map(a=>({...a,command:${JSON.stringify(process.execPath)},args:[${JSON.stringify(peer)}],env:{LUMO_HISTORY_PROJECT:project,LUMO_HISTORY_LOG:${JSON.stringify(log)},...(a.id==='codex'?{CODEX_HOME:${JSON.stringify(join(temp, "codex"))}}:{})}}));
(async()=>{try{
 await call('save_state',{snapshot:{...initial,version:1,sessions:[],agents,roles:[],plugins:[],profiles:[],workspaces:[{id:'project',name:'迁移验收项目',path:project}],resources:[],petEnabled:false,hostEventCursor:0,hostSessionRevision:0}});
 await useHub.getState().init();useHub.getState().update({agents,detections:agents.map(a=>({id:a.id,installed:a.id==='codex'})),petEnabled:false});
 createRoot(document.getElementById('root')).render(<main className="management-catalog" style={{maxWidth:1000,margin:'30px auto',padding:24}}><h1>从 Agent 导入</h1><p>导入已有的配置和历史会话，在 Lumo 中继续任务。</p><AgentImport/></main>);
 await until(()=>[...document.querySelectorAll('button')].some(e=>e.textContent==='历史会话'),'历史入口');
 [...document.querySelectorAll('button')].find(e=>e.textContent==='历史会话').click();
 await until(()=>document.querySelector('[aria-label="选择会话：历史问题"]'),'Codex 会话预览');
 const openPicker=async(label)=>{document.querySelector('[aria-label="'+label+'"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:1,pointerType:'mouse',isPrimary:true}));await until(()=>document.querySelector('[role="option"]'),label+' 选项');};
 const closePicker=async()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await until(()=>!document.querySelector('[role="option"]'),'关闭选择器');};
 await openPicker('历史来源 Agent');
 const installedOptions=[...document.querySelectorAll('[role="option"]')];
 check(installedOptions.length===1&&installedOptions[0].textContent.trim()==='Codex','来源菜单显示了未安装的 Agent');
 await closePicker();
 await openPicker('导入到项目');
 check([...document.querySelectorAll('[role="option"]')].some(e=>e.textContent.includes('导入到项目：迁移验收项目')&&e.textContent.includes(project)),'项目选项缺少用途或目录说明');
 await closePicker();
 useHub.getState().update({detections:agents.map(a=>({id:a.id,installed:false}))});
 await until(()=>document.querySelector('[aria-label="历史来源 Agent"]')?.disabled&&!document.querySelector('[aria-label="选择会话：历史问题"]'),'无已安装 Agent 时清空历史');
 check([...document.querySelectorAll('button')].find(e=>e.textContent.includes('导入历史会话'))?.disabled,'无已安装 Agent 时仍能导入');
 useHub.getState().update({detections:agents.map(a=>({id:a.id,installed:a.id==='codex'}))});
 await until(()=>document.querySelector('[aria-label="选择会话：历史问题"]'),'恢复已安装 Agent 后重新扫描');
 document.querySelector('[aria-label="选择会话：历史问题"]').click();
 await until(()=>[...document.querySelectorAll('button')].some(e=>e.textContent.includes('导入 1 个会话')),'选择会话');
 [...document.querySelectorAll('button')].find(e=>e.textContent.includes('导入 1 个会话')).click();
 await until(()=>document.querySelector('.import-result')?.textContent.includes('已导入 1 个会话'),'原生界面导入');
 check(useHub.getState().sessions.length===1,'UI 导入未进入会话列表');
 const codexConversation = useHub.getState().sessions[0];
 const codexSession = codexConversation.id;
 const historyHost = document.createElement('div');
 document.body.append(historyHost);
 const historyRoot = createRoot(historyHost);
 historyRoot.render(
   <main className="conversation-scroll"><MessageHistory session={codexConversation} onReference={() => {}} /></main>,
 );
 await until(() => historyHost.querySelector('article.message.assistant .process-toggle'), 'Codex 历史会话执行过程');
 const replies = historyHost.querySelectorAll('article.message.assistant');
 check(replies.length === 1, 'Codex 同轮工具操作被显示为多条回复');
 const reply = replies[0];
 const traces = reply.querySelectorAll('.process-toggle');
 check(traces.length === 1 && traces[0].textContent.includes('3 项操作'), 'Codex 工具调用与结果被重复计数');
 check(reply.textContent.includes('我会先检查文件。'), 'Codex 阶段性说明未显示');
 check((reply.textContent.match(/历史回答/g) || []).length === 1, 'Codex 最终回答缺失或重复');
 traces[0].click();
 await until(() => reply.querySelectorAll('details.execution-item').length === 4, 'Codex 执行过程展开');
 const items = Array.from(reply.querySelectorAll('details.execution-item'));
 const [reasoning, command, patch, batch] = items;
 check(
   items.map(item => item.querySelector('.execution-item-label').textContent).join(',') === '思考摘要,运行命令,修改文件,exec',
   'Codex 工具名称或执行顺序错误',
 );
 check(command.querySelector('.execution-item-state')?.textContent === '失败', 'Codex 命令失败状态缺失');
 check(!patch.querySelector('.execution-item-state'), 'Codex 自定义工具错误标记为失败');
 for (const item of items) item.querySelector('summary').click();
 await until(() => items.every(item => item.querySelector('.execution-output')), 'Codex 工具详情展开');
 check(reasoning.textContent.includes('检查文件状态。'), 'Codex 公开推理摘要未显示');
 check(!reasoning.textContent.includes('fixture-encrypted-content'), 'Codex 渲染了加密推理记录');
 check(command.textContent.includes('cat fixture.txt') && command.textContent.includes('无法读取样本文件。'), 'Codex 命令与结果未配对');
 check(patch.textContent.includes('*** Add File: fixture.txt') && patch.textContent.includes('已写入样本文件。'), 'Codex 自定义工具与结果未配对');
 check(batch.querySelector('.execution-item-state')?.textContent === '失败' && batch.textContent.includes('批量命令失败。'), 'Codex 批量命令结果或状态缺失');
 historyRoot.unmount();
 historyHost.remove();
 const rows=[];
 for(const agent of agents){
   const preview=await call('preview_agent_history',{agent,directory:directories[agent.id]});
   check(preview.items.length===1,agent.id+' 来源数量错误：'+JSON.stringify(preview));
   const imported=await call('import_agent_history',{agent,directory:directories[agent.id],ids:[preview.items[0].id],workspaceId:'project'});
   check(!imported.errors.length,agent.id+' 导入失败：'+JSON.stringify(imported));
   const again=await call('import_agent_history',{agent,directory:directories[agent.id],ids:[preview.items[0].id],workspaceId:'project'});
   check(again.imported.length===0&&again.skipped===1,agent.id+' 重复导入没有去重');
   await syncHostProjection();
   const session=useHub.getState().sessions.find(s=>s.historyImport?.key===preview.items[0].id);
   check(session?.messages.length===2&&Object.keys(session.nativeIds).length===0,agent.id+' 会话内容错误');
   check(session.status==='idle'&&!session.queuedMessages?.length,agent.id+' 导入启动了任务');
   rows.push({agent:agent.id,messages:session.messages.length,deduplicated:true});
 }
 await post('/progress',{message:agents.length+' 个 Agent 的文件/数据库来源、原生 IPC 导入、持久化与去重通过'});
 const messageIds=useHub.getState().sessions.flatMap(s=>s.messages.map(m=>m.id));check(new Set(messageIds).size===messageIds.length,'导入消息标识跨会话重复');
 for(const protocol of ['acp','codex','zcode']){
   const agent={...agents[0],id:'history-protocol-'+protocol,protocol,env:{...agents[0].env,CODEX_HOME:${JSON.stringify(join(temp, "empty-codex"))}}};
   const preview=await call('preview_agent_history',{agent,directory:null});
   check(preview.items.length===1,protocol+' 协议列表读取失败：'+JSON.stringify(preview));
   const value=await call('import_agent_history',{agent,directory:null,ids:[preview.items[0].id],workspaceId:'project'});
   check(value.imported.length===1&&!value.errors.length,protocol+' 协议导入失败：'+JSON.stringify(value));
   await syncHostProjection();
 }
 const active=useHub.getState().sessions.find(s=>s.id===codexSession);check(active,'导入会话丢失');
 useHub.getState().update({activeSession:codexSession,activeWorkspace:'project',detections:agents.map(a=>({id:a.id,installed:true})),sessions:useHub.getState().sessions.map(s=>s.id===codexSession?{...s,workspaceId:'project',directory:project}:s)});
 await useHub.getState().send('继续导入的任务');
 const continued=useHub.getState().sessions.find(s=>s.id===codexSession);
 check(continued.messages.some(m=>m.role==='assistant'&&m.blocks.some(b=>b.text.includes('已读取导入的上下文，并继续任务。'))),'导入后继续任务未成功：'+JSON.stringify(continued.messages));
 await syncHostProjection();const saved=await call('load_state');
 check(saved.sessions.length===agents.length+3,'保存的导入会话数量错误：'+saved.sessions.length);
 const savedCodex = saved.sessions.find(s => s.id === codexSession);
 check(savedCodex.messages.length >= 4, '继续后的任务未保存');
 const importedReply = savedCodex.messages[1];
 const savedTools = importedReply.blocks.filter(block => block.type === 'tool');
 check(importedReply.role === 'assistant' && savedTools.length === 3, 'Codex 工具操作未按轮次保存');
 check(savedTools.map(block => block.status).join(',') === 'failed,completed,failed', 'Codex 工具结果状态未保存');
 await post('/result',{passed:true,engine:'actual macOS WebKit/native IPC/SQLite',agents:rows,protocols:['acp','codex','zcode'],installedAgentPickerOnly:true,emptyInstalledStateClearsHistory:true,projectLabelsExplainDestination:true,codexHistoryTurnRendered:true,continuedWithImportedContext:true,persisted:true,noNativeBinding:true,fixtureOnly:true});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack),body:document.body.innerText.slice(-5000)});}})();`;

let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "agent-history-native-entry",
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
        windows: [{ label: "main", title: "Lumo 历史会话导入验收", width: 1180, height: 900 }],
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
      {
        cwd: resolve("apps/desktop"),
        stdio: "inherit",
        env: { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" },
      },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done() : reject(Error("native build failed " + code)),
    );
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
      (_, reject) => (timer = setTimeout(() => reject(Error("native history timeout")), 180000)),
    ),
  ]).finally(() => clearTimeout(timer));
  for (const [file, bytes] of originals)
    assert.deepEqual(await readFile(file), bytes, "source transcript was changed: " + file);
  const methods = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).method);
  console.log("REPORT", report);
  assert.ok(
    methods.filter((m) => ["turn/start", "session/prompt"].includes(m)).length <= 1,
    "import dispatched extra tasks",
  );
  const final = {
    ...report,
    checkedAt: new Date().toISOString(),
    sourceFilesUnchanged: true,
    sourceDigest: createHash("sha256")
      .update([...originals.values()].map((b) => b.toString()).join("\0"))
      .digest("hex"),
  };
  await writeFile(resolve("work/agent-history-native-result.json"), JSON.stringify(final, null, 2));
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", final);
  if (process.env.LUMO_QA_HISTORY_VISUAL === "1") {
    console.log("VISUAL_READY");
    await new Promise((done) => process.once("SIGINT", done));
  }
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
  if (process.env.LUMO_QA_HISTORY_VISUAL !== "1")
    await rm(dataRoot, { recursive: true, force: true });
}
