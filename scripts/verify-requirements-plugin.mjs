// Actual React plugin + PluginHost with SQLite/MCP in a native test process.
// Only the Tauri transport and unrelated OS calls are fixtures.
import { build } from "vite";
import { verifyRichRequirements } from "./verify-rich-requirements.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const root = resolve(
    process.env.LUMO_QA_WEBKIT === "1"
      ? "work/deploy/requirements-webkit-qa"
      : "work/deploy/requirements-qa",
  ),
  output = resolve(root, "browser"),
  screens = resolve(root, "screenshots");
await mkdir(screens, { recursive: true });
const plugin = {
  id: "lumo.requirements",
  path: "/qa/requirements",
  enabled: true,
  manifest: JSON.parse(await readFile("plugins/requirements/lumo.plugin.json", "utf8")),
  panelHtml: await readFile("plugins/requirements/panel.html", "utf8"),
  script: await readFile("plugins/requirements/index.js", "utf8"),
};
const snapshot = {
  version: 1,
  agents: [],
  profiles: [],
  roles: [
    { id: "product", name: "产品经理", identity: "负责产品需求" },
    { id: "qa", name: "测试工程师", identity: "负责验收" },
  ],
  resources: [],
  plugins: [plugin],
  workspaces: [
    { id: "p", name: "团队看板项目", path: "/qa/project" },
    { id: "q", name: "独立项目", path: "/qa/other" },
  ],
  sessions: ["a", "b", "c", "d"].map((id) => ({
    id,
    name: "验收会话 " + id,
    agentId: "codex",
    workspaceId: id === "d" ? "q" : "p",
    mode: "single",
    roleIds: [],
    profileId: "",
    nativeIds: {},
    messages: [],
    status: "idle",
    created: 1,
  })),
  activeSession: "a",
  activeWorkspace: "",
  page: "plugin",
  tool: "files",
  pluginId: plugin.id,
  pluginSurface: "sidebar",
  toolWidth: 900,
  petEnabled: false,
};
await build({
  logLevel: "warn",
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true, minify: false },
  plugins: [
    {
      name: "requirements-native-qa",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
        if (source === "@tauri-apps/api/event") return "\0qa-events";
        if (source === "@tauri-apps/api/window") return "\0qa-window";
      },
      load(id) {
        if (id === "\0qa-events")
          return "export const listen=async()=>()=>{};export const emit=async()=>{};";
        if (id === "\0qa-window")
          return "export const getCurrentWindow=()=>({onDragDropEvent:async()=>()=>{},startDragging:async()=>{},minimize:async()=>{},toggleMaximize:async()=>{},hide:async()=>{}});";
        if (id !== "\0qa-bridge") return;
        return `export const desktop=true,uid=()=>crypto.randomUUID(),errorText=e=>e.message||String(e),formatTime=v=>new Date(v).toLocaleTimeString(),chooseDirectory=async()=>null,chooseFile=async()=>null;const snapshot=${JSON.stringify(snapshot)};window.__calls=[];export async function call(command,args={}){window.__calls.push({command,args});
if(command==='plugin_editor'||command==='plugin_requirements'||command==='plugin_storage'||command==='plugin_database'||command==='save_state'){const action=command==='plugin_editor'?'editor.'+args.action:command==='plugin_requirements'?args.action:command==='plugin_storage'?'storage':command==='plugin_database'?'database':'snapshot';const payload=command==='save_state'?args.snapshot:command==='plugin_storage'?args:command==='plugin_database'?{...args.args,action:args.action}:args.args;const r=await fetch('/native',{method:'POST',body:JSON.stringify({action,args:payload,sessionId:args.sessionId||''})});const d=await r.json();if(d.error)throw Error(d.error);return d.result;}
if(command==='load_state')return structuredClone(snapshot);if(command==='host_event_head')return 0;if(command==='host_event_replay')return {events:[],nextCursor:0,hasMore:false,snapshotRequired:false};if(command==='client_update_check')return {phase:'latest',currentVersion:'0.1.26',downloaded:0};if(command==='claim_onboarding')return false;if(command==='library_directory')return '/qa/library';if(command==='git_changes')return {repository:false,files:[]};if(command==='project_git_info')return {repository:false};if(command==='detect_agents')return args.agents.map(a=>({id:a.id,installed:false}));if(command==='discover_agent_models')return [];if(['terminal_list','task_checkpoint_restores','task_checkpoint_seed_pending','scan_resources','agent_commands','detect_project_apps','list_workspace_files','search_project_files'].includes(command))return [];return null;}`;
      },
      transform(code, id) {
        if (id.endsWith("/src/main.tsx"))
          return (
            code +
            `\nimport{useHub}from'./lib/store';import{useToolDock}from'./lib/tool-dock';window.__qa={hub:useHub,dock:useToolDock};`
          );
      },
    },
  ],
});
const nativeRoot = resolve(root, "data-" + randomUUID());
const native = spawn(
  "cargo",
  [
    "test",
    "--manifest-path",
    "apps/desktop/src-tauri/Cargo.toml",
    "--lib",
    "requirements::tests::fixture_rpc",
    "--",
    "--exact",
    "--ignored",
    "--nocapture",
  ],
  {
    env: { ...process.env, LUMO_REQUIREMENTS_QA_ROOT: nativeRoot },
    stdio: ["pipe", "pipe", "pipe"],
  },
);
const requests = new Map();
let readyResolve, readyReject;
const ready = new Promise((r, j) => {
  readyResolve = r;
  readyReject = j;
});
let nativeLog = "";
native.stderr.on("data", (b) => (nativeLog += b));
native.on("exit", (code) => {
  if (code) readyReject(Error(nativeLog));
  for (const p of requests.values()) p.reject(Error("Native fixture exited"));
});
createInterface({ input: native.stdout }).on("line", (line) => {
  if (line.includes("REQUIREMENTS_QA_READY")) readyResolve();
  const i = line.indexOf("REQUIREMENTS_QA {");
  if (i < 0) return;
  const r = JSON.parse(line.slice(i + 16));
  const p = requests.get(r.id);
  if (p) {
    requests.delete(r.id);
    void (r.error ? p.reject(Error(r.error)) : p.resolve(r.result));
  }
});
const rpc = (action, args = {}, sessionId = "a", source = "user") =>
  new Promise((resolve, reject) => {
    const id = randomUUID();
    requests.set(id, { resolve, reject });
    native.stdin.write(JSON.stringify({ id, action, args, sessionId, source }) + "\n");
  });
