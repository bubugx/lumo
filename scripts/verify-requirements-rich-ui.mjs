// Actual React plugin + PluginHost with SQLite/MCP in a native test process.
// Only the Tauri transport and unrelated OS calls are fixtures.
import { build } from "vite";
import { verifyAgentMarkdown, verifyRichRequirements } from "./verify-rich-requirements.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const root = resolve("work/deploy/requirements-rich-qa"),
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
        if (source === "@tauri-apps/api/webview" && importer?.endsWith("/Conversation.tsx"))
          return "\0qa-webview";
      },
      load(id) {
        if (id === "\0qa-webview")
          return "export const getCurrentWebview=()=>({onDragDropEvent:async()=>()=>{}});";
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
        if (id.endsWith("/src/components/PluginHost.tsx"))
          return code.replace(
            'import { call, desktop, errorText } from "../lib/bridge";',
            'import { call, errorText } from "../lib/bridge"; const desktop = false;',
          );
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
  process.env.LUMO_REQUIREMENTS_QA_BINARY || "cargo",
  process.env.LUMO_REQUIREMENTS_QA_BINARY
    ? ["requirements::tests::fixture_rpc", "--exact", "--ignored", "--nocapture"]
    : [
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
  const f = page.frameLocator('iframe[title="需求空间"]');
  await f.getByRole("heading", { name: "需求空间", exact: true }).waitFor();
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
  await page
    .locator('.tool-pane:not([hidden]) iframe[title="需求空间"]')
    .contentFrame()
    .getByRole("heading", { name: "需求空间", exact: true })
    .waitFor();
  await verifyAgentMarkdown({
    page,
    f: page.locator('.tool-pane:not([hidden]) iframe[title="需求空间"]').contentFrame(),
    mcp,
    screens,
    pass,
  });
  if (!process.argv.includes("--agent-markdown"))
    await verifyRichRequirements({ page, rpc, mcp, screens, pass });
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(
      root,
      process.argv.includes("--agent-markdown") ? "agent-markdown-result.json" : "rich-result.json",
    ),
    JSON.stringify({ passed: true, checks, errors }, null, 2),
  );
} catch (e) {
  if (page) {
    await page.screenshot({ path: resolve(screens, "failure.png") });
    await writeFile(
      resolve(root, "debug.json"),
      JSON.stringify({
        body: await page.locator("body").innerText(),
        frames: await Promise.all(
          page.frames().map(async (f) => ({
            url: f.url(),
            text: await f
              .locator("body")
              .innerText()
              .catch(() => ""),
            forms: await f
              .locator("form")
              .evaluateAll((forms) =>
                forms.map((f) => ({
                  html: f.outerHTML,
                  valid: f.checkValidity(),
                  invalid: [...f.querySelectorAll(":invalid")].map((x) => ({
                    name: x.outerHTML,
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
