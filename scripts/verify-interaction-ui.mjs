import { verifyInteractionPerformance } from "./lib/verify-interaction-performance.mjs";
import { verifyDesignReference } from "./lib/verify-design-reference.mjs";
import { verifyConversationScroll } from "./lib/verify-conversation-scroll.mjs";
import { profileConversationRender } from "./lib/profile-conversation-render.mjs";
import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { PNG } from "pngjs";
const previewImage = new PNG({ width: 1200, height: 800 });
previewImage.data.fill(160);
const previewPng = PNG.sync.write(previewImage).toString("base64");
const output = resolve(
  process.env.LUMO_INTERACTION_PERF
    ? "work/interaction-performance/browser"
    : "work/interaction-fixes-20261116/ui",
);
const screenshot = resolve("work/interaction-fixes-20261116/ui-screenshots");
await mkdir(screenshot, { recursive: true });
const snapshot = {
  version: 1,
  agentStateVersion: 1,
  agents: [],
  profiles: [],
  roles: [],
  resources: [],
  plugins: [],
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
  petEnabled: false,
};
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: {
    outDir: output,
    emptyOutDir: true,
    ...(process.env.LUMO_RENDER_PROFILE === "1" ? { minify: false } : {}),
  },
  plugins: [
    {
      name: "conversation-native-fixtures",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
        if (source === "@tauri-apps/api/event") return "\0qa-events";
        if (source === "@tauri-apps/api/window") return "\0qa-window";
        if (source === "@tauri-apps/api/webview") return "\0qa-webview";
      },
      load(id) {
        if (id === "\0qa-events")
          return `export const listen=async()=>()=>{};export const emit=async()=>{};export const emitTo=async()=>{};`;
        if (id === "\0qa-window")
          return `export const getCurrentWindow=()=>({onDragDropEvent:async fn=>{window.__drop=fn;return()=>{}},startDragging:async()=>{},minimize:async()=>{},toggleMaximize:async()=>{},hide:async()=>{}});`;
        if (id === "\0qa-webview")
          return `export const getCurrentWebview=()=>({onDragDropEvent:async fn=>{window.__webviewDrop=fn;return()=>{}}});`;
        if (id !== "\0qa-bridge") return;
        return `export const desktop=true;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const formatTime=v=>new Date(v).toLocaleTimeString('zh-CN');export const chooseDirectory=async()=>window.__pickedDirectory||null;export const chooseFile=async()=>window.__pickedFile||null;
  const snapshot=${JSON.stringify(snapshot)};window.__calls=[];
  export async function call(command,args={}){
   window.__calls.push({command,args});
   if(command==='save_state'&&window.__qaSaveDelay){window.__qaSaveCount=(window.__qaSaveCount||0)+1;await new Promise(r=>setTimeout(r,window.__qaSaveDelay));return;}
   if(command==='plugin_design'&&window.__qaDesign){if(args.action==='list')return [window.__qaDesign];if(args.action==='get')return window.__qaDesign;throw Error('Unexpected design action '+args.action);}
   if(command==='inspect_attachment_path')return {path:args.path,directory:false};
   if(command==='import_attachment'||command==='import_attachment_path')return {id:crypto.randomUUID(),name:args.name||args.path.split('/').pop(),path:args.path||'/qa/'+args.name,size:args.data?atob(args.data).length:32,mime:'text/plain'};
   if(command==='mcp_inspect')return{tools:40,toolList:Array.from({length:40},(_,i)=>({name:'tool_'+i,description:'工具功能说明 '+i}))};
   if(command==='plugin_deploy')return{environment:{id:'staging',name:'测试环境'}};
   if(command==='load_state')return structuredClone(snapshot);
   if(command==='host_event_head')return 0;
   if(command==='host_event_replay')return {events:[],nextCursor:args.cursor||0,snapshotRequired:false,hasMore:false};
   if(['host_team_list','host_execution_list','task_inbox_summary_list'].includes(command))return [];
   if(command==='host_queue_snapshot')return {entries:[],sessions:[]};
   if(command==='claim_onboarding')return false;
   if(command==='detect_agents')return args.agents.map(a=>({id:a.id,installed:['codex','cursor','claude'].includes(a.id)}));
   if(command==='library_directory')return '/qa/library';
   if(command==='terminal_open')return {bytes:[],start:0,end:0};
   if(['terminal_list','task_checkpoint_restores','task_checkpoint_seed_pending'].includes(command))return [];
   if(command==='scan_resources')return args.cwd==='/qa/library'&&window.__mcpResource?[window.__mcpResource]:[];
   if(command==='agent_commands'||command==='detect_project_apps')return [];
   if(command==='load_model_key')return 'qa-saved-model-key';
   if(command==='discover_agent_models') {await new Promise(r=>setTimeout(r,200));return args.agent.id==='codex'?[{id:'model-a',name:'模型 A',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],defaultReasoningEffort:'high'}]:[{id:'auto',name:'自动',isDefault:true},{id:'model-b',name:'模型 B'}];}
   if(command==='workspace_target')return {path:'/qa/files',filePath:args.path,name:args.path.split('/').pop()};
   if(command==='project_git_info')return {repository:true,branch:'main'};
   if(command==='read_tool_image')return {data:${JSON.stringify(previewPng)},mime:'image/png'};
   if(command==='git_changes'||command==='git_change_baseline')return {repository:true,branch:'main',files:window.__changed?[{path:'src/main.ts',status:'M',additions:7,deletions:1,fingerprint:'after'}]:[]};
   if(command==='list_workspace_files')return args.path==='src'?[{name:'main.ts',path:'src/main.ts',directory:false}]:[{name:'src',path:'src',directory:true}];
   if(command==='file_preview_access')return {editable:true};if(['read_workspace_file','read_preview_file'].includes(command))return 'export const answer = 42;\\n';
   if(command==='git_file_original')return 'export const answer = 1;\\n';
   if(command==='client_update_check')return {phase:'latest',currentVersion:'0.1.13',downloaded:0};
   if(command==='steer_agent'){if(window.__steerUnsupported)throw Error('unsupported');return;}
   if(command==='stop_agent'){setTimeout(()=>window.__qa.event({sessionId:'qa',runId:args.runId,kind:'done',data:{status:'cancelled'}}),20);return;}
   if(command==='run_agent'){
    window.__request=args.request;
    if(window.__goalAuto){const turn=window.__goalTurns=(window.__goalTurns||0)+1;setTimeout(()=>{window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'text',data:{id:'answer',text:turn===1?'第一轮已实现，继续验证。':'验收通过。\\n<lumo-goal>complete</lumo-goal>'}});window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'done',data:{status:'completed'}});},40);return;}
    if(window.__autoComplete)setTimeout(()=>{window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'text',data:{id:'answer',text:'执行完成'}});window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'done',data:{status:'completed'}});},60);
    return;
   }
   return null;
  }`;
      },
      transform(code, id) {
        if (process.env.LUMO_INTERACTION_PERF) {
          if (process.env.LUMO_INTERACTION_PERF === "before") {
            if (id.endsWith("/App.tsx"))
              code = code.replace(
                /const s = useHub\(useShallow\(state => \(\{[\s\S]*?\}\)\)\);/,
                "const s = useHub();",
              );
            if (id.endsWith("/Management.tsx"))
              code = code.replace(
                /const s = useHub\(useShallow\(state => \(\{roles:state.roles,agents:state.agents,detections:state.detections[^\n]*?\}\)\)\)/g,
                "const s = useHub()",
              );
          }
          for (const name of ["App", "Roles", "RoleForm", "SessionList"]) {
            const marker =
              name === "App"
                ? "  const [feedback,"
                : name === "Roles"
                  ? '  const [query, setQuery] = useState("");\n  const [group,'
                  : name === "RoleForm"
                    ? "  const [form, setForm] = useState(role);"
                    : "  const [collapsed,";
            if (
              id.endsWith(
                "/" + (name === "Roles" || name === "RoleForm" ? "Management" : name) + ".tsx",
              )
            ) {
              code = code.replace(
                marker,
                `  window.__perfRenders ||= {}; window.__perfRenders.${name} = (window.__perfRenders.${name} || 0) + 1;\n` +
                  marker,
              );
            }
          }
        }
        if (
          process.env.LUMO_DESIGN_REFERENCE_QA === "1" &&
          id === resolve("apps/desktop/src/components/PluginHost.tsx")
        )
          return code.replace(
            'import { call, desktop, errorText } from "../lib/bridge";',
            'import { call, errorText } from "../lib/bridge"; const desktop = false;',
          );
        if (id === resolve("apps/desktop/src/main.tsx"))
          return (
            code +
            `\nimport{useHub,handleEvent}from'./lib/store';import{revealHistoryMessage}from'./lib/message-focus';import{openToolActivity}from'./lib/tool-navigation';import{EditorView}from'@codemirror/view';import{useToolDock}from'./lib/tool-dock';import{openArtifact}from'./lib/file-preview';window.__qa={hub:useHub,dock:useToolDock,revealHistoryMessage,openArtifact,event:handleEvent,openToolActivity,darkTheme:EditorView.darkTheme,codeView:EditorView.findFromDOM};`
          );
        return code;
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
const results = [];
let page;
try {
  page = await browser.newPage({ viewport: { width: 1440, height: 950 }, locale: "zh-CN" });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error("QA_PAGE_ERROR", e.stack);
  });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("lumo.telemetry", "false");
    } catch {
      /* opaque plugin sandbox */
    }
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("textbox", { name: "任务输入", exact: true }).waitFor();
  await page.waitForFunction(
    () => window.__qa.hub.getState().ready && window.__qa.hub.getState().detections.length,
  );

  const pass = (id) => {
    results.push(id);
    console.log("PASS", id);
  };
  const dropHint = page.locator(".conversation-file-drop-hint");
  const fileDrag = (type, selector, name, x = 0.5, y = 0.5) =>
    page.evaluate(
      ({ type, selector, name, x, y }) => {
        const box = document.querySelector(selector).getBoundingClientRect();
        const clientX = box.left + box.width * x;
        const clientY = box.top + box.height * y;
        const target = document.elementFromPoint(clientX, clientY);
        const transfer = new DataTransfer();
        transfer.items.add(new File(["拖入内容"], name));
        return !target.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX,
            clientY,
            dataTransfer: transfer,
          }),
        );
      },
      { type, selector, name, x, y },
    );
  assert(await fileDrag("dragenter", ".context-bar", "drag.txt"));
  await dropHint.waitFor();
  await fileDrag("dragleave", ".tiptap", "drag.txt");
  assert(await dropHint.isVisible(), "A leave event within the composer cleared the hint");
  assert(await fileDrag("drop", ".tiptap", "drag.txt", 0.8));
  await dropHint.waitFor({ state: "hidden" });
  await page.locator('.composer-attachments [title="drag.txt"]').waitFor();
  assert.equal(await page.locator('.composer-attachments [title="drag.txt"]').count(), 1);
  pass("file drag feedback persists across composer controls until drop");

  for (const [index, [selector, x]] of [
    [".context-bar", 0.25],
    [".tiptap", 0.2],
    [".tiptap", 0.8],
    [".composer-bottom", 0.15],
    [".composer-bottom .send-button", 0.5],
  ].entries()) {
    const name = `native-${index}.txt`;
    await page.evaluate(
      ({ selector, x, name }) => {
        const box = document.querySelector(selector).getBoundingClientRect();
        const scale = /Mac/i.test(navigator.platform) ? 1 : devicePixelRatio;
        const position = {
          x: (box.left + box.width * x) * scale,
          y: (box.top + box.height / 2) * scale,
        };
        const paths = [`/qa/${name}`];
        window.__drop({ payload: { type: "enter", paths, position } });
        const drop = { payload: { type: "drop", paths, position } };
        window.__drop(drop);
        window.__webviewDrop(drop);
      },
      { selector, x, name },
    );
    const card = page.locator(`.composer-attachments [title="${name}"]`);
    await card.waitFor();
    assert.equal(await card.count(), 1);
  }
  pass("native files drop once across the full composer");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      sessions: [
        {
          ...h.getState().sessions[0],
          status: "cancelled",
          messages: [
            {
              id: "stopped-user",
              role: "user",
              name: "你",
              time: 1,
              blocks: [{ type: "text", text: "停止后重新编辑" }],
              attachments: [
                {
                  id: "old",
                  name: "original.txt",
                  path: "/qa/original.txt",
                  size: 20,
                  mime: "text/plain",
                },
              ],
            },
            {
              id: "stopped-answer",
              role: "assistant",
              name: "Agent",
              time: 2,
              status: "cancelled",
              blocks: [],
            },
          ],
        },
      ],
    });
    window.confirm = () => true;
  });
  const stopped = page.locator("#message-stopped-user");
  const overview = page.getByRole("complementary", { name: "会话执行概览" });
  await overview.waitFor();
  await page.getByRole("button", { name: "执行概览浮窗", exact: true }).click();
  await overview.waitFor({ state: "hidden" });
  await stopped.getByRole("button", { name: "编辑", exact: true }).click();
  await stopped.locator(".tiptap").filter({ hasText: "停止后重新编辑" }).waitFor();
  await stopped.getByRole("button", { name: "预览附件 original.txt", exact: true }).waitFor();
  await page.evaluate(() => (window.__autoComplete = true));
  await stopped.getByRole("button", { name: "保存并重新发送", exact: true }).click();
  await page.waitForFunction(() => {
    const session = window.__qa.hub.getState().sessions.find((item) => item.id === "qa");
    const user = session?.messages.find((message) => message.role === "user");
    return (
      !!window.__request &&
      session?.status === "completed" &&
      user?.attachments?.length === 1 &&
      user.attachments[0].id === "old" &&
      user.attachments[0].path === "/qa/original.txt"
    );
  });
  pass("cancelled user turn can be edited and resent with its original attachment");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      tool: "browser",
      toolWidth: 10000,
      sidebarCollapsed: false,
      sidebarWidth: 260,
    });
  });
  await page.waitForFunction(() => {
    const sidebar = document.querySelector(".sidebar")?.getBoundingClientRect();
    const tools = document.querySelector(".app-tools")?.getBoundingClientRect();
    return sidebar && tools && tools.width > 0 && tools.left >= sidebar.right - 1;
  });
  const side = await page.locator(".sidebar").boundingBox(),
    tools = await page.locator(".app-tools").boundingBox();
  assert.ok(tools.x >= side.x + side.width - 1, JSON.stringify({ side, tools }));
  await page.evaluate(() => window.__qa.hub.getState().update({ sidebarCollapsed: true }));
  await page.waitForFunction(
    () => (document.querySelector(".app-tools")?.getBoundingClientRect().left ?? Infinity) < 100,
  );
  const expanded = await page.locator(".app-tools").boundingBox();
  assert.ok(expanded.x < 100);
  pass("tool resize respects visible sidebar and extends when it is closed");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      tool: null,
      sidebarCollapsed: false,
      plugins: [
        {
          id: "lumo.deploy",
          enabled: true,
          manifest: {
            id: "lumo.deploy",
            name: "部署空间",
            version: "1.0.0",
            entry: "index.js",
            permissions: [],
            apiVersion: 1,
          },
        },
      ],
    });
    window.dispatchEvent(
      new CustomEvent("lumo:session-dialog", { detail: { kind: "deployment", id: "qa" } }),
    );
  });
  await page
    .getByRole("dialog", { name: "会话部署环境" })
    .getByText("当前关联：测试环境", { exact: true })
    .waitFor();
  assert.equal(
    await page.locator(".composer-wrap").getByText("部署环境", { exact: true }).count(),
    0,
  );
  assert.equal(
    (await page.evaluate(() => window.__calls.filter((c) => c.command === "plugin_deploy"))).some(
      (c) => c.args.action !== "context",
    ),
    false,
  );
  await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  pass("deployment view is read-only and composer has no binding selector");
  await page.evaluate(() => {
    window.__mcpResource = {
      id: "mcp",
      name: "QA MCP",
      kind: "mcp",
      enabled: true,
      path: "/qa/library/mcp/qa.json",
      content: JSON.stringify({ mcpServers: { qa: { command: "qa" } } }),
    };
    window.__qa.hub.getState().update({ page: "tools" });
  });
  const inspect = page.getByRole("button", { name: "qa 查看工具列表", exact: true });
  await page.getByRole("button", { name: "qa 刷新工具", exact: true }).click();
  await inspect.waitFor();
  const card = page.locator(".mcp-inventory").first(),
    before = await card.boundingBox();
  await inspect.click();
  const dialog = page.getByRole("dialog", { name: "qa · 40 个工具" });
  await dialog.waitFor();
  await dialog.getByText("tool_39", { exact: true }).waitFor();
  const after = await card.boundingBox();
  assert.equal(before.height, after.height);
  const body = await dialog.locator(".modal-body").evaluate((el) => ({
    height: el.clientHeight,
    scroll: el.scrollHeight,
    overflow: getComputedStyle(el).overflowY,
  }));
  assert.ok(body.scroll > body.height && body.overflow === "auto");
  pass("MCP tools open in a scrolling modal without changing card height");
  assert.deepEqual(errors, []);
  await page.screenshot({ path: screenshot + "/mcp-modal.png" });
  await writeFile(
    output + "/result.json",
    JSON.stringify({ passed: true, results, errors }, null, 2),
  );
} catch (error) {
  await page?.screenshot({ path: screenshot + "/failed.png" });
  throw error;
} finally {
  await browser.close();
  server.close();
}
