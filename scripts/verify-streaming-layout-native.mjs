// Stream the production conversation in an isolated macOS WKWebView instance.
import { build } from "vite";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile, copyFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const output = resolve("work/session-deliveries-2026-11-25/native-stream");
await mkdir(output, { recursive: true });
const project = await mkdtemp(join(tmpdir(), "lumo-layout-"));
let finish, child;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const part of req) data += part;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(data));
  else console.log("PROGRESS", data);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{Conversation}from'./components/Conversation';import{useHub}from'./lib/store';import'./styles.less';import'./theme.less';
const hub=useHub,wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(v,m)=>{if(!v)throw Error(m)},post=(p,data)=>fetch(${JSON.stringify(endpoint)}+p,{method:'POST',body:JSON.stringify(data)});
(async()=>{try{
 const history=Array.from({length:8},(_,i)=>({id:'history-'+i,role:i%2?'assistant':'user',name:'测试',time:i,status:'completed',blocks:[{id:'h-'+i,type:'text',text:'历史背景和已确认约定。\\n\\n'.repeat(6)}]}));
 const prefix='## 宿主能力核实表\\n\\n| 能力 | 证据与边界 |\\n| --- | --- |\\n';
 const live={id:'native-stream',role:'assistant',name:'架构师',time:Date.now(),status:'thinking',blocks:[{id:'stream-text',type:'text',text:prefix}]};
 hub.getState().update({agents:[],roles:[],resources:[],profiles:[],plugins:[],workspaces:[{id:'qa',name:'布局验收',path:${JSON.stringify(project)}}],sessions:[{id:'layout',name:'流式表格布局验收',workspaceId:'qa',agentId:'',profileId:'',mode:'single',roleIds:[],nativeIds:{},status:'thinking',created:1,messages:[...history,live]}],activeSession:'layout',activeWorkspace:'qa',petEnabled:false,ready:true});
 await hub.getState().save();createRoot(document.getElementById('root')).render(<div style={{height:'100vh',display:'flex'}}><Conversation/></div>);await wait(700);
 const el=document.querySelector('.conversation-scroll');check(el,'missing production scroll view');el.scrollTop=el.scrollHeight;await wait(200);
 const samples=[];let sampling=true;const sample=()=>{if(!sampling)return;const message=document.getElementById('message-native-stream'),table=message?.querySelector('table');if(table&&table.rows.length>=4)samples.push({height:el.scrollHeight,top:el.scrollTop,distance:el.scrollHeight-el.clientHeight-el.scrollTop,columnWidth:table.rows[0].cells[0].getBoundingClientRect().width,rawTail:!!message.querySelector('.markdown-pending')?.textContent.trim(),composerTop:document.querySelector('.composer-area').getBoundingClientRect().top});requestAnimationFrame(sample)};requestAnimationFrame(sample);
 const full=Array.from({length:24},(_,i)=>'| 能力 '+i+' | '+'核对实际接口、资源授权、异常和验证证据。'.repeat(i%4+1)+' |\\n').join('');
 for(let at=11;at<full.length+11;at+=11){const text=prefix+full.slice(0,at);hub.setState({sessions:hub.getState().sessions.map(s=>({...s,messages:s.messages.map(m=>m.id==='native-stream'?{...m,blocks:[{...m.blocks[0],text}]}:m)}))});await wait(14)}
 await wait(400);check(document.getElementById('message-native-stream').innerText.includes('能力 23'),'final streamed row missing');sampling=false;let heightDrops=0,backwardScrolls=0;for(let i=1;i<samples.length;i++){if(samples[i].height<samples[i-1].height-2)heightDrops++;if(samples[i].top<samples[i-1].top-2)backwardScrolls++;}
 const report={samples:samples.length,heightDrops,backwardScrolls,rawTailFrames:samples.filter(s=>s.rawTail).length,columnWidthRange:Math.max(...samples.map(s=>s.columnWidth))-Math.min(...samples.map(s=>s.columnWidth)),composerTopRange:Math.max(...samples.map(s=>s.composerTop))-Math.min(...samples.map(s=>s.composerTop)),finalDistance:samples.at(-1)?.distance};
 check(samples.length>20,'not enough rendered frames');check(!heightDrops&&!backwardScrolls&&!report.rawTailFrames,'streamed output oscillated: '+JSON.stringify(report));check(report.columnWidthRange<1&&report.composerTopRange<1&&Math.abs(report.finalDistance)<3,'layout/follow moved: '+JSON.stringify(report));
 el.scrollTop=el.scrollHeight*.25;await wait(200);const top=el.getBoundingClientRect().top;const anchor=[...el.querySelectorAll('.message')].find(n=>n.getBoundingClientRect().bottom>top),y=anchor.getBoundingClientRect().top;
 for(let i=0;i<20;i++){hub.setState({sessions:hub.getState().sessions.map(s=>({...s,messages:s.messages.map(m=>m.id==='native-stream'?{...m,blocks:[{...m.blocks[0],text:m.blocks[0].text+'\\n\\n后续验证内容。'}]}:m)}))});await wait(25)}
 report.readingAnchorDrift=Math.abs(anchor.getBoundingClientRect().top-y);check(report.readingAnchorDrift<3,'scrollback moved');
 await post('/result',{passed:true,engine:'actual macOS Tauri/WKWebView + production Conversation/Markdown worker',...report});
}catch(e){await post('/result',{passed:false,error:String(e),stack:String(e.stack)})}})();`;
try {
  await build({
    logLevel: "warn",
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "native-stream-qa",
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
      productName: "Lumo Stream Layout QA",
      identifier: "studio.lumo.qa.stream-layout-" + Date.now(),
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 流式布局验收", width: 1000, height: 850 }] },
    }),
  );
  await new Promise((r, j) => {
    const p = spawn(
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
    p.once("error", j);
    p.once("exit", (c) => (c === 0 ? r() : j(Error("native build " + c))));
  });
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), join(output, "native-lumo"));
  child = spawn(join(output, "native-lumo"), [], { stdio: "inherit" });
  let timer;
  const report = await Promise.race([
    done,
    new Promise((_, j) => (timer = setTimeout(() => j(Error("native stream QA timeout")), 90000))),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    join(output, "result.json"),
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert(report.passed, JSON.stringify(report));
  console.log("PASS native stream layout", report);
} finally {
  child?.kill();
  server.close();
}
