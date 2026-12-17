import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Run the same production fixture in this Mac's actual WKWebView. The helper
 * sends OS wheel events and captures its own isolated window only. */
export async function verifyHistoryPressureNative(url, { output, temporary, workloadDigest }) {
  const source = join(temporary, "history-pressure.swift");
  const binary = join(temporary, "history-pressure");
  await writeFile(
    source,
    `
import AppKit
import WebKit
import CoreGraphics
if CommandLine.arguments.count > 1 && CommandLine.arguments[1] == "--window" {
 let pid=Int(CommandLine.arguments[2])!
 let windows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]
 let row=windows.first(where:{($0[kCGWindowOwnerPID as String] as? Int)==pid && ($0[kCGWindowLayer as String] as? Int)==0})!
 if CommandLine.arguments.count > 3 {
  let b=row[kCGWindowBounds as String] as! [String:Double]
  let event=CGEvent(scrollWheelEvent2Source:nil,units:.pixel,wheelCount:1,wheel1:Int32(CommandLine.arguments[3])!,wheel2:0,wheel3:0)!
  event.location=CGPoint(x:b["X"]!+b["Width"]!*0.7,y:b["Y"]!+b["Height"]!*0.4)
  NSRunningApplication(processIdentifier:pid_t(pid))?.activate(options:[.activateIgnoringOtherApps])
  usleep(50000)
  CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:event.location,mouseButton:.left)!.post(tap:.cghidEventTap)
  usleep(20000)
  event.post(tap:.cghidEventTap)
  usleep(20000)
 } else { print(row[kCGWindowNumber as String]!) }
 exit(0)
}
let application=NSApplication.shared
application.setActivationPolicy(.regular)
let configuration=WKWebViewConfiguration()
configuration.websiteDataStore = .nonPersistent()
let driver=try! String(contentsOfFile:CommandLine.arguments[2],encoding:.utf8)
configuration.userContentController.addUserScript(WKUserScript(source:driver,injectionTime:.atDocumentEnd,forMainFrameOnly:true))
let webview=WKWebView(frame:NSRect(x:0,y:0,width:1200,height:900),configuration:configuration)
let window=NSWindow(contentRect:NSRect(x:100,y:100,width:1200,height:900),styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false)
window.title="Lumo 会话滚动压力验收"
window.contentView=webview
window.makeKeyAndOrderFront(nil)
application.activate(ignoringOtherApps:true)
webview.load(URLRequest(url:URL(string:CommandLine.arguments[1])!))
application.run()
`,
  );
  execFileSync("swiftc", [source, "-o", binary], { timeout: 30000 });
  let child, finish;
  const done = new Promise((resolve) => (finish = resolve));
  const server = createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    let body = "";
    for await (const part of request) body += part;
    try {
      const value = JSON.parse(body || "{}");
      if (request.url === "/wheel")
        execFileSync(binary, ["--window", String(child.pid), String(value.pixels)], {
          timeout: 10000,
        });
      else if (request.url === "/capture") {
        const id = execFileSync(binary, ["--window", String(child.pid)], {
          encoding: "utf8",
          timeout: 10000,
        }).trim();
        execFileSync("screencapture", ["-x", "-o", "-l", id, join(output, value.name + ".png")], {
          timeout: 10000,
        });
      } else if (request.url === "/done") finish(value);
      response.end("{}");
    } catch (error) {
      response.statusCode = 500;
      response.end(String(error));
      finish({ passed: false, error: String(error) });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = "http://127.0.0.1:" + server.address().port;
  const driver = join(temporary, "native-history-pressure.js");
  await writeFile(
    driver,
    `
(async()=>{
 const endpoint=${JSON.stringify(endpoint)};
 const post=async(path,value={})=>{const response=await fetch(endpoint+path,{method:'POST',body:JSON.stringify(value)});if(!response.ok)throw Error(await response.text());};
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const paint=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
 const check=(value,label)=>{if(!value)throw Error(label);};
 const errors=[],checks=[],frames=[];let watching=false;
 addEventListener('error',event=>errors.push(event.message));
 addEventListener('unhandledrejection',event=>errors.push(String(event.reason)));
 try{
  for(let i=0;i<600&&!document.querySelector('.messages>.message');i++)await wait(50);
  const viewport=document.querySelector('.conversation-scroll');check(viewport,'history ready');await paint();
  const snapshot=()=>{const r=viewport.getBoundingClientRect(),rows=[...viewport.querySelectorAll('.messages>.message')];return {y:viewport.scrollTop,mounted:rows.length,visible:rows.filter(row=>{const b=row.getBoundingClientRect();return b.bottom>r.top+5&&b.top<r.bottom-5;}).map(row=>row.id)};};
  watching=true;let previous=performance.now();
  const record=()=>{if(!watching)return;const now=performance.now();frames.push({...snapshot(),gap:now-previous});previous=now;requestAnimationFrame(record);};requestAnimationFrame(record);
  let wheelMoves=0;const probe=viewport.scrollTop;await post('/wheel',{pixels:900});await wait(60);const up=viewport.scrollTop<probe?900:-900;
  for(let i=0;i<16;i++){const before=viewport.scrollTop;await post('/wheel',{pixels:i<12?up:-up});await wait(40);await paint();if(Math.abs(viewport.scrollTop-before)>1)wheelMoves++;}
  check(wheelMoves>3,'real OS wheel events must move the history');checks.push('real OS wheel scrolling');
  viewport.scrollTop=viewport.scrollHeight;await paint();
  const bottom=[...viewport.querySelectorAll('.messages>.message')].at(-1).querySelector('[aria-label="复制回复"]');check(bottom,'last reply copy action');bottom.focus();await paint();
  viewport.scrollTop=(viewport.scrollHeight-viewport.clientHeight)*.55;await paint();
  const retainedBelow=snapshot();check(retainedBelow.mounted<60,'bounded history with focus below');check(document.activeElement===bottom,'focused reply below remains mounted');check(bottom.getBoundingClientRect().top>viewport.getBoundingClientRect().bottom,'focus below must not pull the reading window back');
  await post('/capture',{name:'native-focus-below'});checks.push('retained focus below the reading window');
  viewport.scrollTop=0;await paint();
  const first=viewport.querySelector('.messages>.message button');first.focus();await paint();
  viewport.scrollTop=(viewport.scrollHeight-viewport.clientHeight)*.85;await paint();
  const retainedAbove=snapshot();check(retainedAbove.mounted<60,'bounded history with focus above');check(document.activeElement===first,'focused reply above remains mounted');check(retainedAbove.y>viewport.scrollHeight*.5&&first.getBoundingClientRect().bottom<viewport.getBoundingClientRect().top,'focus above must not pull the reading window back');
  await post('/capture',{name:'native-focus-above'});checks.push('retained focus above the reading window');
  document.querySelector('[aria-label="验收输入"]').focus();
  viewport.scrollTop-=1000;await paint();
  const reading=snapshot();
  for(let i=0;i<20;i++){
   window.__qa.hub.setState(state=>({sessions:state.sessions.map(session=>({...session,messages:session.messages.map((message,index)=>index===session.messages.length-1?{...message,status:'thinking',blocks:[...message.blocks,{id:'live-'+i,type:'text',text:'后台继续输出。'}]}:message)}))}));await wait(30);
  }
  await paint();const streamed=snapshot();check(Math.abs(streamed.y-reading.y)<1,'streaming must preserve reading position');check(JSON.stringify(streamed.visible)===JSON.stringify(reading.visible),'streaming must preserve visible rows');checks.push('20 background updates preserve historical reading');
  const visible=streamed.visible.map(id=>document.getElementById(id)).find(row=>row.querySelector('.markdown'));
  check(visible,'visible selectable prose');const text=visible.querySelector('.markdown');const walker=document.createTreeWalker(text,NodeFilter.SHOW_TEXT);let node;while((node=walker.nextNode())&&!node.textContent.trim()){}check(node,'text node');
  const selection=getSelection();selection.setBaseAndExtent(node,0,node,Math.min(10,node.textContent.length));const selected=selection.toString();viewport.scrollTop-=400;await paint();check(selection.toString()===selected,'native text selection remains intact');selection.removeAllRanges();checks.push('native text selection survives history movement');
  const next=visible.nextElementSibling?.querySelector('.markdown');check(next,'next selectable message');
  selection.setBaseAndExtent(text,0,next,next.childNodes.length);const across=selection.toString();check(across.length>selected.length,'selection spans messages');viewport.scrollTop-=700;await paint();check(selection.toString()===across,'cross-message selection remains intact');selection.removeAllRanges();checks.push('cross-message text selection survives history movement');
  watching=false;check(frames.every(frame=>frame.visible.length),'no sampled empty viewports');check(frames.every(frame=>frame.mounted<60),'bounded mounted rows');check(!errors.length,'no JavaScript errors');
  await post('/capture',{name:'native-scroll-final'});
  await post('/done',{passed:true,engine:'system macOS WKWebView',checks,wheelMoves,frames:frames.length,blankFrames:frames.filter(frame=>!frame.visible.length).length,maxMounted:Math.max(...frames.map(frame=>frame.mounted)),maxFrameGap:Math.max(...frames.map(frame=>frame.gap)),retainedBelow,retainedAbove,reading,streamed,errors});
 }catch(error){watching=false;try{await post('/capture',{name:'native-failure'});}catch{}await post('/done',{passed:false,error:String(error),stack:String(error.stack),checks,errors});}
})();
`,
  );
  let timer;
  try {
    child = spawn(binary, [url, driver], { stdio: "inherit" });
    const result = await Promise.race([
      done,
      new Promise(
        (_, reject) =>
          (timer = setTimeout(() => reject(Error("native history pressure timeout")), 90000)),
      ),
    ]);
    const report = { ...result, workloadDigest };
    await writeFile(join(output, "system-webkit.json"), JSON.stringify(report, null, 2));
    console.log("SYSTEM_WEBKIT_HISTORY " + JSON.stringify(report));
    assert(result.passed, JSON.stringify(result));
  } finally {
    clearTimeout(timer);
    child?.kill();
    server.close();
  }
}
