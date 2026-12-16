// Real message components, a separate native application identity and real mouse input.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join, extname } from "node:path";
import { build } from "vite";
import { chromium } from "playwright";
import { compileNativeScript } from "../apps/desktop/scripts/build-native-scripts.mjs";

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const root = resolve(import.meta.dirname, "..");
const output = resolve(option("--output", "work/deploy/message-references-browser"));
const tempRoot = option("--temp-root", tmpdir());
await mkdir(output, { recursive: true });
await mkdir(tempRoot, { recursive: true });
const temp = await mkdtemp(join(tempRoot, "message-references-"));
const site = join(temp, "site");
const exec = promisify(execFile);
let native, finishNative;
const nativeDone = new Promise((done) => (finishNative = done));
const requests = [];
const taps = [];
const checks = [],
  browserChecks = [],
  nativeChecks = [],
  errors = [];
const ready = new Map();
let lastNavigation = {};
const previousResult = await readFile(join(output, "result.json"), "utf8")
  .then(JSON.parse)
  .catch(() => null);
const pointer = join(temp, "pointer.swift");
await writeFile(
  pointer,
  `import AppKit
import CoreGraphics
let pid=Int32(CommandLine.arguments[1])!
if CommandLine.arguments[2]=="window" {
 let rows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]
 if let row=rows.first(where:{($0[kCGWindowOwnerPID as String] as? Int32)==pid && ($0[kCGWindowLayer as String] as? Int)==0}){print(row[kCGWindowNumber as String]!)}
 exit(0)
}
guard CGPreflightPostEventAccess(),let app=NSRunningApplication(processIdentifier:pid) else{exit(2)}
app.activate(options:[])
Thread.sleep(forTimeInterval:0.15)
let point=CGPoint(x:Double(CommandLine.arguments[2])!,y:Double(CommandLine.arguments[3])!)
for type in [CGEventType.mouseMoved,.leftMouseDown,.leftMouseUp]{
 CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:point,mouseButton:.left)!.post(tap:.cghidEventTap)
 Thread.sleep(forTimeInterval:0.04)
}
`,
);
const html = (body) =>
  `<!doctype html><meta charset="utf-8"><style>body{font:16px system-ui;margin:32px}a,button{position:fixed;left:24px;top:24px;width:260px;height:48px;box-sizing:border-box;display:block;padding:12px}</style>${body}`;
