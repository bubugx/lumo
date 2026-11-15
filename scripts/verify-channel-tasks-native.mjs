import { build } from "vite";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { spawn } from "node:child_process";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
// Isolated native app + real OneBot WebSocket/HTTP. Only Agent generation is a fixture.
const output = resolve("work/channel-tasks-2026-11-15/native");
await mkdir(output, { recursive: true });
const replies = [];
const sockets = new Set();
let finish;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/result") {
    res.end("ok");
    finish(JSON.parse(body));
    return;
  }
  if (req.url === "/emit") {
    const events = JSON.parse(body);
    for (const event of events)
      for (const socket of sockets) socket.send(JSON.stringify(event));
    res.end("ok");
    return;
  }
  const payload = JSON.parse(body);
  replies.push({
    path: req.url,
    auth: req.headers.authorization,
    body: payload,
  });
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      status: "ok",
      retcode: 0,
      data: { message_id: replies.length },
    }),
  );
});
const ws = new WebSocketServer({ server, path: "/events" });
ws.on("connection", (socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{call}from'./lib/bridge';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{pollChannelTasks}from'./lib/channel-tasks';import{NotificationSettings}from'./components/NotificationSettings';import'./styles.css';import'./theme.css';
const endpoint=${JSON.stringify(endpoint)};const checks=[];let timer;const check=(v,m)=>{if(!v)throw Error(m);checks.push(m)};const wait=async(fn)=>{for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('condition timeout');};const emit=async(events)=>fetch(endpoint+'/emit',{method:'POST',body:JSON.stringify(events)});const event=(id,text,user=123)=>({post_type:'message',message_type:'private',self_id:999,user_id:user,message_id:id,time:Math.floor(Date.now()/1000),message:[{type:'text',data:{text}}]});
(async()=>{try{
let dispatches=0;useHub.setState({...initial,sessions:[],workspaces:[{id:'qa-workspace',name:'隔离验收',path:${JSON.stringify(output)}}],detections:[{id:'codex',installed:true}],notify:()=>{},send:async(text,files,options)=>{dispatches++;useHub.getState().update({sessions:useHub.getState().sessions.map(s=>s.id===options.sessionId?{...s,status:'completed',messages:[...s.messages,{id:crypto.randomUUID(),role:'user',name:'用户',time:Date.now(),blocks:[{id:'u',type:'text',text}]},{id:crypto.randomUUID(),role:'assistant',name:'QA Agent',time:Date.now(),status:'completed',finishedAt:Date.now(),blocks:[{id:'text',type:'text',text:'QA 执行结果：'+text}]}]}:s)});}});
const channel=await call('notification_channel_save',{channel:{id:'qa-onebot',name:'OneBot 双向链路验收',kind:'qq-onebot',enabled:true,configuredSecrets:[],config:{endpoint,receiveUrl:endpoint.replace('http:','ws:')+'/events',token:'fixture-control-token',targetId:'123',targetType:'user',controlEnabled:'true',controlAgentId:'codex',controlWorkspaceId:'qa-workspace',controlPermissionMode:'ask',allowedSenders:'123'}}});
check(!JSON.stringify(channel).includes('fixture-control-token'),'native settings redact control credentials');await useHub.getState().save();timer=setInterval(()=>void pollChannelTasks(),200);
await wait(async()=> (await call('notification_control_status')).some(s=>s.channelId===channel.id&&s.state==='connected'));
checks.push('native worker connects to actual OneBot WebSocket');
await emit([event(1,'unauthorized',987),event(2,'生成报告'),event(2,'生成报告')]);
await wait(()=>useHub.getState().sessions[0]?.channelTask?.resultReceipt?.status==='sent');
check(dispatches===1&&useHub.getState().sessions.length===1,'unauthorized and duplicate inbound events never dispatch another Agent task');
const id=useHub.getState().sessions[0].id;await emit([event(3,'/status '+id),event(4,'/result '+id)]);await new Promise(r=>setTimeout(r,700));
await emit([event(5,'/reply '+id+' 增加图表')]);await wait(()=>useHub.getState().sessions[0]?.channelTask?.inboxId!==undefined&&dispatches===2&&useHub.getState().sessions[0]?.channelTask?.resultReceipt?.status==='sent');
check(useHub.getState().sessions.length===1,'remote follow-up continues the same durable session');
await emit([event(6,'/stop '+id)]);await new Promise(r=>setTimeout(r,700));
const state=await call('load_state');check(state.sessions[0].channelTask.inboxId===useHub.getState().sessions[0].channelTask.inboxId,'native workspace retains task identity and reply receipt');check(!JSON.stringify(state).includes('fixture-control-token'),'workspace snapshots contain no bot credentials');
await call('notification_channel_save',{channel:{...channel,enabled:false}});await emit([event(7,'disabled must not execute')]);await new Promise(r=>setTimeout(r,600));check(dispatches===2,'disabled channel cannot dispatch queued platform events');
clearInterval(timer);createRoot(document.getElementById('root')).render(<NotificationSettings/>);await fetch(endpoint+'/result',{method:'POST',body:JSON.stringify({passed:true,checks,dispatches,sessionId:id})});
}catch(error){clearInterval(timer);await fetch(endpoint+'/result',{method:'POST',body:JSON.stringify({passed:false,error:String(error.stack||error),checks})});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "channel-task-native-qa",
        enforce: "pre",
        transform(_, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const identifier = "studio.lumo.qa.channel-tasks-" + Date.now();
  const config = resolve(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Channel tasks native QA",
            width: 1100,
            height: 800,
          },
        ],
      },
    }),
  );
  await new Promise((r, j) => {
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
    child.on("error", j);
    child.on("exit", (c) => (c === 0 ? r() : j(Error("Native build " + c))));
  });
  await copyFile(
    resolve("apps/desktop/src-tauri/target/debug/lumo"),
    resolve(output, "native-lumo"),
  );
  native = spawn(resolve(output, "native-lumo"), [], { stdio: "inherit" });
  let timeout;
  const result = await Promise.race([
    done,
    new Promise(
      (_, j) =>
        (timeout = setTimeout(
          () => j(Error("Native channel task QA timeout")),
          60000,
        )),
    ),
  ]).finally(() => clearTimeout(timeout));
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.dispatches, 2);
  assert(replies.length >= 7, JSON.stringify(replies));
  assert(
    replies.every(
      (r) =>
        r.auth === "Bearer fixture-control-token" && r.body.user_id === 123,
    ),
  );
  assert(
    replies.some((r) =>
      r.body.message[0].data.text.includes("QA 执行结果：生成报告"),
    ),
  );
  assert(
    replies.some((r) =>
      r.body.message[0].data.text.includes("QA 执行结果：增加图表"),
    ),
  );
  assert(
    replies.some((r) => r.body.message[0].data.text.includes("已请求停止")),
  );
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        ...result,
        identifier,
        replies,
        boundary:
          "Real isolated Tauri WebKit, Rust WebSocket ingress, local durable inbox, production TS task routing, Rust HTTP replies and persistence. Agent answers are fixtures. Live platform accounts were not tested.",
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log("PASS", result);
} catch (error) {
  await writeFile(
    resolve(output, "failure.json"),
    JSON.stringify({ error: String(error), replies }, null, 2),
  );
  throw error;
} finally {
  native?.kill();
  for (const socket of sockets) socket.terminate();
  ws.close();
  server.close();
}
