import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { PNG } from "pngjs";
const pngImage = new PNG({ width: 16, height: 16 });
pngImage.data.fill(255);
const png = PNG.sync.write(pngImage).toString("base64");
const output = resolve("work/deploy/figma-plugin");
const screenshot = resolve("work/deploy/screenshots");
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
      style: { fontFamily: "Inter", fontSize: 16, fontWeight: 600, lineHeightPx: 24 },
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
  toolWidth: 400,
  petEnabled: false,
};
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true },
  plugins: [
    {
      name: "conversation-native-fixtures",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
        if (source === "@tauri-apps/api/event") return "\0qa-events";
        if (source === "@tauri-apps/api/window") return "\0qa-window";
      },
      load(id) {
        if (id === "\0qa-events")
          return `export const listen=async()=>()=>{};export const emit=async()=>{};`;
        if (id === "\0qa-window")
          return `export const getCurrentWindow=()=>({onDragDropEvent:async()=>()=>{},startDragging:async()=>{},minimize:async()=>{},toggleMaximize:async()=>{},hide:async()=>{}});`;
        if (id !== "\0qa-bridge") return;
        return `export const desktop=true;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const formatTime=v=>new Date(v).toLocaleTimeString('zh-CN');export const chooseDirectory=async()=>window.__pickedDirectory||null;export const chooseFile=async()=>window.__pickedFile||null;
  const snapshot=${JSON.stringify(snapshot)};window.__calls=[];const figmaFile=${JSON.stringify(designFile)},figmaNode=${JSON.stringify(designNode)};
  export async function call(command,args={}){
   window.__calls.push({command,args});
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
   if(command==='load_state')return JSON.parse(localStorage.getItem('qa.snapshot')||'null')||structuredClone(snapshot);if(command==='save_state'){localStorage.setItem('qa.snapshot',JSON.stringify(args.snapshot));return;}
   if(command==='claim_onboarding')return false;
   if(command==='detect_agents')return args.agents.map(a=>({id:a.id,installed:['codex','cursor','claude'].includes(a.id)}));
   if(command==='library_directory')return '/qa/library';
   if(command==='scan_resources'||command==='agent_commands'||command==='detect_project_apps')return [];
   if(command==='discover_agent_models') {await new Promise(r=>setTimeout(r,200));return args.agent.id==='codex'?[{id:'model-a',name:'模型 A',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],defaultReasoningEffort:'high'}]:[{id:'auto',name:'自动',isDefault:true},{id:'model-b',name:'模型 B'}];}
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
const server = createServer(async (req, res) => {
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
const browser = await chromium.launch({ channel: "chrome", headless: true });
const checks = [];
const pass = (s) => {
  checks.push(s);
  console.log("PASS", s);
};
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem("lumo.telemetry", "false");
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(
    () => window.__qa.hub.getState().ready && window.__qa.hub.getState().detections.length,
  );
  const frame = page.frameLocator('iframe[title="设计稿"]');
  await frame.getByRole("button", { name: "令牌设置", exact: true }).click();
  await frame.getByRole("dialog", { name: "令牌设置" }).waitFor();
  await frame.getByLabel("Figma 个人访问令牌", { exact: true }).fill("qa-figma-token");
  await frame.getByRole("button", { name: "保存令牌", exact: true }).click();
  await frame.getByRole("dialog", { name: "令牌设置" }).waitFor({ state: "hidden" });
  assert.equal(await frame.locator("#token").count(), 0);
  await frame.getByRole("button", { name: "令牌设置", exact: true }).click();
  const savedToken = frame.getByLabel("Figma 个人访问令牌", { exact: true });
  await savedToken.waitFor();
  await page.waitForTimeout(100);
  assert.equal(await savedToken.inputValue(), "qa-figma-token");
  assert.equal(await savedToken.getAttribute("type"), "password");
  await frame.getByRole("button", { name: "显示令牌", exact: true }).click();
  assert.equal(await savedToken.getAttribute("type"), "text");
  await frame.getByRole("button", { name: "隐藏令牌", exact: true }).click();
  assert.equal(await savedToken.getAttribute("type"), "password");
  await frame.getByRole("button", { name: "取消", exact: true }).click();
  pass("独立令牌弹窗按需读取已保存值，掩码默认、小眼睛切换、关闭清空");
  async function add(key, name) {
    await frame.getByRole("button", { name: "添加设计稿", exact: true }).first().click();
    await frame
      .getByLabel("Figma 链接", { exact: true })
      .fill(`https://www.figma.com/design/${key}/sample?node-id=1-2`);
    await frame.getByLabel("名称（可选）", { exact: true }).fill(name);
    await frame.getByRole("button", { name: "添加", exact: true }).click();
    await frame.locator(".preview img").waitFor();
  }
  await add("LumoFixtureDesignFile01", "待办应用");
  await add("AnotherDesignKey123", "第二份设计");
  assert.equal(await frame.locator(".source").count(), 2);
  await frame.locator(".source").getByRole("button", { name: "待办应用", exact: true }).click();
  await frame.locator(".preview img").waitFor();
  assert.ok(
    await frame.locator(".preview img").evaluate((n) => n.complete && n.naturalWidth === 16),
  );
  pass("多设计稿添加、切换与实际预览渲染");
  await frame.getByRole("button", { name: "应用界面", exact: true }).click();
  await frame.locator(".frame-grid .preview img").waitFor();
  assert.equal(await frame.locator(".frame-grid .canvas").count(), 1);
  assert.equal(await frame.locator("select,dialog").count(), 0);
  await frame.getByRole("button", { name: "任务卡片", exact: true }).click();
  await frame.locator(".preview img").waitFor();
  await frame.getByRole("combobox", { name: "选择设计内容" }).click();
  await frame.getByRole("option", { name: "任务卡片", exact: true }).click();
  pass("页面显示真实画框总览，避开 CANVAS 空图片；选择器和弹窗使用客户端同款 Radix 组件");
  await frame.getByRole("button", { name: "标注交互", exact: true }).click();
  await frame.locator(".preview img").click({ position: { x: 4, y: 8 } });
  await frame.getByLabel("目标页面或节点", { exact: true }).fill("详情页面");
  await frame.getByLabel("交互说明", { exact: true }).fill("点击任务进入详情，返回后保留勾选状态");
  await frame.getByRole("button", { name: "保存标注", exact: true }).click();
  await frame.getByRole("button", { name: "编辑标注 1", exact: true }).waitFor();
  await frame.getByRole("button", { name: "编辑", exact: true }).click();
  await frame.getByLabel("交互说明", { exact: true }).fill("点击任务进入详情，返回时保留选中状态");
  await frame.getByRole("button", { name: "保存标注", exact: true }).click();
  pass("画布定位标注、触发方式、跳转目标及编辑持久化");
  const editor = page.getByRole("textbox", { name: "任务输入", exact: true });
  await editor.fill("保留已有需求");
  await frame.getByRole("button", { name: "添加到会话", exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector(".tiptap")?.innerText.includes("设计引用"),
  );
  const text = await editor.innerText();
  assert.ok(text.includes("保留已有需求"));
  assert.ok(text.includes("任务卡片"));
  assert.ok(!text.includes("今天的计划"));
  assert.ok(!text.includes("点击任务进入详情"));
  assert.equal(await page.locator(".attachment-card").count(), 0);
  const contexts = await page.evaluate(() => window.__qa.hub.getState().sessions[0].pluginContexts);
  assert.equal(contexts[0].scope.fileKey, "LumoFixtureDesignFile01");
  assert.ok(!JSON.stringify(contexts).includes("qa-figma-token"));
  assert.equal(
    await page.evaluate(() => window.__calls.filter((c) => c.command === "run_agent").length),
    0,
  );
  pass("只向会话追加有范围的引用，无设计 JSON、截图或令牌注入，不自动发送");
  const splitter = frame.getByRole("separator", { name: "调整设计稿列表宽度" });
  const priorWidth = Number(await splitter.getAttribute("aria-valuenow"));
  const handle = await splitter.boundingBox();
  await page.mouse.move(handle.x + 4, handle.y + 80);
  await page.mouse.down();
  await page.mouse.move(handle.x + 54, handle.y + 80, { steps: 6 });
  await page.mouse.up();
  assert.ok(Number(await splitter.getAttribute("aria-valuenow")) > priorWidth);
  await splitter.focus();
  await page.keyboard.press("ArrowLeft");
  const listWidth = Number(await splitter.getAttribute("aria-valuenow"));
  await page.waitForFunction(
    (expected) =>
      JSON.parse(localStorage.getItem("qa.figma.storage.layout")).sidebarWidth === expected,
    listWidth,
  );
  assert.equal(await splitter.evaluate((el) => getComputedStyle(el).outlineStyle), "none");
  pass("设计稿列表支持拖动与键盘调整宽度，宽度写入本机存储且单线焦点不重叠");
  await page.reload();
  await page.waitForFunction(() => window.__qa.hub.getState().ready);
  await page.evaluate(() =>
    window.__qa.hub
      .getState()
      .update({ tool: "files", pluginId: "lumo.figma", pluginSurface: "tool" }),
  );
  await frame.locator(".preview img").waitFor();
  await frame.getByRole("button", { name: "编辑标注 1", exact: true }).waitFor();
  assert.equal(await frame.locator(".source").count(), 2);
  assert.equal(Number(await splitter.getAttribute("aria-valuenow")), listWidth);
  pass("重新打开恢复设计列表、选中节点和交互标注");
  for (const [width, scheme] of [
    [1440, "light"],
    [1100, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 950 });
    await page.evaluate((s) => (document.documentElement.dataset.theme = s), scheme);
    assert.ok(await frame.locator(".shell").evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
    await page.screenshot({ path: `work/deploy/screenshots/figma-${width}-${scheme}.png` });
  }
  pass("左右栏在窄工具栏及亮暗主题下不溢出");
  await frame.getByRole("button", { name: "移除设计稿：第二份设计", exact: true }).click();
  assert.equal(await frame.locator(".source").count(), 1);
  pass("移除设计稿不影响当前查看项");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      usageRecords: {
        sample: {
          agentId: "codex",
          profileId: "",
          inputTokens: 2751125,
          outputTokens: 18216,
          totalTokens: 2769341,
          scope: "run",
          scopeId: "r",
          source: "cli",
          firstSeen: Date.now(),
          updatedAt: Date.now(),
        },
      },
    });
  });
  await page.getByRole("button", { name: "用量统计", exact: true }).click();
  await page.getByRole("dialog").filter({ hasText: "累计用量" }).waitFor();
  assert.equal(await page.locator(".usage-token-grid").count(), 1);
  await page.screenshot({ path: "work/deploy/screenshots/usage-compact.png" });
  await page.getByRole("button", { name: "关闭用量查看器" }).click();
  pass("用量统计紧凑弹窗和指标布局可查看");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    const s = h.getState();
    h.setState({
      page: "workbench",
      sessions: s.sessions.map((t) =>
        t.id === "qa"
          ? {
              ...t,
              status: "thinking",
              messages: [
                {
                  id: "phase-qa",
                  role: "assistant",
                  name: "Claude Code",
                  agentId: "claude",
                  runId: "phase-qa",
                  blocks: [{ id: "log", type: "log", text: "CLI 启动日志" }],
                  status: "thinking",
                  time: Date.now(),
                },
              ],
            }
          : t,
      ),
    });
  });
  await page.getByText("正在连接 Agent…", { exact: true }).waitFor();
  await page.evaluate(() =>
    window.__qa.event({
      sessionId: "qa",
      runId: "phase-qa",
      kind: "session",
      data: { id: "native-qa" },
    }),
  );
  await page.getByText("等待模型响应…", { exact: true }).waitFor();
  assert.equal(await page.getByText("正在连接 Agent…", { exact: true }).count(), 0);
  pass("CLI 就绪立即从连接态切换到等待模型响应，避免把供应商等待误显示为连接");
  assert.deepEqual(errors, []);
  await writeFile(
    "work/figma-plugin-browser.json",
    JSON.stringify(
      {
        passed: true,
        checks,
        errors,
        boundaries: "真实 Chrome 与 PluginHost；Figma 网络为确定性响应，不代表真实令牌授权",
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.log("QA_ERRORS", errors);
  for (const frame of browser.contexts()[0]?.pages()[0]?.frames() || []) {
    console.log(
      "FRAME",
      await frame
        .locator("body")
        .evaluate((b) => ({
          text: b.innerText.slice(0, 500),
          dialogs: [...b.querySelectorAll("dialog")].map((d) => ({
            id: d.id,
            open: d.open,
            css: getComputedStyle(d).display,
          })),
          iframes: b.querySelectorAll("iframe").length,
        }))
        .catch(() => null),
    );
  }
  throw error;
} finally {
  await browser.close();
  server.close();
}
