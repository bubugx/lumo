import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, copyFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve(
  process.env.LUMO_VOICE_QA_OUTPUT ||
    ".lumo/sessions/bf922cb9-1e9a-45e6-93f0-5d6b56bb91be/artifacts/b53351da-c18c-48e8-b2cf-509aceadad18",
);
const scratch = await mkdtemp(join(tmpdir(), "lumo-voice-native-"));
await mkdir(output, { recursive: true });
let done;
const result = new Promise((r) => (done = r));
const broker = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/key-press") execFileSync(join(scratch, "key-press"), [], { timeout: 5000 });
  if (req.url === "/result") done(JSON.parse(body));
  if (req.url === "/progress") {
    console.log(body);
    const stage = JSON.parse(body).stage;
    if (["native-overlay-visible", "native-output-visible"].includes(stage) && nativeChild) {
      try {
        execFileSync(
          join(scratch, "capture"),
          [
            String(nativeChild.pid),
            join(
              output,
              stage === "native-output-visible"
                ? "19-macos-native-output.png"
                : "10-macos-native-overlay.png",
            ),
          ],
          { timeout: 10000 },
        );
      } catch (error) {
        console.log("Native screenshot unavailable:", error.message);
      }
    }
  }
  res.end("ok");
});
await new Promise((r) => broker.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + broker.address().port;
const captureSource = join(scratch, "capture.swift");
await writeFile(
  captureSource,
  `import AppKit
import ScreenCaptureKit
@main struct Capture {
 static func main() async throws {
  let application = NSApplication.shared; application.setActivationPolicy(.prohibited)
  let pid = pid_t(CommandLine.arguments[1])!
  let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
  guard let window = content.windows.first(where: { $0.owningApplication?.processID == pid && $0.title == "Lumo 语音输入" }) else { throw NSError(domain:"VoiceWindow",code:1) }
  let config = SCStreamConfiguration(); config.width = Int(window.frame.width)*2; config.height = Int(window.frame.height)*2; config.showsCursor = false
  let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
  let url = URL(fileURLWithPath:CommandLine.arguments[2])
  let rep = NSBitmapImageRep(cgImage:image); try rep.representation(using:.png,properties:[:])!.write(to:url)
  if let display = content.displays.first(where: { $0.frame.contains(CGPoint(x:window.frame.midX,y:window.frame.midY)) }) {
    let geometry: [String:Double] = ["topGap":window.frame.minY-display.frame.minY,"windowX":window.frame.minX,"windowY":window.frame.minY,"windowWidth":window.frame.width,"windowHeight":window.frame.height,"displayWidth":display.frame.width,"displayHeight":display.frame.height]
    try JSONSerialization.data(withJSONObject:geometry,options:.prettyPrinted).write(to:url.deletingLastPathComponent().appendingPathComponent("macos-window-geometry.json"))
    config.width = display.width; config.height = display.height
    let screen = try await SCScreenshotManager.captureImage(contentFilter:SCContentFilter(display:display,excludingWindows:[]),configuration:config)
    try NSBitmapImageRep(cgImage:screen).representation(using:.png,properties:[:])!.write(to:url.deletingLastPathComponent().appendingPathComponent("11-macos-top-desktop.png"))
  }
 }
}`,
);
execFileSync("swiftc", ["-parse-as-library", captureSource, "-o", join(scratch, "capture")], {
  timeout: 60000,
});
const keySource = join(scratch, "key.swift");
await writeFile(
  keySource,
  `import AppKit
import CoreGraphics
let application = NSApplication.shared
let source = CGEventSource(stateID: .hidSystemState)
let down = CGEvent(keyboardEventSource: source, virtualKey: 49, keyDown: true)!
down.flags = [.maskCommand, .maskShift]; down.post(tap: .cghidEventTap)
let up = CGEvent(keyboardEventSource: source, virtualKey: 49, keyDown: false)!
up.flags = [.maskCommand, .maskShift]; up.post(tap: .cghidEventTap)
`,
);
execFileSync("swiftc", [keySource, "-o", join(scratch, "key-press")], { timeout: 60000 });
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{VoiceOverlay,VoiceHost,VoiceSettingsPanel}from'./components/VoiceInput';import{voice,initVoice,useVoice}from'./lib/voice';import{call}from'./lib/bridge';import{useHub}from'./lib/store';import{listen}from'@tauri-apps/api/event';import{getCurrentWindow}from'@tauri-apps/api/window';import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});const pause=ms=>new Promise(r=>setTimeout(r,ms));const check=(v,m)=>{if(!v)throw Error(m)};
if(new URLSearchParams(location.search).has('voice')){document.documentElement.classList.add('voice-root');createRoot(document.getElementById('root')).render(<VoiceOverlay/>);void listen('voice-state',()=>{setTimeout(async()=>{const panel=document.querySelector('.voice-panel');if(panel){const box=panel.getBoundingClientRect();const {emitTo}=await import('@tauri-apps/api/event');await emitTo('main','voice-qa-rendered',{phase:panel.dataset.phase,background:getComputedStyle(document.body).backgroundColor,width:box.width,height:box.height,windowWidth:innerWidth,windowHeight:innerHeight,controls:panel.querySelectorAll('button').length,inputs:panel.querySelectorAll('textarea').length,output:!!panel.querySelector('.voice-activity')})}},150)})}
else{useHub.setState({ready:true,workspaces:[{id:'qa',name:'QA',path:'/qa'}],sessions:[{id:'chat',name:'原生语音验收',workspaceId:'qa',messages:[],agentId:'codex',status:'idle',mode:'single',nativeIds:{},roleIds:[],created:1}],activeSession:'chat',activeWorkspace:'qa'});createRoot(document.getElementById('root')).render(<main style={{padding:40}}><h1>语音输入 · 原生窗口验收</h1><p>合成转写，仅验证窗口与原生进程生命周期，不代表真实语音识别通过。</p><VoiceSettingsPanel/><VoiceHost/></main>);
(async()=>{const checks=[];try{await initVoice();await call('voice_shortcut',{enabled:true});await call('voice_shortcut',{enabled:false});await call('voice_shortcut',{enabled:true});checks.push('real OS global shortcut register/unregister/register');
let autoStarted=false;const stateOff=useVoice.subscribe(({state})=>{if(state.background&&state.phase==='starting')autoStarted=true});let shortcutEvent=false;const shortcutOff=await listen('voice-action',event=>{if(event.payload==='toggle')shortcutEvent=true});await getCurrentWindow().hide();await post('/key-press',{});await pause(1500);if(shortcutEvent){check(autoStarted,'shortcut automatically requested microphone');checks.push('OS shortcut opens overlay and automatically starts microphone while main is hidden');await voice.cancel()}shortcutOff();await voice.cancel();autoStarted=false;const{emitTo:qaEmit}=await import('@tauri-apps/api/event');await qaEmit('main','voice-action','toggle');await pause(500);check(autoStarted,'event transport auto-starts recording');checks.push('native shortcut action transport automatically requests microphone');await voice.cancel();stateOff();await call('focus_main');
let denied=false;try{await call('voice_start',{id:'invalid',language:'zh-CN'})}catch{denied=true}check(denied,'invalid recording rejected');checks.push('native start validates id');
denied=false;try{await call('voice_action',{action:'send'})}catch{denied=true}check(denied,'main cannot impersonate overlay action');checks.push('overlay actions validate source window');
for(let i=0;i<4;i++){const id=crypto.randomUUID();await call('voice_start',{id,language:'zh-CN'});await call('voice_stop',{id,cancel:true});await pause(150)}checks.push('four real native helper launch/cancel cycles');
let rendered;const renderedOff=await listen('voice-qa-rendered',event=>rendered=event.payload);await call('voice_overlay',{visible:true});await pause(1500);
// A synthetic state in the genuine separate always-on-top Tauri window.
voice.state={phase:'review',id:crypto.randomUUID(),text:'原生窗口验收 · 合成转写。结束录音后可编辑，再发送到原始会话。',level:0,startedAt:Date.now(),background:true,target:{sessionId:'chat',workspaceId:'qa',name:'原生语音验收'}};
await call('voice_overlay',{visible:true});
const{emitTo}=await import('@tauri-apps/api/event');await emitTo('voice','voice-state',voice.state);
let sync=false;const off=await listen('voice-action',event=>{if(event.payload==='sync')sync=true});
await pause(900);await post('/progress',{stage:'native-overlay-visible'});await pause(1300);
const overlay=await import('@tauri-apps/api/webviewWindow').then(m=>m.WebviewWindow.getByLabel('voice'));check(overlay,'voice window exists');check(rendered?.phase==='review','overlay rendered review');check(rendered.controls===2&&rendered.inputs===1,'single input with mic and send');check(rendered.background==='rgba(0, 0, 0, 0)','overlay body transparent');check(rendered.height<=rendered.windowHeight&&rendered.width<=rendered.windowWidth,'overlay fits native window');checks.push('production panel rendered in transparent native WebView');checks.push('separate transparent overlay shown');await emitTo('voice','voice-output',{target:voice.state.target,status:'Agent 正在处理',text:'已读取相关文件，正在检查输入流程。\\n修复完成后会在这里继续显示结果。',pending:true});await pause(600);await emitTo('voice','voice-state',voice.state);await pause(300);check(rendered.output,'Agent output visible in the native overlay');check(rendered.height<=rendered.windowHeight,'native window resizes for output');await post('/progress',{stage:'native-output-visible'});checks.push('native overlay displays Agent output and resizes to fit it');renderedOff();
await call('voice_overlay',{visible:false});checks.push('overlay hides after cancel');
await call('voice_shortcut',{enabled:false});off();await post('/result',{checks,passed:true,syntheticTranscript:true,realMicrophoneTranscriptionVerified:false,systemShortcutEventVerified:shortcutEvent,physicalKeyPressVerified:false});
}catch(error){await post('/result',{passed:false,checks,error:String(error)})}})()}
`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  logLevel: "error",
  build: { outDir: join(scratch, "frontend"), emptyOutDir: true },
  plugins: [
    {
      name: "native-voice-qa",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const config = join(scratch, "tauri.json");
await writeFile(
  config,
  JSON.stringify({
    identifier: "studio.lumo.qa.voice-input",
    build: { beforeBuildCommand: "", frontendDist: join(scratch, "frontend") },
    bundle: { active: false },
    app: {
      windows: [
        {
          label: "main",
          title: "Lumo Voice QA",
          width: 1050,
          height: 700,
          minWidth: 800,
          minHeight: 600,
          backgroundThrottling: "disabled",
        },
      ],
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
  p.on("exit", (c) => (c === 0 ? r() : j(Error("native build failed " + c))));
});
const bundle = join(scratch, "Lumo Voice QA.app");
await mkdir(join(bundle, "Contents/MacOS"), { recursive: true });
await copyFile(
  resolve("apps/desktop/src-tauri/target/debug/lumo"),
  join(bundle, "Contents/MacOS/lumo"),
);
const plist = (await readFile("apps/desktop/src-tauri/Info.plist", "utf8")).replace(
  "<dict>",
  "<dict><key>CFBundleIdentifier</key><string>studio.lumo.qa.voice-input</string><key>CFBundleName</key><string>Lumo Voice QA</string><key>CFBundleExecutable</key><string>lumo</string><key>CFBundlePackageType</key><string>APPL</string>",
);
await writeFile(join(bundle, "Contents/Info.plist"), plist);
execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "inherit" });
const child = spawn(join(bundle, "Contents/MacOS/lumo"), [], { stdio: "pipe" });
const nativeChild = child;
child.stderr.on("data", (d) => process.stderr.write(d));
try {
  let timeout;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) => (timeout = setTimeout(() => reject(Error("native QA timed out")), 45000)),
    ),
  ]);
  clearTimeout(timeout);
  if (report.passed) {
    const geometry = JSON.parse(await readFile(join(output, "macos-window-geometry.json"), "utf8"));
    assert.equal(geometry.topGap, 0, "native overlay must touch the physical screen top");
    report.geometry = geometry;
  }
  await writeFile(join(output, "native-verification.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  assert(report.passed, report.error);
} finally {
  child.kill();
  broker.close();
}
