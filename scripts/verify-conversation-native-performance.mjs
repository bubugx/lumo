import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { PNG } from "pngjs";
import assert from "node:assert/strict";
const output = resolve("work/deploy/conversation-native-performance");
await mkdir(output, { recursive: true });
const identifier = "studio.lumo.qa.conversation-performance." + Date.now(),
  stateRoot = join(homedir(), ".lumo/instances", identifier);
const temporary = await mkdtemp(join(tmpdir(), "lumo-conversation-native-"));
const local = JSON.parse(await readFile(join(homedir(), ".lumo/workspace.json"), "utf8"));
const shape = local.sessions
  .map((s) =>
    s.messages.map((m) => ({
      role: m.role,
      blocks: m.blocks.map((b) => ({ type: b.type, length: b.text.length })),
    })),
  )
  .sort(
    (a, b) =>
      b.reduce((n, m) => n + m.blocks.reduce((v, b) => v + b.length, 0), 0) -
      a.reduce((n, m) => n + m.blocks.reduce((v, b) => v + b.length, 0), 0),
  )
  .slice(0, 2);
const swift = join(temporary, "window.swift"),
  helper = join(temporary, "window");
await writeFile(
  swift,
  `import CoreGraphics
import Foundation
import AppKit
let pid=Int(CommandLine.arguments[1])!
let rows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]
let row=rows.first(where:{($0[kCGWindowOwnerPID as String] as? Int)==pid && ($0[kCGWindowLayer as String] as? Int)==0})!
if CommandLine.arguments.count>2 {
 let b=row[kCGWindowBounds as String] as! [String:Double]
 let ev=CGEvent(scrollWheelEvent2Source:nil,units:.pixel,wheelCount:1,wheel1:Int32(CommandLine.arguments[2])!,wheel2:0,wheel3:0)!
 ev.location=CGPoint(x:b["X"]!+b["Width"]!*0.7,y:b["Y"]!+b["Height"]!*0.4)
 NSRunningApplication(processIdentifier:pid_t(pid))?.activate(options:[.activateIgnoringOtherApps])
 let move=CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:ev.location,mouseButton:.left)!
 move.post(tap:.cghidEventTap)
 Thread.sleep(forTimeInterval:0.02)
 ev.post(tap:.cghidEventTap)
} else {print(row[kCGWindowNumber as String]!)}
`,
);
execFileSync("swiftc", [swift, "-o", helper], { timeout: 30000 });
let child, finish;
const done = new Promise((r) => (finish = r)),
  captures = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const part of req) raw += part;
  try {
    const row = JSON.parse(raw || "{}");
    if (req.url === "/wheel") {
      execFileSync(helper, [String(child.pid), String(row.pixels)], { timeout: 10000 });
    } else if (req.url === "/capture") {
      const id = execFileSync(helper, [String(child.pid)], { encoding: "utf8" }).trim(),
        path = join(output, `scroll-${captures.length}.png`);
      execFileSync("screencapture", ["-x", "-o", "-l", id, path], { timeout: 10000 });
      const png = PNG.sync.read(await readFile(path)),
        scale = png.width / row.innerWidth,
        top = png.height - row.innerHeight * scale;
      const r = row.rect,
        inkBands = [];
      for (let band = 0; band < 6; band++) {
        let ink = 0;
        const y0 = Math.ceil(top + (r.y + 20 + ((r.height - 40) * band) / 6) * scale),
          y1 = Math.floor(top + (r.y + 20 + ((r.height - 40) * (band + 1)) / 6) * scale);
        for (let y = Math.max(0, y0); y < Math.min(png.height, y1); y++)
          for (
            let x = Math.ceil((r.x + 90) * scale);
            x < Math.min(png.width, Math.floor((r.x + r.width - 60) * scale));
            x++
          ) {
            const at = (y * png.width + x) * 4;
            if (png.data[at] < 150 && png.data[at + 1] < 150 && png.data[at + 2] < 150) ink++;
          }
        inkBands.push(ink);
      }
      captures.push({ path, inkBands });
      assert(
        inkBands.every((n) => n > 60),
        "native scroll screenshot contains an unpainted band",
      );
    } else if (req.url === "/done") finish(row);
    res.end("{}");
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
    finish({ passed: false, error: String(error), captures });
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{Conversation}from'./components/Conversation';import{SessionList}from'./components/SessionList';import{createNavigationSelector}from'./lib/navigation-sessions';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import'./styles.less';import'./theme.less';
const endpoint=${JSON.stringify(endpoint)},wait=ms=>new Promise(r=>setTimeout(r,ms)),paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
const post=async(path,body)=>{const r=await fetch(endpoint+path,{method:'POST',body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());};
const check=(v,m)=>{if(!v)throw Error(m)};
const selectNavigation=createNavigationSelector();function Root(){const state=useHub();return <div style={{height:'100vh',display:'grid',gridTemplateColumns:'220px minmax(0,1fr)'}}><aside style={{overflow:'auto'}}><SessionList sessions={selectNavigation(state)} workspaces={[]} activeId={state.activeSession} onSelect={id=>state.update({activeSession:id,activeWorkspace:'',page:'workbench'})} onAddProject={()=>{}}/></aside><Conversation/></div>}
(async()=>{try{
 const shape=${JSON.stringify(shape)};
 const base={id:'empty',name:'空会话',workspaceId:'',agentId:'qa',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'completed',created:1};
 const sessions=shape.map((messages,i)=>({...base,id:'shape-'+i,name:'日志会话 '+i,messages:messages.map((m,j)=>({id:'native-'+i+'-'+j,role:m.role,name:m.role==='user'?'用户':'Agent',time:j+1,status:'completed',blocks:m.blocks.map((b,k)=>({id:'b-'+j+'-'+k,type:b.type,status:'completed',title:b.type==='tool'?'commandExecution':undefined,text:b.type==='tool'?JSON.stringify({aggregatedOutput:'x'.repeat(b.length),command:'synthetic verify',type:'commandExecution'}):'合成正文。\\n\\n'.repeat(Math.min(80,Math.max(1,Math.ceil(b.length/10))))}))}))}));
 sessions.push({...base,id:'history',name:'快速滚动验收',messages:Array.from({length:240},(_,i)=>({id:'native-history-'+i,role:i%2?'assistant':'user',name:i%2?'Agent':'用户',time:i+1,status:'completed',blocks:[{id:'body-'+i,type:'text',text:'历史消息 '+i+'\\n\\n'+'这是一段用于验证快速滚动的真实可读测试文字，所有历史记录必须持续显示。\\n\\n'.repeat(7)}]}))});
 useHub.setState({...initial,ready:true,sessions:[base,...sessions],activeSession:'empty',activeWorkspace:'',workspaces:[],agents:[{id:'qa',name:'QA',command:'/usr/bin/true',protocol:'codex',args:[],env:{},color:'#777'}],detections:[{id:'qa',installed:true}],petEnabled:false,tool:null});
 createRoot(document.getElementById('root')).render(<Root/>);await wait(700);
 const select=async(name)=>{const button=[...document.querySelectorAll('.chat-open')].find(b=>b.querySelector('.chat-name')?.textContent===name);check(button,'missing chat: '+name);const start=performance.now();button.click();await paint();return performance.now()-start;};
 window.__legacyNav=true;const before=[];for(const i of [0,1,0])before.push(await select('日志会话 '+i));
 window.__legacyNav=false;const after=[];for(const i of [1,0,1])after.push(await select('日志会话 '+i));
 window.__nativeMetrics={beforeSwitchMs:before,afterSwitchMs:after};
 check(Math.max(...after)<500,'native switching is still blocked');
 await select('快速滚动验收');const el=document.querySelector('.conversation-scroll');
 const initialMounted=el.querySelectorAll('.message').length;check(initialMounted<100,'initial history unexpectedly renders everything');
 check([...document.querySelectorAll('.messages>.message')].every(e=>getComputedStyle(e).contentVisibility!=='auto'),'mounted native messages still skip paint');
 const capture=()=>post('/capture',{innerWidth,innerHeight,rect:{x:el.getBoundingClientRect().x,y:el.getBoundingClientRect().y,width:el.clientWidth,height:el.clientHeight}});
 el.scrollTop=Math.max(0,el.scrollHeight-el.clientHeight*3);await paint();
 const probe=el.scrollTop;await post('/wheel',{pixels:900});await wait(40);const upPixels=el.scrollTop<probe?900:-900;
 let wheelMoves=0,frames=0,emptyFrames=0;let watching=true;
 const sample=()=>{if(!watching)return;frames++;const r=el.getBoundingClientRect();const found=[...el.querySelectorAll('.message')].some(e=>{const b=e.getBoundingClientRect();return b.bottom>r.top+10&&b.top<r.bottom-10&&e.textContent.length>40;});if(!found)emptyFrames++;requestAnimationFrame(sample);};requestAnimationFrame(sample);
 for(let i=0;i<20;i++){const before=el.scrollTop;await post('/wheel',{pixels:i<16?upPixels:-upPixels});await wait(18);if(Math.abs(el.scrollTop-before)>1)wheelMoves++;if(i%5===4)await capture();}
 watching=false;check(wheelMoves>3,'native wheel events did not move the viewport');check(emptyFrames===0,'native fast scrolling exposed empty visible history');
 const mountedAfterFling=el.querySelectorAll('.message').length;check(mountedAfterFling<100,'native fling retained too many history rows');
 for(let i=0;i<70&&!document.getElementById('message-native-history-0');i++){el.scrollTop=0;await wait(40);}
 check(document.getElementById('message-native-history-0'),'first historical message is unreachable');
 el.scrollTop=el.scrollHeight;await paint();
 check(document.getElementById('message-native-history-239'),'latest historical message is unreachable');
 check(!document.getElementById('message-native-history-0'),'offscreen history was not released');
 await post('/done',{passed:true,engine:'actual macOS WebKit, production Conversation/SessionList and OS wheel events',beforeSwitchMs:before,afterSwitchMs:after,frames,emptyFrames,wheelMoves,initialMounted,mountedAfterFling,historyMessages:240});
 }catch(error){await post('/done',{passed:false,error:String(error),stack:String(error.stack),metrics:window.__nativeMetrics});}})();`;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: false },
    plugins: [
      {
        name: "native-conversation-qa",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
          if (id === resolve("apps/desktop/src/lib/navigation-preference.ts"))
            return code.replace(
              "JSON.stringify({ activeSession: value.activeSession, activeWorkspace: value.activeWorkspace })",
              "JSON.stringify((window as any).__legacyNav ? value : { activeSession: value.activeSession, activeWorkspace: value.activeWorkspace })",
            );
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
        windows: [{ label: "main", title: "Lumo 会话滚动性能验收", width: 1080, height: 860 }],
      },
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
    p.on("error", j);
    p.on("exit", (c) => (c === 0 ? r() : j(Error("build " + c))));
  });
  const binary = join(temporary, "lumo");
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), binary);
  child = spawn(binary, [], { stdio: "inherit" });
  let timer;
  const report = await Promise.race([
    done,
    new Promise(
      (_, j) => (timer = setTimeout(() => j(Error("native performance timeout")), 90000)),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(resolve(output, "result.json"), JSON.stringify({ ...report, captures }, null, 2));
  assert(report.passed, JSON.stringify(report));
  console.log("PASS NATIVE_CONVERSATION_PERFORMANCE", JSON.stringify({ ...report, captures }));
} finally {
  child?.kill();
  server.close();
  await rm(temporary, { recursive: true, force: true });
  await rm(stateRoot, { recursive: true, force: true });
}
