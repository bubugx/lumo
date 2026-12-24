import { build } from "vite";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { PNG } from "pngjs";
import { verifyExperience } from "./acceptance-experience-checks.mjs";
const pngImage = new PNG({ width: 16, height: 16 });
pngImage.data.fill(255);
const png = PNG.sync.write(pngImage).toString("base64");
const output = resolve("work/canvas-label-archive-search-2026-11-13/design-browser/browser-build");
const screenshot = resolve(
  "work/canvas-label-archive-search-2026-11-13/design-browser/screenshots",
);
await mkdir(screenshot, { recursive: true });
const plugin = {
  id: "lumo.figma",
  path: "/qa/figma",
  enabled: true,
  manifest: JSON.parse(await readFile("plugins/figma/lumo.plugin.json", "utf8")),
  panelHtml: await readFile("plugins/figma/panel.html", "utf8"),
  script: await readFile("plugins/figma/index.js", "utf8"),
};
const designNode = {
  id: "1:2",
  name: "任务卡片",
  type: "FRAME",
  absoluteBoundingBox: { width: 360, height: 160 },
  layoutMode: "VERTICAL",
  itemSpacing: 12,
  paddingTop: 16,
  paddingRight: 16,
  paddingBottom: 16,
  paddingLeft: 16,
  cornerRadius: 12,
  fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }],
  children: [
    {
      id: "1:3",
      name: "标题",
      type: "TEXT",
      characters: "今天的计划",
      style: {
        fontFamily: "Inter",
        fontSize: 16,
        fontWeight: 600,
        lineHeightPx: 24,
      },
      fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }],
    },
    {
      id: "1:4",
      name: '<img onerror="window.pwned=1">',
      type: "TEXT",
      characters: "<script>window.pwned=1</script>",
      style: { fontSize: 12 },
    },
  ],
};
const designFile = {
  name: "待办事项设计",
  version: "v1",
  lastModified: "2026-11-03T10:00:00Z",
  document: {
    id: "0:0",
    type: "DOCUMENT",
    children: [
      {
        id: "0:1",
        name: "应用界面",
        type: "CANVAS",
        children: [{ id: "1:2", name: "任务卡片", type: "FRAME" }],
      },
    ],
  },
  styles: { body: { name: "正文" } },
};
const snapshot = {
  version: 1,
  agentStateVersion: 1,
  agents: [],
  profiles: [],
  roles: [],
  resources: [],
  plugins: [plugin],
  workspaces: [{ id: "a", name: "项目 A", path: "/qa/a" }],
  sessions: [
    {
      id: "qa",
      name: "验收会话",
      workspaceId: "a",
      agentId: "codex",
      mode: "single",
      roleIds: [],
      profileId: "",
      nativeIds: {},
      messages: [],
      status: "idle",
      created: 1,
    },
  ],
  activeSession: "qa",
  activeWorkspace: "a",
  page: "workbench",
  tool: "files",
  pluginId: "lumo.figma",
  pluginSurface: "tool",
  toolWidth: 1476,
  petEnabled: false,
};
await build({
  logLevel: "warn",
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true, minify: false },
  plugins: [
    {
      name: "conversation-native-fixtures",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
        if (source === "@tauri-apps/api/event") return "\0qa-events";
        if (source === "@tauri-apps/api/window" || source === "@tauri-apps/api/webview")
          return "\0qa-window";
      },
      load(id) {
        if (id === "\0qa-events")
          return `export const listen=async()=>()=>{};export const emit=async()=>{};export const emitTo=emit;`;
        if (id === "\0qa-window")
          return `export const getCurrentWindow=()=>({onDragDropEvent:async()=>()=>{},startDragging:async()=>{},minimize:async()=>{},toggleMaximize:async()=>{},hide:async()=>{}});export const getCurrentWebview=getCurrentWindow;`;
        if (id !== "\0qa-bridge") return;
        return `export const desktop=true;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const formatTime=v=>new Date(v).toLocaleTimeString('zh-CN');export const chooseDirectory=async()=>window.__pickedDirectory||null;export const chooseFile=async()=>window.__pickedFile||null;
  const snapshot=${JSON.stringify(snapshot)};window.__calls=[];const figmaFile=${JSON.stringify(designFile)},figmaNode=${JSON.stringify(designNode)};
  export async function call(command,args={}){
   window.__calls.push({command,args});
   if(command==='host_event_head')return 0;
   if(command==='host_event_replay')return {events:[],nextCursor:0,hasMore:false,snapshotRequired:false};
   if(command==='plugin_tool_runtime'){const response=await fetch('/runtime',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:args.action,args:args.args})});const data=await response.json();if(data.error)throw Error(data.error);return data.result;}
   if(command==='plugin_design'){const response=await fetch('/design',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:args.action,args:args.args})});const data=await response.json();if(data.error)throw Error(data.error);return data.result;}
   if(command==='plugin_figma'){
    if(args.action==='credential')return {token:localStorage.getItem('qa.figma.connected')==='true'?'qa-figma-token':''};
    if(args.action==='status')return {connected:localStorage.getItem('qa.figma.connected')==='true',name:'设计师'};
    if(args.action==='connect'){if(args.args.token!=='qa-figma-token')throw Error('Figma 访问被拒绝，请检查令牌和权限');localStorage.setItem('qa.figma.connected','true');return {connected:true,name:'设计师'};}
    if(args.action==='disconnect'){localStorage.removeItem('qa.figma.connected');return {connected:false};}
    if(args.action==='file'){if(window.__figmaLimit)throw Error('Figma 请求过于频繁，请在 180 秒后重试');return structuredClone({...figmaFile,version:window.__figmaVersion||'v1'});}
    if(args.action==='nodes'){const node=args.args.ids[0];return {version:window.__figmaVersion||'v1',styles:figmaFile.styles,nodes:{[node]:node==='1:2'?{document:window.__figmaLarge?{...structuredClone(figmaNode),children:[...structuredClone(figmaNode.children),...Array.from({length:105},(_,i)=>({id:'large:'+i,name:'更多图层'+i,type:'TEXT',characters:'同步后的文案'}))]}:structuredClone(figmaNode),styles:{body:{name:'节点正文'}},components:{card:{name:'任务组件'}}}:node==='0:1'?{document:{...structuredClone(figmaFile.document.children[0]),children:[structuredClone(figmaNode)]}}:null}};}
    if(args.action==='render')return {mime:args.args.format==='svg'?'image/svg+xml':'image/png',data:args.args.format==='svg'?btoa('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"></svg>'):${JSON.stringify(png)},format:args.args.format,nodeId:args.args.nodeId};
    if(args.action==='renders')return {images:Object.fromEntries(args.args.ids.map(id=>[id,{mime:'image/png',data:${JSON.stringify(png)},nodeId:id,format:'png'}]))};
   }
   if(command==='plugin_storage'){const key='qa.figma.storage.'+args.key;if(args.write){localStorage.setItem(key,JSON.stringify(args.value));return {ok:true};}return JSON.parse(localStorage.getItem(key)||'null');}
   if(command==='import_attachment')return {id:crypto.randomUUID(),name:args.name,path:'/qa/attachments/'+args.name,mime:args.name.endsWith('.png')?'image/png':'application/json',size:atob(args.data).length,preview:args.name.endsWith('.png')?'data:image/png;base64,'+args.data:undefined};
   if(command==='load_state')return JSON.parse(localStorage.getItem('qa.snapshot')||'null')||structuredClone(snapshot);if(command==='save_state'){localStorage.setItem('qa.snapshot',JSON.stringify(args.snapshot));await fetch('/snapshot',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(args.snapshot)});return;}
   if(command==='claim_onboarding')return false;
   if(command==='detect_agents')return args.agents.map(a=>({id:a.id,installed:['codex','cursor','claude'].includes(a.id)}));
   if(command==='library_directory')return '/qa/library';
   if(command==='detect_project_apps')return [{id:'vscode',name:'VS Code',kind:'editor'}];
   if(command==='task_checkpoint_restores'||command==='task_checkpoint_seed_pending'||command==='terminal_list'||command==='scan_resources'||command==='agent_commands'||command==='notification_channels')return [];
   if(command==='discover_agent_models') {
    await new Promise(r=>setTimeout(r,200));
    if(args.agent.id!=='codex')return [{id:'auto',name:'自动',isDefault:true},{id:'model-b',name:'模型 B'}];
    return [
      {id:'model-a',name:'模型 A',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],defaultReasoningEffort:'high'},
      ...Array.from('BCDEF',name=>({id:'model-'+name.toLowerCase(),name:'模型 '+name})),
    ];
   }
   if(command==='workspace_target')return {path:'/qa/files',filePath:args.path,name:args.path.split('/').pop()};
   if(command==='project_git_info')return {repository:true,branch:'main'};
   if(command==='git_changes')return {repository:true,branch:'main',files:window.__changed?[{path:'src/main.ts',status:'M',additions:7,deletions:1,fingerprint:'after'}]:[]};
   if(command==='list_workspace_files')return args.path==='src'?[{name:'main.ts',path:'src/main.ts',directory:false}]:[{name:'src',path:'src',directory:true}];
   if(command==='file_preview_access')return {editable:true};if(['read_workspace_file','read_preview_file'].includes(command))return 'export const answer = 42;\\n';
   if(command==='git_file_original')return 'export const answer = 1;\\n';
   if(command==='client_update_check')return {phase:'latest',currentVersion:'0.1.13',downloaded:0};
   if(command==='steer_agent'){if(window.__steerUnsupported)throw Error('unsupported');return;}
   if(command==='stop_agent'){setTimeout(()=>window.__qa.event({sessionId:'qa',runId:args.runId,kind:'done',data:{status:'cancelled'}}),20);return;}
   if(command==='run_agent'){
    window.__request=args.request;
    if(window.__autoComplete)setTimeout(()=>{window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'text',data:{id:'answer',text:'执行完成'}});window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'done',data:{status:'completed'}});},60);
    return;
   }
   return null;
  }`;
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx"))
          return (
            code +
            `\nimport{useHub,handleEvent}from'./lib/store';import{openToolActivity}from'./lib/tool-navigation';window.__qa={hub:useHub,event:handleEvent,openToolActivity};`
          );
      },
    },
  ],
});
const qaRoot = resolve(
  "work/canvas-label-archive-search-2026-11-13/design-browser/native-" + randomUUID(),
);
const native = spawn(
  "cargo",
  [
    "test",
    "--manifest-path",
    "apps/desktop/src-tauri/Cargo.toml",
    "--lib",
    "design::tests::fixture_rpc",
    "--",
    "--exact",
    "--ignored",
    "--nocapture",
  ],
  {
    cwd: process.cwd(),
    env: { ...process.env, LUMO_DESIGN_QA_ROOT: qaRoot },
    stdio: ["pipe", "pipe", "pipe"],
  },
);
const requests = new Map();
let readyResolve, readyReject;
const ready = new Promise((resolve, reject) => {
  readyResolve = resolve;
  readyReject = reject;
});
let nativeLog = "";
native.stderr.on("data", (b) => (nativeLog += b));
native.on("exit", (code) => {
  if (code) readyReject(Error(nativeLog));
  for (const p of requests.values()) p.reject(Error("Native fixture exited"));
});
createInterface({ input: native.stdout }).on("line", (line) => {
  if (line.includes("DESIGN_QA_READY")) readyResolve();
  const i = line.indexOf("DESIGN_QA {");
  if (i < 0) return;
  const message = JSON.parse(line.slice(i + 10));
  const p = requests.get(message.id);
  if (p) {
    requests.delete(message.id);
    void (message.error ? p.reject(Error(message.error)) : p.resolve(message.result));
  }
});
await ready;
const rpc = (action, args = {}, source = "user") =>
  new Promise((resolve, reject) => {
    const id = randomUUID();
    requests.set(id, { resolve, reject });
    native.stdin.write(JSON.stringify({ id, action, args, source }) + "\n");
  });
