import { verifyStreamingLayout } from "./lib/verify-streaming-layout.mjs";
// Production conversation/plugin UI against real Rust/SQLite records. Browser
// transport substitutes for Tauri IPC; no user workspace or remote server used.
import { build } from "vite";
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const baseline = process.env.LUMO_QA_BASELINE === "1";
const root = resolve(
    baseline
      ? "work/session-deliveries-2026-11-25/baseline"
      : process.env.LUMO_QA_WEBKIT === "1"
        ? "work/session-deliveries-2026-11-25/webkit"
        : "work/session-deliveries-2026-11-25",
  ),
  out = resolve(root, "browser");
await mkdir(root, { recursive: true });
const plugins = await Promise.all(
  ["requirements", "figma", "deploy", "team-console"].map(async (name) => ({
    id: "lumo." + name,
    path: "/qa/" + name,
    enabled: true,
    manifest: JSON.parse(await readFile(`plugins/${name}/lumo.plugin.json`)),
    panelHtml: await readFile(`plugins/${name}/panel.html`, "utf8"),
    script: await readFile(`plugins/${name}/index.js`, "utf8"),
  })),
);
const start = Date.now();
const snapshot = {
  version: 1,
  agents: [],
  profiles: [],
  roles: [],
  resources: [],
  plugins,
  workspaces: [{ id: "project", name: "验收项目", path: "/qa/project" }],
  sessions: ["a", "b"].map((id) => ({
    id,
    name: "成果验收 " + id,
    workspaceId: id === "a" ? "project" : "",
    agentId: "codex",
    profileId: "",
    mode: "single",
    roleIds: [],
    nativeIds: {},
    status: "completed",
    created: 1,
    messages: [
      {
        id: "result-" + id,
        role: "assistant",
        name: "需求专家",
        time: start - 1000,
        finishedAt: start + 100000,
        status: "completed",
        blocks: [
          { id: "text-" + id, type: "text", text: "需求已在需求空间管理，附加文件只是导出快照。" },
        ],
      },
    ],
  })),
  activeSession: "a",
  activeWorkspace: "project",
  page: "workbench",
  tool: "files",
  pluginId: "",
  pluginSurface: "",
  toolWidth: 700,
  petEnabled: false,
  ready: true,
};
const native = spawn(
  "cargo",
  [
    "test",
    "--manifest-path",
    "apps/desktop/src-tauri/Cargo.toml",
    "--lib",
    "session_deliveries::tests::fixture_rpc",
    "--",
    "--exact",
    "--ignored",
    "--nocapture",
  ],
  {
    env: { ...process.env, LUMO_DELIVERIES_QA_ROOT: resolve(root, "data-" + randomUUID()) },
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
native.on("exit", (c) => {
  if (c) readyReject(Error(nativeLog));
  for (const p of requests.values()) p.reject(Error("Native fixture exited"));
});
createInterface({ input: native.stdout }).on("line", (line) => {
  if (line.includes("DELIVERIES_QA_READY")) readyResolve();
  const i = line.indexOf("DELIVERIES_QA {");
  if (i < 0) return;
  const r = JSON.parse(line.slice(i + 14));
  const p = requests.get(r.id);
  if (p) {
    requests.delete(r.id);
    void (r.error ? p.reject(Error(r.error)) : p.resolve(r.result));
  }
});
const rpc = (action, args = {}, sessionId = "a", method = "") =>
  new Promise((resolve, reject) => {
    const id = randomUUID();
    requests.set(id, { resolve, reject });
    native.stdin.write(JSON.stringify({ id, action, args, sessionId, method }) + "\n");
  });
let browser, server, page;
const checks = [];
const pass = (s) => {
  checks.push(s);
  console.log("PASS", s);
};
try {
  await ready;
  await rpc("snapshot", snapshot);
  const first = await rpc(
    "requirements",
    { title: "原始需求基线", text: "需求原文：必须直接关联真实管理文档。", commandId: "first" },
    "a",
    "create",
  );
  const second = await rpc(
    "requirements",
    { title: "第二份需求", text: "第二份文档独立维护。", commandId: "second" },
    "a",
    "create",
  );
  await rpc("requirements", { title: "OTHER_SESSION_PRIVATE", commandId: "other" }, "b", "create");
  await rpc(
    "requirements",
    {
      id: first.id,
      expectedRevision: 1,
      text: "最新需求正文：支持直达文档和评论。",
      commandId: "edit",
    },
    "a",
    "edit",
  );
  const design = await rpc(
    "design",
    { projectId: "qa-design", name: "会话设计原稿", commandId: "design" },
    "a",
    "create",
  );
  snapshot.sessions[0].pluginContexts = [
    {
      id: "design-ref",
      pluginId: "lumo.figma",
      label: "会话设计原稿",
      scope: {
        projectId: "qa-design",
        fileKey: "qa-design",
        nodeId: design.pageIds[0],
        access: "write",
      },
      dataKey: "qa",
    },
  ];
  await rpc("snapshot", snapshot);
  await rpc("seed");
  const metadata = await rpc("read");
  await writeFile(resolve(root, "metadata.json"), JSON.stringify(metadata, null, 2));
  assert.equal(metadata.resources.length, 4);
  assert(!JSON.stringify(metadata).includes("最新需求正文"));
  assert(!JSON.stringify(metadata).includes("QA_DEPLOY_LOG"));
  assert(!JSON.stringify(metadata).includes("OTHER_SESSION_PRIVATE"));
  pass("Rust/SQLite returns four linked records and excludes bodies, logs and other conversations");
  const bridge = `export const desktop=true,uid=()=>crypto.randomUUID(),errorText=e=>String(e?.message||e),formatTime=v=>new Date(v).toLocaleTimeString(),chooseDirectory=async()=>null,chooseFile=async()=>null;const snapshot=${JSON.stringify(snapshot)};export async function call(command,args={}){let action,method,payload=args.args||{};if(command==='session_deliveries'){action='read'}else if(command==='plugin_requirements'){action='requirements';method=args.action}else if(command==='plugin_design'){action='design';method=args.action}else if(command==='plugin_deploy'){action='deploy';method=args.action}else if(command==='plugin_editor'){action='editor';method=args.action}else if(command==='save_state'){action='snapshot';payload=args.snapshot}if(action){const r=await fetch('/native',{method:'POST',body:JSON.stringify({action,args:payload,sessionId:args.sessionId||'a',method})});const d=await r.json();if(d.error)throw Error(d.error);return d.result;}if(command==='load_state')return structuredClone(snapshot);if(command==='git_changes'||command==='project_git_info')return {repository:false,files:[]};if(command==='resolve_workspace_path')return '/qa/project';if(command==='list_workspace_files'||command==='terminal_list'||command==='agent_commands'||command==='search_project_files')return [];if(command==='plugin_tool_pending')return [];if(command==='library_directory')return '/qa/library';return null;}`;
  const source = `import React from'react';import{createRoot}from'react-dom/client';import{Conversation}from'./components/Conversation';import{ActivityFloat}from'./components/ActivityFloat';import{useExecutionFloat}from'./lib/execution-float-state';import{ToolPanel}from'./components/Tools';import{useHub}from'./lib/store';import{useSessionDeliveries}from'./lib/session-deliveries';import{useToolDock}from'./lib/tool-dock';import'./styles.less';import'./theme.less';useHub.setState(${JSON.stringify(snapshot)});window.__qa={hub:useHub,deliveries:useSessionDeliveries,dock:useToolDock,float:useExecutionFloat};createRoot(document.getElementById('root')).render(<div style={{height:'100vh',display:'grid',gridTemplateColumns:'minmax(0,1fr) 700px'}}><div className="workbench"><Conversation/><ActivityFloat/></div><aside className="app-tools" style={{width:700,height:'100vh'}}><ToolPanel activeTab="files"/></aside></div>);`;
  await build({
    logLevel: "warn",
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: out, emptyOutDir: true },
    plugins: [
      {
        name: "delivery-qa",
        enforce: "pre",
        resolveId(source, importer) {
          if (source === "\0qa-bridge") return source;
          if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
            return importer.endsWith("/PluginHost.tsx") ? "\0qa-preview-bridge" : "\0qa-bridge";
          if (
            ["@tauri-apps/api/event", "@tauri-apps/api/window", "@tauri-apps/api/webview"].includes(
              source,
            )
          )
            return "\0qa-os";
        },
        load(id) {
          if (id === "\0qa-preview-bridge")
            return `export * from '\0qa-bridge';export const desktop=false;`;
          if (id === "\0qa-bridge") return bridge;
          if (id === "\0qa-os")
            return `export const listen=async()=>()=>{},emit=async()=>{},getCurrentWindow=()=>({onDragDropEvent:async()=>()=>{}}),getCurrentWebview=()=>({onDragDropEvent:async()=>()=>{}});`;
        },
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
          if (
            baseline &&
            [
              "apps/desktop/src/lib/markdown-cache.ts",
              "apps/desktop/src/components/MessageMarkdown.tsx",
              "apps/desktop/src/lib/use-conversation-scroll.ts",
              "apps/desktop/src/styles.less",
            ].some((p) => resolve(p) === id)
          )
            return execFileSync("git", ["show", "HEAD:" + id.slice(resolve(".").length + 1)], {
              encoding: "utf8",
            });
        },
      },
    ],
  });
  server = createServer(async (req, res) => {
    try {
      if (req.url === "/native") {
        let raw = "";
        for await (const c of req) raw += c;
        const r = JSON.parse(raw);
        try {
          res.end(JSON.stringify({ result: await rpc(r.action, r.args, r.sessionId, r.method) }));
        } catch (e) {
          res.end(JSON.stringify({ error: e.message }));
        }
        return;
      }
      const file = resolve(
        out,
        "." + (req.url === "/" ? "/index.html" : new URL(req.url, "http://localhost").pathname),
      );
      if (!file.startsWith(out + "/")) throw Error();
      res.setHeader(
        "content-type",
        { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)] ||
          "application/octet-stream",
      );
      res.end(await readFile(file));
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  browser = await (process.env.LUMO_QA_WEBKIT === "1" ? webkit : chromium).launch({
    headless: true,
    ...(process.env.LUMO_QA_WEBKIT === "1" ? {} : { channel: "chrome" }),
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(20000);
  page.setDefaultNavigationTimeout(60000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port, { waitUntil: "domcontentloaded" });
  console.log("PASS page loaded");
  await page
    .locator(".execution-float .session-delivery-card")
    .first()
    .waitFor({ state: "attached" });
  assert.equal(await page.locator(".conversation .session-deliveries").count(), 0);
  await page.evaluate(() => window.__qa.float.setState({ manualOpen: true }));
  await page.getByRole("button", { name: "查看全部 4 项成果" }).click();
  assert.equal(await page.locator(".session-deliveries .session-delivery-card").count(), 4);
  assert(
    !(await page.locator(".session-deliveries").innerText()).includes("OTHER_SESSION_PRIVATE"),
  );
  pass("conversation lists all linked original records without model-generated Markdown links");
  await page
    .locator(".session-deliveries .session-delivery-card")
    .filter({ hasText: "原始需求基线" })
    .click();
  let frame = page.locator('iframe[title="需求空间"]:visible').contentFrame();
  await frame.getByText("最新需求正文：支持直达文档和评论。", { exact: true }).waitFor();
  assert.equal((await rpc("requirements", {}, "a", "bound")).requirement.id, second.id);
  pass(
    "clicking a non-default requirement opens that exact latest document without changing bindings",
  );
  await page
    .locator(".session-deliveries .session-delivery-card")
    .filter({ hasText: "第二份需求" })
    .click();
  await frame.getByText("第二份文档独立维护。", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(root, "requirement-linked.png") });
  await page
    .locator(".session-deliveries .session-delivery-card")
    .filter({ hasText: "会话设计原稿" })
    .click();
  frame = page.locator('iframe[title="Design"]:visible').contentFrame();
  await frame.getByText("会话设计原稿", { exact: true }).first().waitFor();
  pass("design card opens the existing editable project");
  await page
    .locator(".session-deliveries .session-delivery-card")
    .filter({ hasText: "部署任务" })
    .click();
  frame = page.locator('iframe[title="部署空间"]:visible').contentFrame();
  await frame.getByText("QA_DEPLOY_LOG", { exact: true }).waitFor();
  pass("deployment card opens the exact persisted job and its real log");
  await page.screenshot({ path: resolve(root, "deployment-linked.png") });
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      roles: [{ id: "lead", name: "总调度", color: "#779", identity: "fixture" }],
      sessions: h.getState().sessions.map((s) =>
        s.id === "a"
          ? {
              ...s,
              mode: "team",
              teamRun: {
                id: "qa-team",
                userMessageId: "u",
                status: "complete",
                coordinatorId: "lead",
                memberIds: ["lead"],
                selectionMode: "auto",
                tasks: [],
                timeline: [],
                round: 1,
                revision: 1,
                governance: {
                  kind: "general",
                  brief: "核验插件交付",
                  reason: "测试",
                  reviewerId: "",
                  artifacts: [],
                  finalArtifacts: [],
                },
              },
            }
          : s,
      ),
      tool: "files",
      pluginId: "lumo.team-console",
      pluginSurface: "tool",
    });
  });
  frame = page.locator('iframe[title="团队执行台"]:visible').contentFrame();
  await frame.getByRole("button", { name: /交付成果|Deliverables/ }).click();
  await frame.getByRole("region", { name: /插件成果|Plugin deliverables/ }).waitFor();
  await frame.getByRole("button").filter({ hasText: "原始需求基线" }).click();
  frame = page.locator('iframe[title="需求空间"]:visible').contentFrame();
  await frame.getByText("最新需求正文：支持直达文档和评论。", { exact: true }).waitFor();
  pass("team console lists plugin originals and opens the exact requirement from the pipeline");
  await page.screenshot({ path: resolve(root, "pipeline-delivery-linked.png") });
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      activeSession: "b",
      activeWorkspace: "",
      pluginId: "",
      pluginSurface: "",
    });
  });
  await page.waitForFunction(
    () => window.__qa.deliveries.getState().sessions.b?.resources.length === 1,
  );
  assert.equal(await page.locator(".session-deliveries .session-delivery-card").count(), 1);
  assert(!(await page.locator(".session-deliveries").innerText()).includes("原始需求基线"));
  pass("switching conversations never reuses another conversation record list");
  await verifyStreamingLayout(page, root);
  pass("streamed table keeps stable column widths, follow position and scrollback");
  for (const f of page.frames())
    assert(
      !/Cannot read properties|undefined is not an object|TypeError:/.test(
        await f.locator("body").innerText(),
      ),
      "caught plugin UI exception",
    );
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(root, "ui-result.json"),
    JSON.stringify(
      {
        passed: true,
        engine:
          process.env.LUMO_QA_WEBKIT === "1"
            ? "WebKit + production React plugins + real Rust/SQLite"
            : "Chrome + production React plugins + real Rust/SQLite",
        checks,
        errors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  if (page) {
    await page.screenshot({ path: resolve(root, "failure.png") });
    await writeFile(resolve(root, "failure-dom.txt"), await page.locator("body").innerText());
  }
  await writeFile(
    resolve(root, "failure.json"),
    JSON.stringify({ checks, error: String(error.stack), nativeLog }, null, 2),
  );
  throw error;
} finally {
  await browser?.close();
  server?.close();
  native.stdin.end();
  await writeFile(resolve(root, "native.log"), nativeLog);
}
