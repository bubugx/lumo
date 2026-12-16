// Repeated production snapshot encoding in the macOS system WebKit. Synthetic
// histories only; footprint measures compressed/swapped memory as well as RSS.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, extname } from "node:path";
import { build } from "vite";

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const root = resolve(import.meta.dirname, "..");
const output = resolve(option("--output", "work/deploy/snapshot-memory"));
const tempRoot = option("--temp-root", tmpdir());
const baseline = process.argv.includes("--baseline");
const baselineRef = option("--baseline-ref", "HEAD");
await mkdir(output, { recursive: true });
await mkdir(tempRoot, { recursive: true });
const temp = await mkdtemp(join(tempRoot, "snapshot-memory-"));
const site = join(temp, "site");
const original = baseline
  ? execFileSync("git", ["show", baselineRef + ":apps/desktop/src/lib/snapshot-encoding.ts"], {
      cwd: root,
      encoding: "utf8",
    })
  : undefined;
let finish, child, timer;
const done = new Promise((resolve) => (finish = resolve));
const samples = [];
const server = createServer(async (req, res) => {
  try {
    if (req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const row = JSON.parse(raw);
      assert(Number.isInteger(row.pid) && row.pid > 1);
      const footprint = execFileSync(
        "/usr/bin/footprint",
        ["-p", String(row.pid), "-f", "bytes", "--noCategories"],
        { encoding: "utf8" },
      );
      row.footprintBytes = Number(footprint.match(/phys_footprint: (\d+)/)?.[1]);
      assert(Number.isFinite(row.footprintBytes));
      samples.push(row);
      console.log(JSON.stringify(row));
      res.end("ok");
      if (req.url === "/done") finish(row);
      return;
    }
    const path = new URL(req.url, "http://localhost").pathname;
    const file = resolve(site, path === "/" ? "index.html" : "." + path);
    assert(file.startsWith(site + "/"));
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(file)] ||
        "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch (error) {
    res.writeHead(500).end(String(error));
    finish({ passed: false, error: String(error) });
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const source = `import{encodeSnapshot}from'./lib/snapshot-encoding';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let pid=0;window.__pid=value=>pid=value;
const post=(path,row)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify({...row,pid})});
document.getElementById('root').innerHTML='<h1>连续状态保存 · 原生内存验收</h1><p id="progress"></p>';
(async()=>{try{
while(!pid)await sleep(50);
const sessions=Array.from({length:64},(_,s)=>({id:'session-'+s,messages:Array.from({length:32},(_,m)=>({id:s+'-'+m,blocks:[{type:'text',text:('会话 👩‍💻 '+s+' 消息 '+m+' '+('Synthetic safe history '+s+' '+m+' ').repeat(3000)).slice(0,28000)}]}))}));
const snapshot={version:1,sessions};let ticks=0;const timer=setInterval(()=>ticks++,20);
await post('/progress',{stage:'initial',jsonBytes:new TextEncoder().encode(JSON.stringify(snapshot)).byteLength});
for(let i=0;i<50;i++){
 snapshot.revision=i;const start=performance.now(),bytes=await encodeSnapshot(snapshot,true),encodedMs=performance.now()-start;
 const prefix=new Uint8Array(bytes,0,2),response=new Response(bytes);
 const value=prefix[0]===31&&prefix[1]===139?await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json():await response.json();
 if(value.revision!==i||value.sessions.length!==64)throw Error('snapshot revision/count mismatch');
 for(let s=0;s<64;s++)for(let m=0;m<32;m++)if(value.sessions[s].messages[m].blocks[0].text!==snapshot.sessions[s].messages[m].blocks[0].text)throw Error('history/unicode mismatch');
 if(i%5===4)await post('/progress',{stage:'round',round:i+1,encodedMs:Math.round(encodedMs),roundtripMs:Math.round(performance.now()-start),encodedBytes:bytes.byteLength,ticks});
 document.getElementById('progress').textContent='已完整保存和读回 '+(i+1)+' 次';await sleep(100);
}
clearInterval(timer);await sleep(1500);await post('/done',{passed:true,rounds:50,messagesPerRound:2048,ticks});
}catch(error){await post('/done',{passed:false,error:String(error),stack:error.stack})}})();`;
let result = { passed: false };
try {
  await build({
    root: join(root, "apps/desktop"),
    configFile: join(root, "apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: site, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "snapshot-memory-fixture",
        enforce: "pre",
        transform(_code, id) {
          if (id === join(root, "apps/desktop/src/main.tsx")) return source;
          if (original && id === join(root, "apps/desktop/src/lib/snapshot-encoding.ts"))
            return original;
        },
      },
    ],
  });
  const swift = join(temp, "runner.swift");
  await writeFile(
    swift,
    `import AppKit
import WebKit
let app=NSApplication.shared
app.setActivationPolicy(.accessory)
final class Check:NSObject,WKNavigationDelegate {
 let view=WKWebView(frame:NSRect(x:0,y:0,width:800,height:600))
 let window=NSWindow(contentRect:NSRect(x:100,y:100,width:800,height:600),styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false)
 override init(){super.init();window.title="Lumo Snapshot Memory QA";window.contentView=view;view.navigationDelegate=self;window.makeKeyAndOrderFront(nil);view.load(URLRequest(url:URL(string:"${endpoint}")!))}
 func webView(_ view:WKWebView,didFinish navigation:WKNavigation!){let pid=view.value(forKey:"_webProcessIdentifier") as! Int;view.evaluateJavaScript("window.__pid(\\(pid))",completionHandler:nil)}
 func webViewWebContentProcessDidTerminate(_ view:WKWebView){print("FAIL content process terminated");exit(2)}
}
let check=Check()
app.run()
`,
  );
  child = spawn("swift", [swift], { stdio: "inherit" });
  child.once("exit", (code) => {
    if (code !== null && code !== 0)
      finish({ passed: false, error: "WebKit runner exited " + code });
  });
  result = await Promise.race([
    done,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("snapshot memory timeout")), 300_000)),
    ),
  ]);
  assert(result.passed, JSON.stringify(result));
  const rounds = samples.filter((row) => row.stage === "round");
  const initial = samples[0].footprintBytes;
  const peak = Math.max(...samples.map((row) => row.footprintBytes));
  const final = samples.at(-1).footprintBytes;
  result.memory = { initial, peak, final, growth: final - initial };
  if (baseline)
    assert(final - initial > 1024 ** 3, "baseline did not reproduce sustained memory growth");
  else {
    assert(peak < 1.8 * 1024 ** 3, "snapshot encoding exceeded the native memory budget");
    assert(final < initial + 384 * 1024 ** 2, "native allocations kept growing after saves");
    assert(
      Math.max(...rounds.slice(5).map((row) => row.footprintBytes)) <
        Math.max(...rounds.slice(0, 5).map((row) => row.footprintBytes)) + 256 * 1024 ** 2,
      "second half retained additional native memory",
    );
  }
} catch (error) {
  result = { ...result, passed: false, failure: String(error) };
  throw error;
} finally {
  clearTimeout(timer);
  child?.kill();
  server.close();
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        ...result,
        baseline,
        baselineRef: baseline ? baselineRef : undefined,
        engine: "system macOS WKWebView + production snapshot worker and encoder",
        samples,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}
