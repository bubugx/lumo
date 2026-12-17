// Run against a real Tauri dev binary, including the Vite HMR transport.
import assert from "node:assert/strict";
import { createServer } from "vite";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const output = resolve(process.env.LUMO_VOICE_QA_OUTPUT || ".cache/voice-dev-qa");
const scratch = process.env.LUMO_VOICE_QA_SCRATCH
  ? resolve(process.env.LUMO_VOICE_QA_SCRATCH)
  : await mkdtemp(join(tmpdir(), "lumo-voice-dev-"));
await mkdir(output, { recursive: true });
await mkdir(scratch, { recursive: true });
await writeFile(
  join(scratch, "key.swift"),
  `import AppKit
import CoreGraphics
let app = NSApplication.shared
let source = CGEventSource(stateID: .hidSystemState)
let code: CGKeyCode = CommandLine.arguments[1] == "escape" ? 53 : 49
for pressed in [true, false] {
 let event = CGEvent(keyboardEventSource:source, virtualKey:code, keyDown:pressed)!
 if code == 49 { event.flags = [.maskCommand, .maskShift] }
 event.post(tap:.cghidEventTap)
 if pressed { usleep(100000) }
}
`,
);
execFileSync("swiftc", [join(scratch, "key.swift"), "-o", join(scratch, "key")], {
  timeout: 60000,
});
await writeFile(
  join(scratch, "capture.swift"),
  `import AppKit
import ScreenCaptureKit
@main struct Capture {
 static func main() async throws {
  let app = NSApplication.shared; app.setActivationPolicy(.prohibited)
  let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly:true)
  guard let window = content.windows.first(where: { $0.title == "Lumo 语音输入" }) else { throw NSError(domain:"VoiceWindow",code:1) }
  let config = SCStreamConfiguration(); config.width = Int(window.frame.width)*2; config.height = Int(window.frame.height)*2; config.showsCursor = false
  let image = try await SCScreenshotManager.captureImage(contentFilter:SCContentFilter(desktopIndependentWindow:window),configuration:config)
  try NSBitmapImageRep(cgImage:image).representation(using:.png,properties:[:])!.write(to:URL(fileURLWithPath:CommandLine.arguments[1]))
 }
}`,
);
execFileSync(
  "swiftc",
  ["-parse-as-library", join(scratch, "capture.swift"), "-o", join(scratch, "capture")],
  { timeout: 60000 },
);
let finish;
const completed = new Promise((r) => (finish = r));
const probe = `
if(!new URLSearchParams(location.search).has('voice')&&!window.__voiceDevRunning){
window.__voiceDevRunning=true;
setTimeout(async()=>{
 const results={mode:'full app tauri dev',checks:[],events:[],notifications:[],levels:0,starts:[],overlays:[]};
 window.__voiceDevStarts=results.starts;
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const check=(value,message)=>{if(!value)throw Error(message);results.checks.push(message)};
 const wait=async(test,message)=>{for(let i=0;i<100;i++){if(test())return;await pause(100)}throw Error(message)};
 const request=(path,body={})=>fetch('/__voice_dev/'+path,{method:'POST',body:JSON.stringify(body)});
 const {listen,emitTo}=await import('@tauri-apps/api/event');
 const {call}=await import('./lib/bridge');
 const {useHub}=await import('./lib/store');
 const notify=useHub.getState().notify;
 useHub.setState({notify:message=>{results.notifications.push(message);notify(message)}});
 await listen('voice-dev-rendered',e=>results.overlays.push(e.payload));
 results.actions=[];await listen('voice-action',e=>results.actions.push(e.payload));
 await listen('voice-event',e=>{if(e.payload.kind==='level')results.levels++;else results.events.push(e.payload.kind==='partial'?{id:e.payload.id,kind:'partial',characters:e.payload.text?.length}:e.payload)});
 try {
  await wait(()=>window.__voiceDev,'workbench did not load the voice module');
  let module=window.__voiceDev;
  await module.initVoice();
  await module.openVoice({workspaceId:'',name:'Dev 语音验收'});
  await wait(()=>module.voice.state.phase==='listening','initial microphone did not become ready: '+JSON.stringify(module.voice.state));
  await pause(14000);
  check(module.voice.state.phase==='listening'&&results.levels>50,'real microphone stays listening for 14 seconds and publishes levels');
  check(results.overlays.some(o=>o.panel&&!o.caption),'Vite overlay renders without the removed caption');
  check(results.overlays.some(o=>o.panel&&o.border==='0px'&&o.shadow==='none'),'native overlay has no gray border or shadow');
  await request('screenshot');
  await module.voice.cancel();await pause(600);
  await call('voice_shortcut',{enabled:true});
  await pause(500);
  await request('key',{key:'toggle'});
  await wait(()=>module.voice.state.phase==='listening','system shortcut did not start listening');
  check(true,'OS shortcut opens the overlay and starts the microphone automatically');
  await request('key',{key:'toggle'});
  await wait(()=>!['starting','listening','processing'].includes(module.voice.state.phase),'second shortcut did not stop recording');
  check(true,'second OS shortcut stops recording');
  check(module.voice.state.phase!=='error','short explicit stop completes without a recognition error');
  await emitTo('main','voice-action','cancel');
  await wait(()=>module.voice.state.phase==='idle','Escape did not cancel');
  check(true,'native cancel closes the overlay');
  // Vite updates this same module in the running native WebView.
  for(let cycle=0;cycle<2;cycle++){
   const old=module;const before=results.starts.length;
   await request('hmr');
   await wait(()=>window.__voiceDev!==old,'voice module did not hot update');
   module=window.__voiceDev;
   await module.initVoice();
   await emitTo('main','voice-action','toggle');
   await wait(()=>module.voice.state.phase==='listening','microphone unavailable after HMR: '+JSON.stringify(module.voice.state));
   await pause(700);
   check(results.starts.length===before+1,'HMR cycle '+(cycle+1)+' handles one shortcut with exactly one microphone start');
   await emitTo('main','voice-action','cancel');
   await wait(()=>module.voice.state.phase==='idle','Escape failed after HMR');
  }
  await call('voice_shortcut',{enabled:false});
  results.passed=true;
 }catch(error){results.error=String(error);results.state=window.__voiceDev?.voice.state;results.passed=false}
 await request('result',results);
},6000);
}else if(new URLSearchParams(location.search).has('voice')){
 const report=async()=>{const {emitTo}=await import('@tauri-apps/api/event');const panel=document.querySelector('.voice-panel');const style=panel&&getComputedStyle(panel);await emitTo('main','voice-dev-rendered',{url:location.href,panel:!!panel,caption:!!document.querySelector('.voice-caption small'),border:style?.borderLeftWidth,shadow:style?.boxShadow})};
 setInterval(report,1000);
}
`;
const server = await createServer({
  root: resolve("apps/desktop"),
  cacheDir: join(scratch, "node_modules/.vite"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: { port: Number(process.env.LUMO_VOICE_QA_PORT || 0), host: "127.0.0.1" },
  plugins: [
    {
      name: "voice-dev-acceptance",
      enforce: "pre",
      transform(code, id) {
        const file = id.split("?")[0];
        if (file === resolve("apps/desktop/src/lib/voice.ts"))
          return (
            code.replace(
              "  changed: (state) => {",
              '  changed: (state) => { if(state.phase==="starting")window.__voiceDevStarts?.push(state.id);',
            ) + "\nwindow.__voiceDev={voice,openVoice,initVoice};"
          );
        if (file === resolve("apps/desktop/src/main.tsx")) return code + probe;
      },
      configureServer(vite) {
        vite.middlewares.use("/__voice_dev/", async (req, res) => {
          try {
            let body = "";
            for await (const chunk of req) body += chunk;
            const data = JSON.parse(body || "{}");
            if (req.url === "/key")
              execFileSync(join(scratch, "key"), [data.key], { timeout: 5000 });
            if (req.url === "/hmr") {
              const module = vite.moduleGraph.getModuleById(
                resolve("apps/desktop/src/lib/voice.ts"),
              );
              assert(module, "voice module must be loaded");
              await vite.reloadModule(module);
            }
            if (req.url === "/screenshot")
              execFileSync(join(scratch, "capture"), [join(output, "dev-listening-overlay.png")], {
                timeout: 10000,
              });
            if (req.url === "/result") finish(data);
            res.end("ok");
          } catch (error) {
            res.statusCode = 500;
            res.end(String(error));
            finish({ passed: false, error: String(error) });
          }
        });
      },
    },
  ],
});
await server.listen();
const port = server.httpServer.address().port;
const config = {
  identifier: process.env.LUMO_VOICE_QA_IDENTIFIER || "studio.lumo.qa.voice-dev",
  productName: "Lumo Voice Dev QA",
  build: { beforeDevCommand: "", devUrl: `http://127.0.0.1:${port}` },
  bundle: { macOS: { signingIdentity: "-" } },
};
const child = spawn(
  process.env.LUMO_VOICE_QA_DEV_BINARY || process.execPath,
  process.env.LUMO_VOICE_QA_DEV_BINARY
    ? []
    : [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "dev",
        "--no-watch",
        "--config",
        JSON.stringify(config),
      ],
  { cwd: resolve("apps/desktop"), detached: true, stdio: ["ignore", "pipe", "pipe"] },
);
let log = "";
for (const stream of [child.stdout, child.stderr])
  stream.on("data", (data) => {
    log += data;
    process.stdout.write(data);
  });
child.on("exit", (code) => finish({ passed: false, error: "dev process exited " + code }));
const timer = setTimeout(
  () => finish({ passed: false, error: "dev verification timed out" }),
  180000,
);
try {
  const result = await completed;
  await writeFile(resolve(output, "dev-result.json"), JSON.stringify(result, null, 2));
  await writeFile(resolve(output, "dev-run.log"), log);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.passed ? 0 : 1;
} finally {
  clearTimeout(timer);
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  await server.close();
}
