import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/notifications-2026-11-15/native");
await mkdir(output, { recursive: true });
const received = [];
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
  received.push({
    path: req.url,
    authorization: req.headers.authorization,
    body: JSON.parse(body),
  });
  res.statusCode = req.url === "/fail" ? 403 : 202;
  res.end("accepted");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{call}from'./lib/bridge';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{runScheduledTask,runDueSchedules}from'./lib/schedules';import{flushScheduledNotifications}from'./lib/schedule-notifications';import{NotificationSettings}from'./components/NotificationSettings';import'./styles.css';import'./theme.css';
(async()=>{const report=body=>fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify(body)});const checks=[];const check=(v,m)=>{if(!v)throw Error(m);checks.push(m)};try{
const id=crypto.randomUUID();const channel={id,name:'原生测试 Webhook',kind:'webhook',enabled:true,config:{webhookUrl:${JSON.stringify(endpoint + "/webhook")},token:'synthetic-notification-token'},configuredSecrets:[]};
const saved=await call('notification_channel_save',{channel});check(!JSON.stringify(saved).includes('synthetic-notification-token')&&!JSON.stringify(saved).includes('/webhook'),'native channel responses redact credentials');
await call('notification_test',{channelId:id});checks.push('actual native command sends HTTP test message');
const notice={title:'Lumo 原生通知测试',text:'隔离测试，不使用真实账号'};const receipt=await call('notification_deliver',{deliveryId:'native-dedup',channelIds:[id,id],notice});check(receipt.length===1&&receipt[0].status==='sent','native dispatch returns one successful receipt for duplicated channel IDs');
await call('notification_deliver',{deliveryId:'native-dedup',channelIds:[id],notice});
const task={id:'qa-task',name:'原生定时通知链路',prompt:'隔离 fixture 任务',agentId:'codex',profileId:'',workspaceId:'',permissionMode:'auto',frequency:'once',time:'2020-01-01T09:00',intervalMinutes:60,nextRun:1,enabled:true,notificationChannelIds:[id],runs:[]};
useHub.setState({...initial,schedules:[task],sessions:[],notify:()=>{},send:async(text,files,options)=>{useHub.getState().update({sessions:useHub.getState().sessions.map(s=>s.id===options.sessionId?{...s,status:'completed',messages:[{id:'reply',runId:'fixture-native-reply',role:'assistant',name:'QA Agent',time:Date.now(),status:'completed',finishedAt:Date.now(),blocks:[{id:'text',type:'text',text:'原生定时任务的真实最终结果'}]}]}:s)});}});
await useHub.getState().save();await runScheduledTask('qa-task');for(let i=0;i<100&&['pending','sending'].includes(useHub.getState().schedules[0].runs[0].notification.state);i++)await new Promise(r=>setTimeout(r,50));
check(useHub.getState().schedules[0].runs[0].notification.state==='sent','production scheduler reaches real Tauri IPC and HTTP notification adapter');
await runDueSchedules();await flushScheduledNotifications();const state=await call('load_state');check(state.schedules[0].runs[0].notification.receipts[0].status==='sent','native workspace persists notification snapshot and receipt');check(!JSON.stringify(state).includes('synthetic-notification-token'),'workspace snapshots do not contain notification credentials');
const fail={...channel,id:crypto.randomUUID(),name:'失败回退',config:{...channel.config,webhookUrl:${JSON.stringify(endpoint + "/fail")}}};await call('notification_channel_save',{channel:fail});
const fallback=await call('notification_deliver',{deliveryId:'native-fallback',channelIds:[fail.id],notice});check(fallback.some(r=>r.channelId===fail.id&&r.status==='error')&&fallback.some(r=>r.channelId==='system'),'native HTTP failure invokes actual system notification fallback');
const system=await call('notification_deliver',{deliveryId:'native-system-default',channelIds:[],notice});check(system.length===1&&system[0].channelId==='system','unbound native delivery defaults to system notification');
await call('notification_channel_save',{channel:{...saved,name:'保留凭据'}});await call('notification_test',{channelId:id});checks.push('redacted edit preserves native credentials');
await call('notification_channel_delete',{id});check(!(await call('notification_channels')).some(c=>c.id===id),'native channel delete removes saved credentials');
createRoot(document.getElementById('root')).render(<NotificationSettings/>);await report({passed:true,checks,fallback,system});
}catch(error){await report({passed:false,error:String(error.message||error)+' '+String(error.stack||''),checks});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "notification-native-qa",
        enforce: "pre",
        transform(_, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const identifier = "studio.lumo.qa.notifications-" + Date.now();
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
            title: "Notification native QA",
            width: 1100,
            height: 800,
          },
        ],
      },
    }),
  );
  await new Promise((r, j) => {
    const process = spawn(
      globalThis.process.execPath,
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
    process.on("error", j);
    process.on("exit", (c) => (c === 0 ? r() : j(Error("Native build " + c))));
  });
  await copyFile(
    resolve("apps/desktop/src-tauri/target/debug/lumo"),
    resolve(output, "native-lumo"),
  );
  native = spawn(resolve(output, "native-lumo"), [], { stdio: "inherit" });
  let timer;
  const result = await Promise.race([
    done,
    new Promise(
      (_, j) =>
        (timer = setTimeout(
          () => j(Error("Native notification QA timeout")),
          60000,
        )),
    ),
  ]).finally(() => clearTimeout(timer));
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(
    received.filter((r) => r.path === "/webhook").length,
    4,
    JSON.stringify(received),
  );
  assert.equal(received.filter((r) => r.path === "/fail").length, 1);
  assert(
    received.every(
      (r) => r.authorization === "Bearer synthetic-notification-token",
    ),
  );
  assert(received.some((r) => r.body.text === "原生定时任务的真实最终结果"));
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        ...result,
        identifier,
        received,
        boundary:
          "Real isolated Tauri WebKit, Rust credentials/HTTP adapters/persistence and OS notification submission. Agent answer is a fixture; live third-party accounts and visible OS banners are not asserted.",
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
    JSON.stringify({ error: String(error), received }, null, 2),
  );
  throw error;
} finally {
  native?.kill();
  server.close();
}
