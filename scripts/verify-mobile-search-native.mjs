// Real WebKit plugin mirror with isolated synthetic data; no user documents are touched.
import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, rm, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
const exec = promisify(execFile),
  output = resolve("work/interaction-fixes-20261116/native-search");
await mkdir(output, { recursive: true });
const identifier = "studio.lumo.qa.mirror-" + Date.now();
const qaRoot = resolve(homedir(), ".lumo/instances", identifier);
let finish, child, timeout;
const done = new Promise((r) => (finish = r)),
  progress = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method === "GET") {
      const path =
        req.url === "/mobile/"
          ? "index.html"
          : req.url.replace(/^\/mobile\//, "").replace(/^\//, "");
      if (req.url === "/mobile-qa.js") {
        res.setHeader("content-type", "text/javascript");
        res.end(await readFile(output + "/mobile-qa.js"));
        return;
      }
      if (path.includes("..")) {
        res.writeHead(404);
        res.end();
        return;
      }
      let data = await readFile(resolve("apps/mobile/dist", path));
      res.setHeader(
        "content-type",
        path.endsWith(".js")
          ? "text/javascript"
          : path.endsWith(".html")
            ? "text/html"
            : path.endsWith(".ttf")
              ? "font/ttf"
              : "application/octet-stream",
      );
      if (path === "index.html")
        data = Buffer.from(
          data.toString().replace("</body>", '<script src="/mobile-qa.js"></script></body>'),
        );
      res.end(data);
      return;
    }
    const row = JSON.parse(raw);
    if (req.url === "/done") finish(row);
    else {
      progress.push(row);
      console.log(JSON.stringify(row));
      if (row.capture) {
        const { stdout } = await exec("swift", [output + "/window-id.swift", String(child.pid)]);
        await exec("screencapture", [
          "-x",
          "-l" + stdout.trim(),
          output + "/" + row.capture + ".png",
        ]);
      }
    }
    res.end("ok");
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
    finish({ passed: false, error: String(error) });
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
await writeFile(
  output + "/window-id.swift",
  `import CoreGraphics
import Foundation
let pid=Int(CommandLine.arguments[1])!
let rows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]
if let row=rows.first(where:{($0[kCGWindowOwnerPID as String] as? Int)==pid && ($0[kCGWindowLayer as String] as? Int)==0}) {print(row[kCGWindowNumber as String]!)}
`,
);
await writeFile(
  output + "/index.html",
  '<style>html,body{margin:0;background:#fff}iframe{position:absolute;left:0;top:0;width:393px;height:852px;border:0}</style><iframe src="' +
    endpoint +
    '/mobile/"></iframe>',
);
await writeFile(
  output + "/mobile-qa.js",
  `const sleep=ms=>new Promise(r=>setTimeout(r,ms)),endpoint=${JSON.stringify(endpoint)},assert=(ok,label)=>{if(!ok)throw Error(label)};const wait=async(fn,label)=>{for(let i=0;i<300;i++){if(fn())return;await sleep(30);}throw Error('Timeout '+label)};const report=row=>fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify(row)});const button=name=>[...document.querySelectorAll('[role="button"],button')].find(el=>el.getAttribute('aria-label')===name);const panel=()=>document.querySelector('[data-testid="mobile-search-page"]');
(async()=>{try{localStorage.setItem('lumo.telemetry','false');await wait(()=>button('切换会话'),'mobile app');button('切换会话').click();await wait(()=>button('搜索会话'),'drawer');let frames=[],sampling=true;const tick=()=>{if(!sampling)return;const p=panel();if(p){const r=p.getBoundingClientRect();frames.push({x:r.x,width:r.width,height:r.height,focus:p.contains(document.activeElement),state:p.getAttribute('data-search-state')});}requestAnimationFrame(tick)};requestAnimationFrame(tick);
for(let round=0;round<6;round++){button('搜索会话').click();await wait(()=>panel()?.getAttribute('data-search-state')==='open'&&Math.abs(panel().getBoundingClientRect().left)<1,'search push');await sleep(80);assert(Math.abs(scrollX)<1&&Math.abs(scrollY)<1,'focus scrolled the page');button('取消搜索').click();await wait(()=>panel()?.getAttribute('data-search-state')==='closed','search closed');assert(!panel().contains(document.activeElement),'closed search focused');}
sampling=false;assert(frames.some(f=>f.x>5&&f.x<380),'no slide animation');assert(frames.every(f=>Math.abs(f.width-393)<1),'scaled page');assert(frames.filter(f=>f.x>1).every(f=>!f.focus),'focus during moving search');await report({check:'native-webkit-search',frames:frames.length,rounds:6,capture:'search-return'});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,rounds:6,frames})});}catch(error){await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:false,error:String(error),stack:error.stack})})}})();`,
);
await mkdir(qaRoot, { recursive: true });
await writeFile(
  qaRoot + "/workspace.json",
  JSON.stringify({
    version: 1,
    agents: [],
    profiles: [],
    roles: [],
    resources: [],
    plugins: [],
    sessions: [],
    workspaces: [],
  }),
);
const config = output + "/tauri.qa.json";
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [
        {
          label: "main",
          title: "Lumo Native Search QA",
          width: 1200,
          height: 850,
          titleBarStyle: "Overlay",
          hiddenTitle: true,
          trafficLightPosition: { x: 12, y: 26 },
        },
      ],
    },
  }),
);
try {
  await new Promise((done, reject) => {
    const build = spawn(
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
    build.on("error", reject);
    build.on("exit", (code) =>
      code === 0 ? done() : reject(Error("Native build failed " + code)),
    );
  });
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), output + "/lumo-qa");
  child = spawn(output + "/lumo-qa", [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
  });
  const result = await Promise.race([
    done,
    new Promise(
      (r) =>
        (timeout = setTimeout(() => r({ passed: false, error: "native mirror timeout" }), 60000)),
    ),
  ]);
  await writeFile(output + "/result.json", JSON.stringify({ ...result, progress }, null, 2));
  assert.equal(result.passed, true, JSON.stringify(result));
  console.log("PASS real WebKit search push/pop and deferred focus for 6 rounds");
} finally {
  clearTimeout(timeout);
  if (child && child.exitCode === null) {
    const ended = new Promise((r) => child.once("exit", r));
    child.kill();
    await ended;
  }
  await rm(qaRoot, { recursive: true, force: true });
  server.close();
}