async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    const url = new URL(req.url, endpoint || "http://localhost");
    if (!url.pathname.startsWith("/assets") && url.pathname !== "/ready-state")
      requests.push(req.method + " " + req.url);
    const name = url.searchParams.get("case") || "blank";
    if (req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const data = JSON.parse(raw);
      if (url.pathname === "/ready") ready.set(data.name, data);
      else if (url.pathname === "/pointer") {
        assert(native && native.exitCode === null);
        await exec("swift", [pointer, String(native.pid), String(data.x), String(data.y)]);
      } else if (url.pathname === "/capture") {
        assert(/^[a-z-]+$/.test(data.name));
        const { stdout } = await exec("swift", [pointer, String(native.pid), "window"]);
        await exec("screencapture", ["-x", "-l" + stdout.trim(), join(output, data.name + ".png")]);
      } else if (url.pathname === "/tap") taps.push(data);
      else if (url.pathname === "/native-check") nativeChecks.push(data);
      else if (url.pathname === "/native-done") finishNative(data);
      res.end("{}");
      return;
    }
    if (url.pathname === "/ready-state") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(ready.get(name) || null));
      return;
    }
    if (url.pathname === "/redirect") {
      res.writeHead(302, { Location: endpoint + "/destination?case=" + name }).end();
      return;
    }
    if (url.pathname === "/destination") {
      lastNavigation = { name, path: url.pathname };
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html(`<title>已打开 ${name}</title><h1>新窗口链接已在工具页打开</h1><p>${name}</p>`));
      return;
    }
    if (url.pathname === "/source" || url.pathname === "/frame") {
      const dest =
        endpoint + (name === "redirect" ? "/redirect" : "/destination") + "?case=" + name;
      let control = `<a id="open" href="${dest}" target="_blank" rel="noopener noreferrer"><span>打开 ${name}</span></a>`;
      if (name === "named")
        control = `<a id="open" href="${dest}" target="report">打开具名窗口</a>`;
      if (name === "base")
        control = `<base href="${endpoint}/" target="_blank"><a id="open" href="destination?case=base">通过 base target 打开</a>`;
      if (name === "script")
        control = `<button id="open" onclick="window.open('${dest}','_blank','noopener')">window.open</button>`;
      if (name === "self") control = `<a id="open" href="${dest}" target="_self">普通跳转</a>`;
      if (name === "blocked")
        control = `<a id="open" href="data:text/html,blocked" target="_blank">不支持的协议</a>`;
      if (name === "frame" && url.pathname === "/source") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(
          html(
            `<iframe src="${frameEndpoint}/frame?case=frame" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>`,
          ),
        );
        return;
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(
        html(`<title>来源 ${name}</title>${control}<script>
        addEventListener('click',event=>fetch('${endpoint}/tap',{method:'POST',body:JSON.stringify({name:${JSON.stringify(name)},x:event.clientX,y:event.clientY,tag:event.target.tagName,trusted:event.isTrusted,active:navigator.userActivation?.isActive})}),true);
        addEventListener('load',()=>{const r=document.getElementById('open').getBoundingClientRect();fetch('${endpoint}/ready',{method:'POST',body:JSON.stringify({name:${JSON.stringify(name)},x:r.x+r.width/2,y:r.y+r.height/2})})});
      </script>`),
      );
      return;
    }
    const path = join(site, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
    assert(path.startsWith(site + "/"));
    res.setHeader(
      "Content-Type",
      {
        ".js": "text/javascript",
        ".html": "text/html",
        ".css": "text/css",
        ".png": "image/png",
        ".svg": "image/svg+xml",
      }[extname(path)] || "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
}
const server = createServer(handler),
  frameServer = createServer(handler);
await new Promise((done) => server.listen(0, "127.0.0.1", done));
await new Promise((done) => frameServer.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const frameEndpoint = `http://127.0.0.1:${frameServer.address().port}`;
const sample =
  "现在按照你整理的方案，开发实现遵循 @ponytail skill 的规范执行，最后使用 @ponytail-review 进行代码审查；ui 规范使用 @impeccable 进行指导审查。\n\n参考 @架构 说明继续实现。\n\n**@bold** 与 `@literal`；user@example.com；[链接 @link](https://example.com/@link)。";
const source = `
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{MessageView}from'./components/Message';import{RichEditor}from'./components/RichEditor';import{useHub}from'./lib/store';
import{call,desktop}from'./lib/bridge';import{listen}from'@tauri-apps/api/event';import{getCurrentWindow}from'@tauri-apps/api/window';
import'./styles.less';import'./theme.less';
const endpoint=${JSON.stringify(endpoint)};
const make=(id,text,role='user')=>({id,name:role==='user'?'你':'Codex',role,time:1797431000000,blocks:[{id:id+'-text',type:'text',text}]});
const initial=[make('sample',${JSON.stringify(sample)}),make('assistant','回复中的 @ponytail 保持普通文本。','assistant')];
const messages=JSON.parse(localStorage.getItem('qa-messages')||'null')||initial;
const session={id:'qa',name:'引用样式验收',workspaceId:'qa',created:1,mode:'single',agentId:'codex',profileId:'',roleIds:[],nativeIds:{},status:'idle',messages};
useHub.setState({sessions:[session],activeSession:'qa',resources:[{id:'qa-resource',name:'架构 说明',kind:'knowledge',path:'/qa/架构 说明',content:''}]});
function Fixture(){const s=useHub();const[value,setValue]=useState('');const send=()=>{if(!value.trim())return;const old=useHub.getState().sessions[0];const messages=[...old.messages,make('sent-'+Date.now(),value)];useHub.setState({sessions:[{...old,messages}]});localStorage.setItem('qa-messages',JSON.stringify(messages));setValue('');};return <main style={{height:'100vh',overflowY:'auto',background:'var(--surface)',color:'var(--text)'}}><div style={{maxWidth:900,margin:'0 auto',padding:'48px 18px'}}><h2>发送后的内容引用</h2><p>消息中的引用沿用正文位置，保留选择与复制。</p><div className='conversation-scroll' style={{overflow:'visible',height:'auto'}}>{s.sessions[0].messages.map(m=><MessageView key={m.id} message={m} sessionId='qa'/>)}</div><section style={{margin:'24px 48px',padding:16,border:'1px solid var(--border)',borderRadius:12}}><RichEditor value={value} onChange={setValue} onSubmit={send} placeholder='输入带 @ 引用的消息' label='引用验收输入'/><button id='send' onClick={send}>发送</button></section></div></main>}
window.__qa={sample:${JSON.stringify(sample)},add:text=>{const old=useHub.getState().sessions[0];useHub.setState({sessions:[{...old,messages:[...old.messages,make('extra',text)]}]});}};
createRoot(document.getElementById('root')).render(<Fixture/>);
const post=(path,data)=>fetch(endpoint+path,{method:'POST',body:JSON.stringify(data)}).then(r=>r.json());
addEventListener('click',event=>{if(desktop)void post('/tap',{surface:'main',x:event.clientX,y:event.clientY,tag:event.target.tagName,trusted:event.isTrusted});},true);
const wait=async(fn,label)=>{for(let n=0;n<400;n++){if(await fn())return;await new Promise(r=>setTimeout(r,50));}throw Error('Timeout: '+label)};
const states=[],notices=[];
if(desktop&&!location.href.startsWith(endpoint))(async()=>{try{
 await wait(()=>document.querySelectorAll('#message-sample .message-mention').length===5,'native rendered tags');
 await post('/native-check',{name:'真实 WebKit 消息标签渲染',passed:true});
 const off=await listen('browser-state',e=>states.push(e.payload));const offNotice=await listen('browser-notice',e=>notices.push(e.payload));
 const bounds={x:500,y:120,width:550,height:520};
 const origin=(await getCurrentWindow().innerPosition()).toLogical(await getCurrentWindow().scaleFactor());
 for(const name of ['self','blank','named','base','script','frame','redirect','blocked']){
  await call('browser_open',{url:endpoint+'/source?case='+name,bounds,tabId:'popups',visible:true});
  await wait(()=>states.some(s=>s.url===endpoint+'/source?case='+name&&s.loading===false),name+' ready');
  if(name==='self')await post('/capture',{name:'native-before-click'});
  const mark=states.length,noticeMark=notices.length;
  await post('/pointer',{x:origin.x+bounds.x+154,y:origin.y+bounds.y+48});
  if(name==='blocked'){
   await new Promise(r=>setTimeout(r,400));
   if(states.slice(mark).some(s=>s.url?.startsWith('data:')))throw Error('unsupported URL navigated');
  }else{
   await wait(()=>states.slice(mark).some(s=>s.url===endpoint+'/destination?case='+name&&s.loading===false),name+' navigation state');
   if(name==='blank'){
    const back=states.length;await call('browser_action',{action:'back',tabId:'popups'});
    await wait(async()=>{await call('browser_action',{action:'sync',tabId:'popups'});return states.slice(back).some(s=>s.url===endpoint+'/source?case=blank'&&s.loading===false);},'history back');
    await post('/native-check',{name:'新窗口跳转保留工具页后退历史',passed:true});
   }
  }
  await post('/native-check',{name:'真实鼠标打开 '+name,passed:true});
 }
 await call('browser_layout',{bounds,tabId:'popups',visible:false});
 await call('browser_close',{tabId:'popups'});off();offNotice();
 await post('/native-done',{passed:true,states,notices});
}catch(error){await post('/capture',{name:'native-failure'});await post('/native-done',{passed:false,error:String(error),stack:error.stack,states,notices});}})();
`;
const result = {
  passed: false,
  uiChecks: checks,
  browserChecks,
  nativeChecks,
  errors,
  requests,
  taps,
};
let browser, nativeTimer, identifier;
try {
  await build({
    root: join(root, "apps/desktop"),
    configFile: join(root, "apps/desktop/vite.config.ts"),
    logLevel: "warn",
    build: { outDir: site, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "message-reference-fixture",
        enforce: "pre",
        transform(_code, id) {
          if (id === join(root, "apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  if (process.argv.includes("--skip-ui")) {
    assert(previousResult?.uiChecks?.every((check) => check.passed));
    checks.push(...previousResult.uiChecks);
    result.uiEvidenceReused = true;
  } else {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const context = await browser.newContext({
      viewport: { width: 1100, height: 860 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(endpoint);
    const tags = page.locator("#message-sample .message-mention");
    await tags.first().waitFor();
    assert.deepEqual(await tags.allTextContents(), [
      "@ponytail",
      "@ponytail-review",
      "@impeccable",
      "@架构 说明",
      "@bold",
    ]);
    assert.equal(await page.locator("#message-assistant .message-mention").count(), 0);
    assert.equal(
      await page
        .locator("#message-sample code .message-mention, #message-sample a .message-mention")
        .count(),
      0,
    );
    checks.push({ name: "历史用户消息、Markdown 引用与助手回复隔离", passed: true });
    await page
      .locator("#message-sample")
      .getByRole("button", { name: "复制消息", exact: true })
      .click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), sample);
    checks.push({ name: "复制消息保留原始 Markdown 和 @ 文本", passed: true });
    const input = page.getByRole("textbox", { name: "引用验收输入" });
    await input.fill("新消息 @ponytail 和 @impeccable。");
    await page.locator("#send").click();
    await page.locator("article.user").last().locator(".message-mention").first().waitFor();
    assert.deepEqual(
      await page.locator("article.user").last().locator(".message-mention").allTextContents(),
      ["@ponytail", "@impeccable"],
    );
    checks.push({ name: "实际富文本输入后发送显示引用标签", passed: true });
    await page.reload();
    await page.locator("article.user").last().locator(".message-mention").first().waitFor();
    assert.equal(await page.locator("article.user").last().locator(".message-mention").count(), 2);
    checks.push({ name: "保存并重新加载消息后仍显示标签", passed: true });
    await page
      .locator("#message-sample")
      .getByRole("button", { name: "编辑", exact: true })
      .click();
    const edit = page.locator("#message-sample [contenteditable=true]");
    assert((await edit.textContent()).includes("@ponytail-review"));
    await page
      .locator("#message-sample")
      .getByRole("button", { name: "取消", exact: true })
      .click();
    await tags.first().waitFor();
    checks.push({ name: "编辑读取原文，取消后恢复标签展示", passed: true });
    await page.screenshot({ path: join(output, "mentions-light.png"), fullPage: true });
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await page.screenshot({ path: join(output, "mentions-dark.png"), fullPage: true });
    checks.push({ name: "明暗主题截图", passed: true });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      window.__qa.add("长引用 @" + "long-reference-".repeat(25) + "name 结束。");
    });
    await page.locator("#message-extra .message-mention").waitFor();
    const overflow = await page.evaluate(() => ({
      viewport: innerWidth,
      content: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
    }));
    assert(
      overflow.content <= overflow.viewport && overflow.body <= overflow.viewport,
      JSON.stringify(overflow),
    );
    await page.screenshot({ path: join(output, "mentions-narrow.png"), fullPage: true });
    checks.push({ name: "393px 窄屏长引用自动换行且无横向溢出", passed: true, ...overflow });
    assert.deepEqual(errors, []);
    await browser.close();
    browser = undefined;
  }
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const navigationContext = await browser.newContext();
  await navigationContext.addInitScript(await compileNativeScript("browser-navigation"));
  const navigationPage = await navigationContext.newPage();
  for (const name of ["self", "blank", "named", "base", "script", "frame", "redirect"]) {
    await navigationPage.goto(endpoint + "/source?case=" + name);
    const link =
      name === "frame"
        ? navigationPage.frameLocator("iframe").locator("#open")
        : navigationPage.locator("#open");
    await link.click();
    await navigationPage.waitForURL(endpoint + "/destination?case=" + name);
    assert.equal(navigationContext.pages().length, 1);
    if (name === "blank") {
      await navigationPage.goBack();
      assert.equal(navigationPage.url(), endpoint + "/source?case=blank");
    }
    browserChecks.push({ name: "Chromium 新窗口导航 " + name, passed: true });
  }
  await browser.close();
  browser = undefined;
  if (process.platform === "darwin" && !process.argv.includes("--skip-native")) {
    identifier = "studio.lumo.qa.message-references-" + Date.now();
    const config = join(temp, "tauri.qa.json");
    await writeFile(
      config,
      JSON.stringify({
        identifier,
        productName: "Lumo Message References QA",
        build: { beforeBuildCommand: "", frontendDist: site },
        bundle: { active: false, createUpdaterArtifacts: false },
        app: {
          windows: [
            {
              label: "main",
              title: "Lumo 引用与浏览器验收",
              width: 1100,
              height: 860,
              titleBarStyle: "Overlay",
              hiddenTitle: true,
            },
          ],
        },
      }),
    );
    await new Promise((done, reject) => {
      const compiler = spawn(
        process.execPath,
        [
          join(root, "node_modules/@tauri-apps/cli/tauri.js"),
          "build",
          "--debug",
          "--no-bundle",
          "--config",
          config,
        ],
        { cwd: join(root, "apps/desktop"), stdio: "inherit" },
      );
      compiler.on("error", reject);
      compiler.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
    });
    const binary = join(temp, "native-lumo");
    await copyFile(join(root, "apps/desktop/src-tauri/target/debug/lumo"), binary);
    native = spawn(binary, [], {
      stdio: "inherit",
      env: { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
    });
    result.native = await Promise.race([
      nativeDone,
      new Promise(
        (_, reject) =>
          (nativeTimer = setTimeout(() => reject(Error("native acceptance timeout")), 120_000)),
      ),
    ]);
    assert(result.native.passed, JSON.stringify(result.native));
    assert.equal(nativeChecks.length, 10);
    assert.equal(lastNavigation.name, "redirect");
  }
  result.passed = true;
  result.endpoint = endpoint;
  result.fixtureSite = site;
  result.checkedAt = new Date().toISOString();
  console.log(
    "PASS message references and native browser: " +
      JSON.stringify({ ui: checks.length, native: nativeChecks.length, endpoint, site }),
  );
} catch (error) {
  result.failure = String(error);
  throw error;
} finally {
  clearTimeout(nativeTimer);
  native?.kill();
  await browser?.close();
  await writeFile(join(output, "result.json"), JSON.stringify(result, null, 2));
  if (identifier)
    await rm(join(homedir(), ".lumo/instances", identifier), { recursive: true, force: true });
  if (!process.argv.includes("--serve") || !result.passed) {
    server.close();
    frameServer.close();
  } else console.log("Serving verified fixture at " + endpoint + " (Ctrl-C to stop)");
}