await writeFile(resolve(qaRoot, "workspace.json"), JSON.stringify(snapshot));
const exportsSaved = [];
const server = createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/snapshot") {
    let body = "";
    for await (const chunk of req) body += chunk;
    await writeFile(resolve(qaRoot, "workspace.json"), JSON.stringify(JSON.parse(body)));
    res.end("{}");
    return;
  }
  if (req.method === "POST" && req.url === "/runtime") {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { action, args } = JSON.parse(body);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result: await rpc("tools." + action, args) }));
    } catch (e) {
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }
  if (req.method === "POST" && req.url === "/design") {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { action, args } = JSON.parse(body);
      let result;
      if (action === "export") {
        const name = args.name.replace(/[^a-zA-Z0-9._-]/g, "_");
        await writeFile(resolve(qaRoot, "../" + name), Buffer.from(args.data, "base64"));
        exportsSaved.push({
          name,
          bytes: Buffer.from(args.data, "base64").length,
        });
        result = { saved: true, name };
      } else result = await rpc(action, args);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result }));
    } catch (e) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  try {
    let path = resolve(output, "." + new URL(req.url, "http://localhost").pathname);
    if (path === output) path = resolve(output, "index.html");
    if (!path.startsWith(output + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(path)] ||
        "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await (process.env.LUMO_QA_WEBKIT === "1" ? webkit : chromium).launch({
  ...(process.env.LUMO_QA_WEBKIT === "1" ? {} : { channel: "chrome" }),
  headless: true,
});
const checks = [],
  errors = [];