await ready;
await rpc("snapshot", snapshot);
const server = createServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url === "/native") {
      let body = "";
      for await (const c of req) body += c;
      const r = JSON.parse(body);
      let data;
      try {
        data = { result: await rpc(r.action, r.args, r.sessionId) };
      } catch (e) {
        data = { error: e.message };
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(data));
      return;
    }
    let path = resolve(output, "." + new URL(req.url, "http://localhost").pathname);
    if (path === output) path = resolve(output, "index.html");
    if (!path.startsWith(output + "/")) throw Error();
    res.setHeader(
      "content-type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(path)] ||
        "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await (process.env.LUMO_QA_WEBKIT === "1" ? webkit : chromium).launch({
  headless: process.env.LUMO_QA_HEADED !== "1",
  ...(process.env.LUMO_QA_WEBKIT === "1"
    ? {}
    : { channel: "chrome", args: ["--disable-site-isolation-trials"] }),
});
let page;
const checks = [],
  errors = [];
const pass = (s) => {
  checks.push(s);
  console.log("PASS", s);
};
try {
  page = await browser.newPage({
    viewport: { width: 1560, height: 1000 },
    screen: { width: 1920, height: 1200 },
  });
  page.setDefaultTimeout(12000);
  await page.context().tracing.start({ screenshots: true, snapshots: true });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem("lumo.telemetry", "false");
  });
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.waitForFunction(() => window.__qa?.hub.getState().ready);
  await page.evaluate(() =>
    window.__qa.hub.getState().update({
      page: "plugin",
      pluginId: "lumo.requirements",
      pluginSurface: "sidebar",
      tool: null,
    }),
  );
  let f = page.frameLocator('iframe[title="需求空间"]');
  await f.getByRole("heading", { name: "需求空间", exact: true }).waitFor();
  await page.evaluate(() => {
    for (const key of ["legacy-import", "legacy-delete", "legacy-batch", "legacy-null"])
      localStorage.setItem("lumo.plugin.lumo.requirements." + key, JSON.stringify({ legacy: key }));
  });
  const storageCheck = await f.locator("body").evaluate(async () => {
    const invoke = window.lumo.invoke;
    const imported = await invoke("storage.get", { key: "legacy-import" });
    await invoke("storage.delete", { key: "legacy-import" });
    await invoke("storage.delete", { key: "legacy-delete" });
    await invoke("storage.batch", { operations: [{ type: "delete", key: "legacy-batch" }] });
    await invoke("storage.set", { key: "legacy-null", value: null });
    const missing = await Promise.all(
      ["legacy-import", "legacy-delete", "legacy-batch", "legacy-null"].map((key) =>
        invoke("storage.get", { key }),
      ),
    );
    const prefix = "long-key-".repeat(15);
    await invoke("storage.set", { key: prefix + "a", value: "a" });
    await invoke("storage.set", { key: prefix + "b", value: "b" });
    return {
      imported,
      missing,
      long: await Promise.all(
        ["a", "b"].map((end) => invoke("storage.get", { key: prefix + end })),
      ),
    };
  });
  assert.equal(storageCheck.imported.legacy, "legacy-import");
  assert.deepEqual(storageCheck.missing, [null, null, null, null]);
  assert.deepEqual(storageCheck.long, ["a", "b"]);
  assert.equal(
    await page.evaluate(
      () =>
        Object.keys(localStorage).filter((k) =>
          k.startsWith("lumo.plugin.lumo.requirements.legacy-"),
        ).length,
    ),
    0,
  );
  pass("旧浏览器数据一次导入，删除/批量删除/null 不复活；长存储键互不覆盖");
  await f.getByRole("button", { name: "新建需求", exact: true }).click();
  await f.getByRole("textbox", { name: "需求标题", exact: true }).fill("团队共享看板");
  assert.equal(await f.locator(".association-chip").count(), 0);
  await f.getByRole("button", { name: "选择关联会话或项目" }).click();
  await f.getByRole("button", { name: "关联会话 验收会话 a", exact: true }).click();
  await f.getByRole("button", { name: "创建需求", exact: true }).click();
  await f.getByRole("heading", { name: "团队共享看板", exact: true }).waitFor();
  let d = (await rpc("bound")).requirement;
  assert.equal(d.title, "团队共享看板");
  assert.equal(d.revision, 1);
  pass("管理台创建需求并绑定无 Git 会话，SQLite 持久化");
  await f.getByRole("button", { name: "编辑", exact: true }).click();
  await f.getByRole("textbox", { name: "编辑需求标题" }).fill("团队共享任务看板");
  await f.getByRole("combobox", { name: "需求优先级" }).click();
  await f.getByRole("option", { name: "高优先级", exact: true }).click();
  const prose = f.locator(".lde-canvas .tiptap");
  await prose.fill("目标：共享项目任务。\n验收：😀支持中文与团队讨论。\n交付：可运行的任务看板。");
  await f.getByRole("button", { name: "保存", exact: true }).click();
  await f.getByText("已保存", { exact: true }).waitFor();
  await f.getByRole("button", { name: "阅读", exact: true }).click();
  d = await rpc("get", { id: d.id });
  assert.match(d.plainText, /😀支持中文/);
  assert.equal(d.title, "团队共享任务看板");
  assert.equal(d.priority, "high");
  pass("Tiptap 编辑标题、多段中文与 emoji，保存后阅读");
  // Wait for the saved document to become read-only before making a DOM selection.
  await f.locator('.document-page .tiptap[contenteditable="false"]').waitFor();
  // Use a real browser selection, rather than faking an anchor request.
  await prose
    .locator("p")
    .nth(1)
    .evaluate((el) => {
      const t = el.firstChild,
        r = document.createRange();
      r.setStart(t, 5);
      r.setEnd(t, t.textContent.length);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event("selectionchange"));
    });
  await f.getByRole("button", { name: "评论选中文字" }).click();
  await f.getByRole("textbox", { name: "评论内容" }).fill("请补充权限与失败场景的验收标准。");
  await f.getByRole("button", { name: "发布", exact: true }).click();
  await f.locator(".thread").waitFor();
  d = await rpc("get", { id: d.id });
  assert.ok(d.comments[0].anchor.quote.includes("支持中文"));
  assert.equal(d.comments[0].anchor.detached, false);
  pass("真实划段选区评论、UTF-16 锚点与正文高亮");
  await f.getByRole("button", { name: "回复", exact: true }).click();
  await f.getByRole("textbox", { name: "评论内容" }).fill("已补充，交由测试角色复核。");
  await f.getByRole("button", { name: "发布", exact: true }).click();
  await f.locator(".reply").waitFor();
  await f.getByRole("button", { name: "标记解决" }).click();
  await f.getByRole("button", { name: "显示已解决" }).click();
  await f.getByRole("button", { name: "重新打开" }).click();
  pass("讨论回复、解决和重新打开");
  assert.equal(await f.getByRole("combobox", { name: "评论活动类型" }).count(), 0);
  assert.equal(await f.getByRole("textbox", { name: "关联执行 ID" }).count(), 0);
  const shell = await f.locator(".comment-input-shell").boundingBox(),
    publish = await f.getByRole("button", { name: "发布", exact: true }).boundingBox();
  assert.ok(
    publish.x + publish.width < shell.x + shell.width &&
      publish.y + publish.height < shell.y + shell.height,
  );
  d = await rpc("get", { id: d.id });
  await rpc(
    "comment",
    {
      id: d.id,
      expectedRevision: d.revision,
      commandId: randomUUID(),
      body: "开发完成，测试入口已准备。",
      kind: "development",
      runId: "run-development-1",
      artifact: "src/board.tsx",
    },
    "a",
    "agent",
  );
  await f.getByText("产出：src/board.tsx", { exact: true }).waitFor();
  pass("评论一体输入框与内嵌发布按钮，无手填类型，Agent开发活动仍包含执行与产出关联");
  for (const status of ["待开发", "开发中", "测试中", "已完成"]) {
    await f.getByRole("button", { name: "流转到 " + status, exact: true }).click();
    await f.locator(".stage-current").filter({ hasText: status }).waitFor();
  }
  d = await rpc("get", { id: d.id });
  assert.equal(d.status, "done");
  assert.equal(d.activity.filter((a) => a.kind === "status").length, 4);
  await f.getByRole("tab", { name: "活动", exact: true }).click();
  await f.getByText("测试中 → 已完成", { exact: true }).waitFor();
  pass("完整状态流转、说明、活动时间线");
  assert.equal(await f.getByRole("button", { name: "交给 Agent" }).count(), 0);
  pass("管理台不显示交给 Agent 按钮");
  // Return to the management page and test persistent dirty drafts through remounts.
  await f.getByRole("button", { name: "返回需求列表" }).click();
  await page.evaluate(() =>
    window.__qa.hub.getState().update({ page: "plugin", pluginId: "lumo.requirements" }),
  );
  f = page.frameLocator('iframe[title="需求空间"]');
  await f.getByRole("button", { name: "团队共享任务看板", exact: false }).click();
  await f.getByRole("button", { name: "编辑", exact: true }).click();
  await f.getByRole("textbox", { name: "编辑需求标题" }).fill("未保存的需求草稿");
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__qa.hub.getState().update({ page: "settings" }));
  await page.evaluate(() =>
    window.__qa.hub.getState().update({ page: "plugin", pluginId: "lumo.requirements" }),
  );
  f = page.frameLocator('iframe[title="需求空间"]');
  await f.getByRole("button", { name: "团队共享任务看板", exact: false }).click();
  await f.getByRole("button", { name: "编辑", exact: true }).waitFor();
  assert.equal(await f.getByRole("textbox", { name: "编辑需求标题" }).count(), 0);
  assert.equal(await f.locator(".document-page .tiptap").getAttribute("contenteditable"), "false");
  await f.getByRole("button", { name: "编辑", exact: true }).click();
  await f.getByRole("textbox", { name: "编辑需求标题" }).waitFor();
  assert.equal(
    await f.getByRole("textbox", { name: "编辑需求标题" }).inputValue(),
    "未保存的需求草稿",
  );
  pass("重开默认预览，手动编辑恢复未保存草稿，正文不丢失");
  // A real MCP writer changes the document while UI has an unsaved draft.
  const mcp = async (name, args = {}, session = "a") => {
    const r = await rpc(
      "rpc",
      {
        jsonrpc: "2.0",
        id: randomUUID(),
        method: "tools/call",
        params: { name: "lumo_requirements_requirements_" + name, arguments: args },
      },
      session,
    );
    if (r.result.isError) throw Error(r.result.content[0].text);
    return JSON.parse(r.result.content[0].text);
  };
  const tools = await rpc("rpc", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(tools.result.tools.length, 10);
  let fresh = await mcp("get", { id: d.id });
  fresh = await mcp("edit", {
    id: d.id,
    expectedRevision: fresh.revision,
    commandId: randomUUID(),
    title: "Agent 更新后的需求",
  });
  await f.getByRole("button", { name: "刷新需求" }).click();
  await f.getByText("其他成员更新了这份需求", { exact: true }).waitFor();
  await f.getByRole("button", { name: "保存", exact: true }).click();
  assert.equal((await mcp("get", { id: d.id })).title, "Agent 更新后的需求");
  assert.equal(
    await f.getByRole("textbox", { name: "编辑需求标题" }).inputValue(),
    "未保存的需求草稿",
  );
  pass("真实 MCP 读写与并发版本冲突，不覆盖 Agent 或本机草稿");
  await f.getByRole("button", { name: "阅读", exact: true }).click();
  await f.getByRole("button", { name: "确认", exact: true }).click();
  await f.getByRole("heading", { name: "Agent 更新后的需求" }).waitFor();
  // Width/theme visual checks on the same production UI.
  await page.waitForTimeout(4500);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
      document.documentElement.style.colorScheme = t;
      window.dispatchEvent(new Event("lumo:theme-change"));
    }, theme);
    for (const width of [1560, 1000, 700, 375]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(150);
      await page.screenshot({ path: resolve(screens, `requirements-${theme}-${width}.png`) });
      assert.ok(await f.locator("body").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    }
  }
  pass("明暗主题与窄工具面板无横向溢出");
  // Verify right tool binding isolation and reopening, then all agent commands.
  await page.setViewportSize({ width: 1560, height: 1000 });
  await page.evaluate(() =>
    window.__qa.hub.getState().update({
      page: "workbench",
      pluginSurface: "tool",
      pluginId: "lumo.requirements",
      tool: "files",
      toolWidth: 900,
    }),
  );
  f = page.frameLocator('iframe[title="需求空间"]');
  await f.getByRole("heading", { name: "Agent 更新后的需求" }).waitFor();
  await page.evaluate(() => {
    window.__qa.hub.getState().update({ activeSession: "b" });
    window.__qa.dock
      .getState()
      .open("plugin", { sessionId: "b", pluginId: "lumo.requirements", title: "需求" });
    window.__qa.hub
      .getState()
      .update({ tool: "files", pluginSurface: "tool", pluginId: "lumo.requirements" });
  });
  f = page.locator('.tool-pane:not([hidden]) iframe[title="需求空间"]').contentFrame();
  await f.getByRole("heading", { name: "需求空间", exact: true }).waitFor();
  const b = await mcp(
    "create",
    {
      title: "会话 B 独立需求",
      text: "由产品角色创建。",
      commandId: randomUUID(),
      role: "产品经理",
    },
    "b",
  );
  await f.getByRole("heading", { name: "会话 B 独立需求" }).waitFor();
  await page.evaluate(() => {
    window.__qa.hub.getState().update({ activeSession: "a" });
    window.__qa.dock
      .getState()
      .open("plugin", { sessionId: "a", pluginId: "lumo.requirements", title: "需求" });
    window.__qa.hub
      .getState()
      .update({ tool: "files", pluginSurface: "tool", pluginId: "lumo.requirements" });
  });
  f = page.locator('.tool-pane:not([hidden]) iframe[title="需求空间"]').contentFrame();
  await f.getByRole("heading", { name: "Agent 更新后的需求" }).waitFor();
  await f.getByRole("button", { name: "返回需求列表" }).click();
  await page.waitForTimeout(4300);
  await f.getByRole("heading", { name: "需求空间", exact: true }).waitFor();
  pass("右侧会话 A/B 绑定自动切换；返回列表不会被轮询强制打开");
  let a = await mcp("create", {
    title: "Agent 生命周期",
    text: "验收标准：支持按需读取。",
    commandId: randomUUID(),
    role: "产品经理",
  });
  const cmd = async (name, args) =>
    (a = await mcp(name, {
      id: a.id,
      expectedRevision: a.revision,
      commandId: randomUUID(),
      ...args,
    }));
  await cmd("comment", {
    body: "已逐项核对",
    kind: "review",
    role: "评审员",
    anchor: { from: 0, to: 4, quote: "验收标准" },
    documentRevision: a.documentRevision,
  });
  await cmd("resolve", { commentId: a.comments[0].id, resolved: true });
  await cmd("bind", { unbind: true });
  assert.notEqual((await mcp("bound")).requirement?.id, a.id);
  await cmd("bind", {});
  await cmd("archive", { archived: true });
  assert.equal((await mcp("list", { archived: true })).items[0].id, a.id);
  await cmd("archive", { archived: false });
  assert.equal((await mcp("get", { id: b.id }, "b")).title, b.title);
  pass("10 项 MCP 工具全闭环：创建、编辑、查询、划词、解决、绑定与归档恢复");
  // Exercise the history management UI against enough native records to require pagination.
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.style.colorScheme = "light";
    window.dispatchEvent(new Event("lumo:theme-change"));
    window.__qa.hub.getState().update({
      page: "plugin",
      pluginSurface: "sidebar",
      pluginId: "lumo.requirements",
      tool: null,
    });
  });
  f = page.locator('iframe[title="需求空间"]:visible').contentFrame();
  await f.getByRole("heading", { name: "需求空间", exact: true }).waitFor();
  let history;
  for (let n = 1; n <= 52; n++)
    history = await mcp("create", {
      title: "分页验收需求 " + String(n).padStart(2, "0"),
      text: "历史文档的正文检索与归档恢复验收。",
      commandId: randomUUID(),
      role: "产品经理",
    });
  history = await mcp("status", {
    id: history.id,
    expectedRevision: history.revision,
    status: "ready",
    note: "历史列表的状态过滤验收",
    commandId: randomUUID(),
  });
  await f.getByRole("textbox", { name: "搜索需求" }).fill("分页验收需求");
  await f.getByText("第 1–50 份，共 52 份", { exact: true }).waitFor();
  assert.equal(await f.locator(".req-table-row").count(), 50);
  await f.getByRole("button", { name: "下一页", exact: true }).click();
  await f.getByText("第 51–52 份，共 52 份", { exact: true }).waitFor();
  await f.locator(".req-table-row").nth(2).waitFor({ state: "hidden" });
  assert.equal(await f.locator(".req-table-row").count(), 2);
  await f.getByRole("combobox", { name: "筛选需求状态" }).click();
  await f.getByRole("option", { name: "待开发", exact: true }).click();
  await f.getByRole("button", { name: /分页验收需求 52/ }).waitFor();
  assert.equal(await f.locator(".req-table-row").count(), 1);
  await f.getByRole("button", { name: /分页验收需求 52/ }).click();
  await f.getByRole("heading", { name: "分页验收需求 52", exact: true }).waitFor();
  await f.getByRole("button", { name: "归档需求", exact: true }).click();
  await f.getByRole("button", { name: "确认", exact: true }).click();
  await f.getByRole("button", { name: "恢复需求", exact: true }).waitFor();
  assert.equal((await mcp("get", { id: history.id })).archived, true);
  await f.getByRole("button", { name: "返回需求列表" }).click();
  await f.getByRole("heading", { name: "没有匹配的需求" }).waitFor();
  await f.getByRole("button", { name: "已归档", exact: true }).click();
  await f.getByRole("button", { name: /分页验收需求 52/ }).click();
  await f.getByRole("button", { name: "恢复需求", exact: true }).click();
  await f.getByRole("button", { name: "确认", exact: true }).click();
  await f.getByRole("button", { name: "归档需求", exact: true }).waitFor();
  assert.equal((await mcp("get", { id: history.id })).archived, false);
  await f.getByRole("button", { name: "返回需求列表" }).click();
  await f.getByRole("button", { name: "已归档", exact: true }).click();
  await f.getByRole("combobox", { name: "筛选需求状态" }).click();
  await f.getByRole("option", { name: "所有状态", exact: true }).click();
  await f.getByText("第 1–50 份，共 52 份", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(screens, "requirements-history-light-1560.png") });
  pass("历史管理台搜索、52 份文档分页、状态筛选和 UI 归档恢复；编辑优先级持久化");
  // Association management: explicit multi-select, project inheritance, removal, reopen and in-chat default.
  await f.getByRole("button", { name: "新建需求", exact: true }).click();
  await f.getByRole("textbox", { name: "需求标题", exact: true }).fill("跨会话与项目协作需求");
  await f.getByRole("button", { name: "选择关联会话或项目" }).click();
  await f.getByRole("textbox", { name: "搜索关联目标" }).fill("验收会话");
  await f.getByRole("button", { name: "关联会话 验收会话 a", exact: true }).click();
  await f.getByRole("button", { name: "关联会话 验收会话 b", exact: true }).click();
  await f.getByRole("tab", { name: "项目", exact: true }).click();
  await f.getByRole("button", { name: "关联项目 团队看板项目", exact: true }).click();
  await page.screenshot({ path: resolve(screens, "requirements-create-associations.png") });
  await f.getByRole("button", { name: "创建需求", exact: true }).click();
  await f.getByRole("heading", { name: "跨会话与项目协作需求", exact: true }).waitFor();
  let associated = (await mcp("list", { query: "跨会话与项目协作需求" })).items[0];
  associated = await mcp("get", { id: associated.id });
  assert.deepEqual(associated.associations, { sessionIds: ["a", "b"], projectIds: ["p"] });
  assert.equal(
    (await mcp("bound", {}, "c")).requirements.some((r) => r.id === associated.id),
    true,
  );
  assert.equal(
    (await mcp("bound", {}, "d")).requirements.some((r) => r.id === associated.id),
    false,
  );
  await f.getByRole("button", { name: "管理关联", exact: true }).click();
  associated = await mcp("bind", {
    id: associated.id,
    expectedRevision: associated.revision,
    commandId: randomUUID(),
    sessionIds: ["a", "b", "d"],
    projectIds: ["p"],
  });
  await f.getByText("v" + associated.revision, { exact: true }).waitFor();
  await f.getByRole("button", { name: "保存关联", exact: true }).click();
  await f.getByText(/需求已更新（当前/).waitFor();
  assert.deepEqual((await mcp("get", { id: associated.id })).associations, {
    sessionIds: ["a", "b", "d"],
    projectIds: ["p"],
  });
  await f
    .getByRole("dialog", { name: "管理需求关联" })
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await f.getByRole("button", { name: "管理关联", exact: true }).click();
  await f.getByRole("button", { name: "移除会话关联 验收会话 d", exact: true }).click();
  await f.getByRole("button", { name: "移除会话关联 验收会话 b", exact: true }).click();
  await f.getByRole("button", { name: "移除项目关联 团队看板项目", exact: true }).click();
  await f.getByRole("button", { name: "保存关联", exact: true }).click();
  await f.getByRole("dialog", { name: "管理需求关联" }).waitFor({ state: "hidden" });
  associated = await mcp("get", { id: associated.id });
  assert.deepEqual(associated.associations, { sessionIds: ["a"], projectIds: [] });
  assert.equal(
    (await mcp("bound", {}, "c")).requirements.some((r) => r.id === associated.id),
    false,
  );
  assert.equal(
    (await mcp("bound", {}, "b")).requirements.some((r) => r.id === associated.id),
    false,
  );
  assert.equal((await mcp("get", { id: b.id }, "b")).title, b.title);
  await page.evaluate(() => window.__qa.hub.getState().update({ page: "settings" }));
  await page.evaluate(() =>
    window.__qa.hub.getState().update({ page: "plugin", pluginId: "lumo.requirements" }),
  );
  f = page.locator('iframe[title="需求空间"]:visible').contentFrame();
  await f.getByRole("button", { name: /跨会话与项目协作需求/ }).click();
  await f.getByRole("button", { name: "管理关联" }).click();
  await f.getByRole("button", { name: "移除会话关联 验收会话 a", exact: true }).waitFor();
  await f.getByRole("button", { name: "取消", exact: true }).click();
  await page.evaluate(() => {
    window.__qa.hub.getState().update({
      page: "workbench",
      activeSession: "d",
      pluginSurface: "tool",
      pluginId: "lumo.requirements",
      tool: "files",
      toolWidth: 900,
    });
    window.__qa.dock
      .getState()
      .open("plugin", { sessionId: "d", pluginId: "lumo.requirements", title: "需求" });
  });
  f = page.locator('.tool-pane:not([hidden]) iframe[title="需求空间"]').contentFrame();
  await f.getByRole("button", { name: "新建需求", exact: true }).click();
  await f.getByRole("button", { name: "移除会话关联 验收会话 d", exact: true }).waitFor();
  await f.getByRole("textbox", { name: "需求标题", exact: true }).fill("会话内自动关联需求");
  await f.getByRole("button", { name: "创建需求", exact: true }).click();
  await f.getByRole("heading", { name: "会话内自动关联需求", exact: true }).waitFor();
  assert.deepEqual((await mcp("bound", {}, "d")).requirement.associations, {
    sessionIds: ["d"],
    projectIds: [],
  });
  await page.screenshot({ path: resolve(screens, "requirements-associated-detail.png") });
  pass("关联选择器可搜索多选会话/项目，项目内可发现，管理增删与重开持久化，会话内创建自动关联");
  await verifyRichRequirements({ page, rpc, mcp, screens, pass });
  await page.evaluate(async () => {
    const s = window.__qa.hub.getState();
    s.update({ plugins: s.plugins.map((p) => ({ ...p, enabled: false })) });
    await window.__qa.hub.getState().save();
  });
  const revoked = structuredClone(snapshot);
  revoked.plugins[0].enabled = false;
  await rpc("snapshot", revoked);
  const r = await rpc("rpc", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "lumo_requirements_requirements_get", arguments: { id: a.id } },
  });
  assert.equal(r.result.isError, true);
  assert.equal(
    (await rpc("rpc", { jsonrpc: "2.0", id: 1, method: "tools/list" })).result.tools.length,
    0,
  );
  await rpc("snapshot", snapshot);
  pass("插件停用后无法发现或调用工具");
  await page.context().tracing.stop({ path: resolve(root, "trace.zip") });
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(root, "result.json"),
    JSON.stringify({ passed: true, checks, screenshots: screens, nativeRoot, errors }, null, 2),
  );
  console.log("Requirements plugin verified:", checks.length);
} catch (e) {
  if (page) {
    await page.context().tracing.stop({ path: resolve(root, "trace-failure.zip") });
    await page.screenshot({ path: resolve(screens, "failure.png") });
    await writeFile(
      resolve(root, "debug.json"),
      JSON.stringify({
        body: await page.locator("body").innerText(),
        frames: await Promise.all(
          page.frames().map(async (f) => ({
            url: f.url(),
            text: await f
              .locator("#root")
              .innerText()
              .catch(() => ""),
            events: await f.evaluate(() => window.__submitEvents).catch(() => []),
            forms: await f
              .locator("form")
              .evaluateAll((forms) =>
                forms.map((f) => ({
                  valid: f.checkValidity(),
                  invalid: [...f.querySelectorAll(":invalid")].map((x) => ({
                    message: x.validationMessage,
                    value: x.value,
                  })),
                })),
              )
              .catch(() => []),
          })),
        ),
        calls: await page.evaluate(() =>
          window.__calls.map(({ command, args }) => ({
            command,
            action: args.action,
            sessionId: args.sessionId,
            list:
              command === "plugin_requirements" && args.action === "list" ? args.args : undefined,
          })),
        ),
      }),
    );
  }
  await writeFile(
    resolve(root, "failure.json"),
    JSON.stringify({ checks, errors, error: String(e.stack) }, null, 2),
  );
  throw e;
} finally {
  await browser.close();
  server.close();
  native.stdin.end();
  await writeFile(resolve(root, "native.log"), nativeLog);
}