const pass = (s) => {
  checks.push(s);
  console.log("PASS", s);
};
try {
  const page = await browser.newPage({
    viewport: { width: 1560, height: 1000 },
  });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack);
  });
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem("lumo.telemetry", "false");
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.__qa?.hub.getState().ready);
  if (process.env.LUMO_QA_ONLY_EXPERIENCE !== "1") {
    assert.equal(
      await page.locator(".navigation-rail button").filter({ hasText: "Design" }).count(),
      0,
    );
    const separator = page.getByRole("separator", { name: "调整工具面板宽度" });
    await separator.focus();
    await separator.press("End");
    await page.locator(".app-shell.tools-expanded").waitFor();
    assert.equal(await page.locator(".main-shell").isVisible(), false);
    await separator.press("Home");
    await page.waitForFunction(() => !document.querySelector(".app-shell.tools-expanded"));
    assert.equal(await page.locator(".main-shell").isVisible(), true);
    await separator.press("End");
    pass("右侧工具可占满会话区域并恢复，Design 仅保留工具入口");
    await page.getByRole("button", { name: "Design", exact: true }).click();
    const frame = page.frameLocator('iframe[title="Design"]');
    await frame.getByRole("heading", { name: "把想法放上画布。" }).waitFor();
    await page.screenshot({ path: resolve(screenshot, "01-home.png") });
    await frame.getByRole("button", { name: "新建设计项目", exact: true }).click();
    await frame.getByLabel("项目名称", { exact: true }).fill("浏览器与真实存储验收");
    await frame.getByRole("button", { name: "起步模板", exact: false }).click();
    await frame.getByRole("button", { name: "创建项目", exact: true }).click();
    await frame.locator(".save-indicator").filter({ hasText: "已保存" }).waitFor();
    let list = await rpc("list"),
      doc = await rpc("get", { projectId: list[0].id });
    const id = doc.id;
    assert.equal(Object.keys(doc.nodes).length, 10);
    assert.equal(doc.name, "浏览器与真实存储验收");
    pass("真实 PluginHost 与 SQLite 创建完整模板");
    await page.screenshot({ path: resolve(screenshot, "01-template.png") });
    const title = Object.values(doc.nodes).find((n) => n.name === "主标题");
    await frame.locator(".layer-name").filter({ hasText: "主标题" }).click();
    await frame.getByLabel("X", { exact: true }).fill("120");
    await frame.getByLabel("X", { exact: true }).press("Enter");
    await frame.locator(".save-indicator").filter({ hasText: "已保存 · v2" }).waitFor();
    doc = await rpc("get", { projectId: id });
    assert.equal(doc.nodes[title.id].x, 120);
    await frame.getByRole("button", { name: "撤销 ⌘Z", exact: true }).click();
    await frame.locator(".save-indicator").filter({ hasText: "已保存 · v3" }).waitFor();
    doc = await rpc("get", { projectId: id });
    assert.equal(doc.nodes[title.id].x, 72);
    await frame.getByRole("button", { name: "重做 ⇧⌘Z", exact: true }).click();
    await frame.locator(".save-indicator").filter({ hasText: "已保存 · v4" }).waitFor();
    assert.equal((await rpc("get", { projectId: id })).nodes[title.id].x, 120);
    pass("属性写入、撤销和重做在真实数据库中一致");
    const inputStyle = await frame.getByLabel("X", { exact: true }).evaluate((n) => ({
      h: n.getBoundingClientRect().height,
      outline: getComputedStyle(n).outlineStyle,
      shadow: getComputedStyle(n).boxShadow,
    }));
    assert.ok(inputStyle.h <= 26);
    assert.equal(inputStyle.outline, "none");
    assert.equal(inputStyle.shadow, "none");
    const toolbarBox = await frame.getByRole("toolbar", { name: "画布工具" }).boundingBox(),
      canvasBox = await frame.getByLabel("设计画布", { exact: true }).boundingBox();
    assert.ok(toolbarBox.y > canvasBox.y + canvasBox.height / 2);
    pass("紧凑表单无额外聚焦边框，工具栏位于画布底部");

    // Move through real pointer events, then resize through the selected-node handle.
    const node = frame.locator(`[data-node-id="${title.id}"]`),
      box = await node.boundingBox();
    await page.mouse.move(box.x + 30, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 55, box.y + 35, { steps: 5 });
    await page.mouse.up();
    await frame.locator(".save-indicator").filter({ hasText: "已保存 · v5" }).waitFor();
    doc = await rpc("get", { projectId: id });
    assert.ok(doc.nodes[title.id].x > 120);
    pass("画布拖动通过宿主保存图层位置");
    await frame.getByRole("button", { name: "复制图层 ⌘D", exact: true }).click();
    await frame.locator(".save-indicator").filter({ hasText: "已保存 · v6" }).waitFor();
    assert.equal(Object.keys((await rpc("get", { projectId: id })).nodes).length, 11);
    pass("复制图层生成独立节点");
    // An external writer represents an Agent using the same native store.
    doc = await rpc("get", { projectId: id });
    await rpc(
      "apply",
      {
        projectId: id,
        expectedRevision: doc.revision,
        commandId: randomUUID(),
        operations: [{ op: "update", id: title.id, props: { text: "Agent 与你一起设计" } }],
      },
      "agent",
    );
    await frame.locator(".scene-svg").getByText("Agent 与你一起设计", { exact: true }).waitFor();
    await frame.locator(".agent-construction").waitFor();
    pass("宿主确认的 Agent 修改自动同步并显示构建动画");
    await frame.locator(".layer-name").filter({ hasText: "主标题" }).first().click();
    await frame.getByLabel("文本内容", { exact: true }).fill("尚未提交的编辑");
    doc = await rpc("get", { projectId: id });
    await rpc("apply", {
      projectId: id,
      expectedRevision: doc.revision,
      commandId: randomUUID(),
      operations: [{ op: "update", id: title.id, props: { text: "保留 Agent 的最新修改" } }],
    });
    await frame.getByLabel("文本内容", { exact: true }).press("Tab");
    await frame.getByRole("alert").filter({ hasText: "版本冲突" }).waitFor();
    assert.equal(
      (await rpc("get", { projectId: id })).nodes[title.id].text,
      "保留 Agent 的最新修改",
    );
    await frame.getByRole("button", { name: "读取最新版本", exact: true }).click();
    pass("编辑期间版本变化不会覆盖 Agent 最新修改");
    await frame.locator(".layer-name").filter({ hasText: "品牌" }).first().click();
    const contextsBefore = await page.evaluate(
      () => (window.__qa.hub.getState().sessions[0].pluginContexts || []).length,
    );
    await frame
      .getByRole("button", { name: "选择页面或节点加入对话", exact: true })
      .first()
      .click();
    assert.equal(
      await page.evaluate(
        () => (window.__qa.hub.getState().sessions[0].pluginContexts || []).length,
      ),
      contextsBefore,
    );
    await frame.getByLabel("设计画布", { exact: true }).press("Escape");
    assert.equal(await frame.locator(".agent-picking").count(), 0);
    await frame
      .getByRole("button", { name: "选择页面或节点加入对话", exact: true })
      .first()
      .click();
    const targetNode = frame.locator(`[data-node-id="${title.id}"]`);
    await targetNode.hover({ position: { x: 2, y: 2 } });
    assert.equal(await frame.locator(`[data-agent-pick-outline="${title.id}"]`).count(), 1);
    const beforePick = await rpc("get", { projectId: id });
    await targetNode.click({ position: { x: 2, y: 2 } });
    const contexts = await page.evaluate(
      () => window.__qa.hub.getState().sessions[0].pluginContexts,
    );
    assert.equal(contexts.length, 1);
    assert.equal(contexts[0].scope.access, "write");
    assert.equal(contexts[0].scope.projectId, id);
    assert.equal(contexts[0].scope.nodeId, title.id);
    assert.equal(await frame.locator(".agent-picking").count(), 0);
    assert.equal((await rpc("get", { projectId: id })).revision, beforePick.revision);
    assert.equal(await frame.getByRole("dialog").count(), 0);
    assert.equal(
      await page.evaluate(() => window.__calls.filter((c) => c.command === "run_agent").length),
      0,
    );
    pass(
      "先启用 Agent 选择模式，再悬停高亮并点击节点加入对话；Esc 可取消，选择过程不修改文档或启动 Agent",
    );
    await frame
      .getByRole("button", { name: "选择页面或节点加入对话", exact: true })
      .first()
      .click();
    await frame.locator(".scene-svg").hover({ position: { x: 5, y: 5 } });
    await frame.locator(".agent-pick-page").waitFor();
    await frame.locator(".scene-svg").click({ position: { x: 5, y: 5 } });
    let pageContexts = await page.evaluate(
      () => window.__qa.hub.getState().sessions[0].pluginContexts,
    );
    assert.equal(pageContexts.at(-1).scope.nodeId, beforePick.pageIds[0]);
    await frame
      .getByRole("button", { name: "选择页面或节点加入对话", exact: true })
      .first()
      .click();
    await frame.locator(".layer-name").filter({ hasText: "品牌" }).first().click();
    pageContexts = await page.evaluate(() => window.__qa.hub.getState().sessions[0].pluginContexts);
    assert.equal(
      pageContexts.at(-1).scope.nodeId,
      Object.values(beforePick.nodes).find((n) => n.name === "品牌").id,
    );
    assert.equal((await rpc("get", { projectId: id })).revision, beforePick.revision);
    pass("选择模式支持直接点画布空白引用整页，也支持从图层列表点选目标，无查看或编辑权限弹窗");
    await page.mouse.move(10, 10);
    assert.equal(await frame.locator("[data-node-label]").count(), 0);
    await targetNode.hover({ position: { x: 2, y: 2 } });
    assert.equal(await frame.locator("[data-node-label]").count(), 0);
    assert.equal(await targetNode.locator("title").count(), 0);
    await page.mouse.move(10, 10);
    pass("画布节点名称始终隐藏，包括悬停名称和原生 tooltip；导入和选择识别入口使用图标");
    const jobId = randomUUID();
    await rpc("tools.enqueue", {
      sessionId: "qa",
      commandId: jobId,
      request: {
        tool: "export",
        input: { format: "fig" },
        scope: contexts[0].scope,
        reference: contexts[0].id,
        readOnly: true,
      },
    });
    let exported;
    for (let attempt = 0; attempt < 40; attempt++) {
      exported = await rpc("tools.receipt", {
        sessionId: "qa",
        commandId: jobId,
      });
      if (exported) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(exported.projectId, id);
    assert.ok(Buffer.from(exported.data, "base64").length > 1000);
    pass("通用插件工具通过后台沙箱、持久化队列和真实回执导出 .fig");
    const previewId = randomUUID();
    const pageRef = pageContexts.find((c) => c.scope.nodeId === beforePick.pageIds[0]);
    await rpc("tools.enqueue", {
      sessionId: "qa",
      commandId: previewId,
      request: {
        tool: "preview",
        input: {},
        scope: pageRef.scope,
        reference: pageRef.id,
        readOnly: true,
      },
    });
    let preview;
    for (let attempt = 0; attempt < 60; attempt++) {
      preview = await rpc("tools.receipt", { sessionId: "qa", commandId: previewId });
      if (preview) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(preview.mime, "image/png");
    assert.equal(preview.revision, beforePick.revision);
    assert.ok(preview.width > 100);
    assert.ok(preview.inspectedNodes > 0);
    assert.ok(Array.isArray(preview.issues));
    const previewBytes = Buffer.from(preview.data, "base64");
    assert.ok(previewBytes.length > 2000);
    PNG.sync.read(previewBytes);
    await writeFile(resolve(screenshot, "10-native-preview.png"), previewBytes);
    await writeFile(
      resolve(screenshot, "10-preview-report.json"),
      JSON.stringify({ ...preview, data: undefined }, null, 2),
    );
    pass("本机真实设计预览通过后台队列返回 PNG、当前 revision 与布局检查，可供 Agent 看图验收");

    await page.evaluate(() =>
      window.__qa.hub.getState().update({
        page: "workbench",
        pluginId: "lumo.figma",
        pluginSurface: "tool",
        tool: "files",
      }),
    );
    await frame.locator(".save-indicator").waitFor();
    await frame.getByRole("button", { name: "导出设计稿", exact: true }).click();
    await frame.getByRole("button", { name: "Figma 文件", exact: false }).click();
    await frame.getByRole("dialog").waitFor({ state: "hidden" });
    assert.ok(exportsSaved.some((e) => e.name.endsWith(".fig") && e.bytes > 1000));
    await frame.getByRole("button", { name: "导出设计稿", exact: true }).click();
    await frame.getByRole("button", { name: "Sketch 文件", exact: false }).click();
    await frame.getByRole("dialog").waitFor({ state: "hidden" });
    assert.ok(exportsSaved.some((e) => e.name.endsWith(".sketch")));
    pass("导出真实 .fig 与 .sketch 字节，输出落盘");
    await page.screenshot({ path: resolve(screenshot, "02-studio-light.png") });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
      window.dispatchEvent(new Event("lumo:theme-change"));
    });
    await page.screenshot({ path: resolve(screenshot, "03-studio-dark.png") });
    await page.setViewportSize({ width: 900, height: 850 });
    assert.ok(
      await frame.locator(".design-studio").evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
    );
    await page.screenshot({ path: resolve(screenshot, "04-compact.png") });
    pass("亮暗主题与窄窗口画布没有横向溢出");
    await page.setViewportSize({ width: 1560, height: 1000 });
    await page.reload();
    await page.waitForFunction(() => window.__qa?.hub.getState().ready);
    await page.evaluate(() =>
      window.__qa.hub.getState().update({
        page: "workbench",
        tool: "browser",
        pluginId: "",
        pluginSurface: "",
        toolWidth: 1476,
      }),
    );
    await page.getByRole("button", { name: "Design", exact: true }).click();

    await frame.getByRole("heading", { name: "所有设计稿", exact: false }).waitFor();
    await frame.getByLabel("搜索设计稿").fill("浏览器与真实存储验收");
    await frame
      .getByRole("button", {
        name: "打开设计稿 浏览器与真实存储验收",
        exact: true,
      })
      .click();
    await frame.locator(".save-indicator").filter({ hasText: "已保存" }).waitFor();
    assert.ok(
      await frame.locator(".scene-svg").getByText("保留 Agent 的最新修改", { exact: true }).count(),
    );
    pass("启动默认管理台，搜索并打开持久化项目");
    await frame.getByRole("button", { name: "返回项目管理台", exact: true }).click();
    await frame.locator(".studio-home").waitFor();
    // Import SVG through the file input and verify it remains geometry rather than an image.
    await frame
      .locator("input[type=file]")
      .first()
      .setInputFiles({
        name: "safe.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><script>window.pwned=1</script><g transform="translate(20 30)"><rect width="160" height="80" rx="12" fill="#5267df"/><text x="0" y="130" fill="#182231">SVG 可编辑</text></g></svg>',
        ),
      });
    await frame.locator(".project-title").filter({ hasText: "safe" }).waitFor();
    list = await rpc("list");
    const imported = await rpc("get", { projectId: list[0].id });
    assert.ok(Object.values(imported.nodes).some((n) => n.type === "VECTOR"));
    assert.ok(Object.values(imported.nodes).some((n) => n.text === "SVG 可编辑"));
    assert.equal(await frame.locator("body").evaluate(() => window.pwned), undefined);
    pass("SVG 安全重建为可编辑路径和文字");
    await frame.locator(".lumo-message").filter({ hasText: "已导入 safe.svg" }).waitFor();
    await frame.getByRole("button", { name: "返回项目管理台", exact: true }).click();
    await frame.getByRole("heading", { name: "所有设计稿", exact: false }).waitFor();
    await frame.getByLabel("搜索设计稿").fill("");
    await frame.getByRole("button", { name: "移除设计稿 safe", exact: true }).click();
    await frame.getByRole("button", { name: "确认删除", exact: true }).click();
    await frame.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal((await rpc("list")).length, 1);
    pass("项目删除有确认并清理真实数据库记录");
    for (const suffix of [".fig", ".sketch"]) {
      const saved = exportsSaved.find((e) => e.name.endsWith(suffix));
      await frame
        .locator("input[type=file]")
        .first()
        .setInputFiles(resolve(qaRoot, "../" + saved.name));
      await frame
        .locator(".lumo-message")
        .filter({ hasText: "已导入 " + saved.name })
        .waitFor();
      const latest = (await rpc("list"))[0],
        design = await rpc("get", { projectId: latest.id });
      assert.equal(Object.keys(design.nodes).length, 11);
      assert.ok(
        Object.values(design.nodes).some(
          (n) => n.type === "TEXT" && n.text === "保留 Agent 的最新修改",
        ),
      );
      await frame.getByRole("button", { name: "返回项目管理台", exact: true }).click();
    }
    pass("导出的 .fig / .sketch 通过隔离 Worker 重新导入并写入真实存储");
    await frame
      .locator("input[type=file]")
      .first()
      .setInputFiles({
        name: "pixel.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
    await frame.locator(".lumo-message").filter({ hasText: "已导入 pixel.png" }).waitFor();
    const imageProject = await rpc("get", {
      projectId: (await rpc("list"))[0].id,
    });
    assert.ok(Object.values(imageProject.nodes).some((n) => n.type === "IMAGE" && n.width === 16));
    pass("图片导入保留素材与实际尺寸");
    await frame.getByRole("button", { name: "返回项目管理台", exact: true }).click();
    await frame
      .getByRole("button", { name: "打开设计稿 浏览器与真实存储验收", exact: true })
      .click();
    await frame.locator(".layer-name").filter({ hasText: "主要按钮" }).click();
    doc = await rpc("get", { projectId: id });
    const layoutNode = Object.values(doc.nodes).find((n) => n.name === "主要按钮");
    await frame.getByLabel("左", { exact: true }).fill("28");
    await frame.getByLabel("左", { exact: true }).press("Enter");
    await frame
      .locator(".save-indicator")
      .filter({ hasText: "已保存 · v" + (doc.revision + 1) })
      .waitFor();
    await frame.getByLabel("高度模式", { exact: true }).click();
    await frame.getByRole("option", { name: "包裹 Hug", exact: true }).click();
    await frame
      .locator(".save-indicator")
      .filter({ hasText: "已保存 · v" + (doc.revision + 2) })
      .waitFor();
    const flexDoc = await rpc("get", { projectId: id });
    assert.equal(flexDoc.nodes[layoutNode.id].paddingLeft, 28);
    assert.equal(flexDoc.nodes[layoutNode.children[0]].x, 28);
    assert.equal(flexDoc.nodes[layoutNode.id].heightSizing, "hug");
    assert.equal(
      flexDoc.nodes[layoutNode.id].height,
      flexDoc.nodes[layoutNode.children[0]].height + 32,
    );
    await page.screenshot({ path: resolve(screenshot, "05-flex-inspector.png") });
    await frame.getByRole("button", { name: "返回项目管理台", exact: true }).click();
    await page.screenshot({ path: resolve(screenshot, "06-project-manager.png") });
    pass("Flex 检查器的独立内边距和包裹尺寸通过界面保存并改变实际节点几何");

    await frame
      .getByRole("button", { name: "打开设计稿 浏览器与真实存储验收", exact: true })
      .click();
    assert.equal(await frame.getByRole("button", { name: "新建项目", exact: true }).count(), 0);
    assert.equal(await frame.locator(".project-title button").count(), 0);
    await frame.getByRole("button", { name: "资源", exact: true }).click();
    await frame.getByRole("button", { name: "星形", exact: true }).click();
    await frame.locator(".save-indicator").filter({ hasText: "已保存" }).waitFor();
    let featureDoc = await rpc("get", { projectId: id });
    const star = Object.values(featureDoc.nodes).find((n) => n.name === "星形");
    assert.ok(star?.path);
    assert.equal(
      await frame.getByRole("toolbar", { name: "画布工具", exact: true }).isVisible(),
      true,
    );
    await frame.getByRole("button", { name: "编辑锚点与曲线", exact: true }).click();
    const handle = frame.locator(`[data-path-handle^="${star.id}-"]`).first();
    const hb = await handle.boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2 + 12, hb.y + hb.height / 2 + 8, { steps: 5 });
    await page.mouse.up();
    await frame
      .locator(".save-indicator")
      .filter({ hasText: "已保存 · v" + (featureDoc.revision + 1) })
      .waitFor();
    featureDoc = await rpc("get", { projectId: id });
    assert.notEqual(featureDoc.nodes[star.id].path, star.path);
    pass("资源区可直接插入矢量形状，锚点拖动写入真实 SVG 路径；切换资源页工具栏仍可用");
    await frame.getByRole("button", { name: "删除图层", exact: true }).hover();
    await frame.getByRole("tooltip").filter({ hasText: "删除图层" }).waitFor();
    await page.mouse.move(10, 10);
    await frame.getByRole("button", { name: "设计系统", exact: true }).click();
    await frame.getByRole("button", { name: "新增设计样式", exact: true }).click();
    await frame.getByLabel("样式名称", { exact: true }).fill("color.qa");
    await frame.getByLabel("样式色值", { exact: true }).fill("#33aa77");
    await frame.getByRole("button", { name: "保存样式", exact: true }).click();
    await frame.getByRole("button", { name: "应用样式 color.qa", exact: true }).click();
    await frame
      .locator(".save-indicator")
      .filter({ hasText: "已保存 · v" + (featureDoc.revision + 2) })
      .waitFor();
    featureDoc = await rpc("get", { projectId: id });
    assert.equal(featureDoc.nodes[star.id].fill, "#33aa77");
    await frame.getByRole("button", { name: "编辑样式 color.qa", exact: true }).click();
    await frame.getByLabel("样式色值", { exact: true }).fill("#6633aa");
    await frame.getByRole("button", { name: "保存样式", exact: true }).click();
    await frame.getByRole("button", { name: "删除样式 color.qa", exact: true }).click();
    await frame
      .locator(".save-indicator")
      .filter({ hasText: "已保存 · v" + (featureDoc.revision + 2) })
      .waitFor();
    assert.equal(
      (await rpc("get", { projectId: id })).tokens.some((t) => t.name === "color.qa"),
      false,
    );
    pass("设计样式无需 JSON 即可创建、编辑、应用和删除，图标显示真实 hover 说明");
    await page.screenshot({ path: resolve(screenshot, "07-design-system.png") });
    await frame.getByRole("button", { name: "图层", exact: true }).click();
    await frame.locator(".design-canvas").focus();
    await frame.locator(".design-canvas").press("p");
    const cb = await frame.locator(".design-canvas").boundingBox();
    const px = cb.x + cb.width * 0.6,
      py = cb.y + cb.height * 0.65;
    await page.mouse.click(px, py);
    await page.mouse.move(px + 60, py - 70);
    await page.mouse.down();
    await page.mouse.move(px + 85, py - 50, { steps: 5 });
    await page.mouse.up();
    await page.mouse.click(px + 120, py + 10);
    await frame.getByRole("button", { name: "闭合路径", exact: true }).click();
    await frame.locator(".save-indicator").filter({ hasText: "已保存" }).waitFor();
    featureDoc = await rpc("get", { projectId: id });
    const drawn = Object.values(featureDoc.nodes).find((n) => n.name === "钢笔路径");
    assert.match(drawn.path, /C/);
    assert.match(drawn.path, /Z/);
    pass("钢笔通过实际鼠标点击与拖动创建闭合贝塞尔曲线并保存");
    await frame.locator(".design-canvas").press("Escape");
    const beforePaste = featureDoc.revision;
    await frame.locator(".design-canvas").evaluate((el) => {
      const data = new DataTransfer();
      data.setData(
        "text/plain",
        '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><path d="M 0 0 L 60 0 L 30 60 Z" fill="#ff0000"/></svg>',
      );
      el.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await frame
      .locator(".save-indicator")
      .filter({ hasText: "已保存 · v" + (beforePaste + 1) })
      .waitFor();
    featureDoc = await rpc("get", { projectId: id });
    assert.ok(Object.values(featureDoc.nodes).some((n) => n.name === "剪贴板 SVG"));
    await frame.locator(".design-canvas").evaluate((el) => {
      const data = new DataTransfer();
      data.setData("text/html", '<meta data-figma="figmeta" content="private"/>');
      el.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await frame.getByText("Figma 原生剪贴板使用专有数据", { exact: false }).waitFor();
    assert.equal((await rpc("get", { projectId: id })).revision, featureDoc.revision);
    pass("SVG 剪贴板重建为可编辑图层；不支持的 Figma 专有剪贴板提示真实边界并保留文档");
    await page.screenshot({ path: resolve(screenshot, "08-vector-editor.png") });
    const frameNode = Object.values(featureDoc.nodes).find((n) => n.name === "桌面 · 1440");
    await rpc("apply", {
      projectId: id,
      expectedRevision: featureDoc.revision,
      commandId: randomUUID(),
      operations: [
        {
          op: "create",
          id: "marquee-a",
          type: "RECTANGLE",
          parentId: frameNode.id,
          props: { name: "框选 A", x: 20, y: 800, width: 60, height: 40, fill: "#ff0000" },
        },
        {
          op: "create",
          id: "marquee-b",
          type: "RECTANGLE",
          parentId: frameNode.id,
          props: { name: "框选 B", x: 110, y: 800, width: 60, height: 40, fill: "#0000ff" },
        },
      ],
    });
    await frame
      .locator(".save-indicator")
      .filter({ hasText: "已保存 · v" + (featureDoc.revision + 1) })
      .waitFor();
    await frame.locator(".design-canvas").focus();
    await frame.locator(".design-canvas").press("Escape");
    const points = await frame.locator(`[data-node-id="${frameNode.id}"]`).evaluate((el) => {
      const m = el.getScreenCTM();
      return [
        { x: 10, y: 780 },
        { x: 190, y: 850 },
      ].map((p) => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }));
    });
    const iframeBounds = await page.locator('iframe[title="Design"]').boundingBox();
    await page.mouse.move(points[0].x + iframeBounds.x, points[0].y + iframeBounds.y);
    await page.mouse.down();
    await page.mouse.move(points[1].x + iframeBounds.x, points[1].y + iframeBounds.y, { steps: 8 });
    assert.equal(await frame.locator(".marquee-selection").count(), 1);
    await page.mouse.up();
    assert.equal(await frame.locator(".layer.selected").count(), 2);
    assert.match((await frame.locator(".layer.selected").allTextContents()).join(" "), /框选 A/);
    assert.match((await frame.locator(".layer.selected").allTextContents()).join(" "), /框选 B/);
    pass("从画框内部空白区域拖动框选两个子节点，无文档写入");
    await page.screenshot({ path: resolve(screenshot, "09-marquee.png") });
    await frame.getByRole("button", { name: "返回项目管理台", exact: true }).click();
  }
  await verifyExperience(page, pass, screenshot, png);
  assert.deepEqual(errors, []);
  await writeFile(
    resolve("work/canvas-label-archive-search-2026-11-13/design-browser/browser-results.json"),
    JSON.stringify(
      {
        passed: true,
        checks,
        errors,
        exportsSaved,
        boundaries:
          "Chrome + 真实 PluginHost + 原生 SQLite 存储；原生文件选择器和 Figma 网络为替身；没有在 Figma/Sketch 官方应用中验证导入。",
      },
      null,
      2,
    ),
  );
} catch (e) {
  console.error("QA_ERRORS", errors);
  const page = browser.contexts()[0]?.pages()[0];
  if (page) {
    await page.screenshot({ path: resolve(screenshot, "failure.png") });
    for (const f of page.frames())
      console.error(
        "FRAME",
        await f
          .locator("body")
          .innerText()
          .then((t) => t.slice(-3000))
          .catch(() => ""),
      );
  }
  throw e;
} finally {
  await browser.close();
  server.close();
  native.stdin.end();
}
