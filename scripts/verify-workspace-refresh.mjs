import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";

// Exercise the production App, store, sidebar, file workbench and Monaco.
// Only native IPC is replaced; file reads can be delayed to reproduce edit races.
const output = process.env.LUMO_QA_OUTPUT
  ? resolve(process.env.LUMO_QA_OUTPUT)
  : await mkdtemp(join(tmpdir(), "lumo-workspace-refresh-"));
const artifacts = resolve(process.env.LUMO_QA_ARTIFACTS || output);
await mkdir(artifacts, { recursive: true });
const workspaces = [
  { id: "p", name: "Pinned project", path: "/qa/p", pinnedAt: 1 },
  ...["a", "b", "c"].map((id) => ({ id, name: "Project " + id.toUpperCase(), path: "/qa/" + id })),
];
const sessions = ["a", "b", "c"].map((id) => ({
  id: "s-" + id,
  workspaceId: id,
  name: "Session " + id.toUpperCase(),
  mode: "single",
  agentId: "codex",
  created: 1,
  permissionMode: "auto",
  nativeIds: {},
  roleIds: [],
  messages: [],
  status: "idle",
}));
const files = {
  "example.ts":
    "export const answer = 'INITIAL';\n" +
    Array.from({ length: 100 }, (_, i) => "// Line " + i).join("\n"),
  "notes.md": "# Initial notes\n",
  "image.svg":
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="green"/></svg>',
  ".prettierignore": "node_modules\n",
  ".gitignore": "dist\n",
  ".env.example": "MODE=qa\n",
  "README.md": "# File icons\n",
  "page.html": "<!doctype html><title>QA</title>",
  "package.json": "{}",
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "report.pdf": "QA fixture",
  "document.docx": "QA fixture",
  "slides.pptx": "QA fixture",
  "sample.png": "QA fixture",
  ts: "Extensionless file",
  constructor: "Unknown file",
  "PHOTO.PNG": "Uppercase image fixture",
};
const snapshot = {
  version: 1,
  agentStateVersion: 1,
  agents: [],
  profiles: [],
  roles: [],
  resources: [],
  plugins: [],
  workspaces,
  sessions,
  activeSession: "s-b",
  activeWorkspace: "b",
  toolWidth: 900,
};

await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  logLevel: "warn",
  build: { outDir: join(output, "site"), emptyOutDir: true },
  plugins: [
    {
      name: "workspace-refresh-fixture",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
      },
      load(id) {
        if (id !== "\0qa-bridge") return;
        return `
export const desktop=false,uid=()=>crypto.randomUUID(),errorText=e=>e.message||String(e);
export const chooseDirectory=async()=>null,chooseFile=async()=>null,formatTime=value=>String(value);
export const qa={files:${JSON.stringify(files)},originals:${JSON.stringify(files)},versions:{},calls:[],assetReads:0};
qa.change=(path,value)=>{if(value===null)delete qa.files[path];else qa.files[path]=value;qa.versions[path]=(qa.versions[path]||0)+1;};
const snapshot=${JSON.stringify(snapshot)};
export async function call(command,args={}){
  qa.calls.push({command,...args});
  if(command==='load_state')return structuredClone(snapshot);
  if(command==='save_state'){qa.saved=structuredClone(args.snapshot);return;}
  if(command==='detect_agents')return args.agents.map(agent=>({...agent,installed:true}));
  if(command==='scan_resources')return [];
  if(command==='file_preview_access')return {editable:true};
  if(command==='list_workspace_files'){
    if(args.path==='fixtures')return [{name:'case.ts',path:'fixtures/case.ts',directory:false}];
    return [...Object.keys(qa.files).map(path=>({path,name:path,directory:false})),{name:'fixtures',path:'fixtures',directory:true}];
  }
  if(command==='search_workspace_files')return Object.keys(qa.files).filter(path=>path.includes(args.query)).map(path=>({path,name:path,directory:false}));
  if(command==='read_preview_size'){if(!(args.path in qa.files))throw Error('File removed');return qa.files[args.path].length;}
  if(command==='read_preview_page'){if(typeof args.workspaceOnly!=='boolean')throw Error('missing required key workspaceOnly');return {revision:String(qa.versions[args.path]||0),bytes:qa.files[args.path]?.length||0};}
  if(command==='read_preview_file'){
    if(qa.failRead===args.path)throw Error('Temporary filesystem read failure');
    if(!(args.path in qa.files))throw Error('File removed');
    const value=qa.files[args.path];
    if(qa.pauseRead===args.path)await new Promise(done=>{qa.resumeRead=()=>{qa.pauseRead='';delete qa.resumeRead;done();};});
    return value;
  }
  if(command==='git_file_original')return qa.originals[args.path]??'';
  if(command==='git_changes'){
    const value={branch:'main',files:[...new Set([...Object.keys(qa.files),...Object.keys(qa.originals)])].filter(path=>qa.files[path]!==qa.originals[path]).map(path=>({path,status:!(path in qa.files)?'D':path in qa.originals?'M':'??',stamp:String(qa.versions[path]||0)}))};
    if(qa.pauseGit)await new Promise(done=>{qa.resumeGit=()=>{qa.pauseGit=false;delete qa.resumeGit;done();};});
    return value;
  }
  if(command==='write_workspace_file'){qa.change(args.path,args.content);return;}
  if(command==='read_preview_asset'){qa.assetReads++;return {data:btoa(qa.files[args.path])};}
  if(command==='task_checkpoint_file')return {before:'export const checkpoint = 1;',after:'export const checkpoint = 2;'};
  return null;
}`;
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx"))
          return (
            code +
            `
import{qa}from'./lib/bridge';import{useHub as qaHub}from'./lib/store';import{useToolDock as qaDock}from'./lib/tool-dock';
window.__qa={...qa,fixture:qa,hub:qaHub,dock:qaDock};
`
          );
      },
    },
  ],
});
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://localhost").pathname;
    const file = resolve(output, "site", "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(join(output, "site") + "/")) throw Error("Invalid path");
    response.setHeader(
      "content-type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)] ||
        "application/octet-stream",
    );
    response.end(await readFile(file));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = "http://127.0.0.1:" + server.address().port;
console.log("Workspace refresh preview: " + url);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const checks = [],
  errors = [],
  editorCancellations = [];
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.clock.install();
page.setDefaultTimeout(12000);
page.on("pageerror", (error) => {
  // Monaco 0.55 rejects its word-highlight timer when an editor is disposed.
  // Record that expected cancellation separately from application failures.
  if (
    error.name === "Canceled" &&
    error.message === "Canceled" &&
    error.stack?.includes("/assets/WorkspaceCodeEditor-")
  ) {
    editorCancellations.push(error.stack);
  } else errors.push(error.stack || error.message);
});
page.on("dialog", (dialog) => {
  errors.push("Unexpected dialog: " + dialog.message());
  void dialog.dismiss();
});
const viewer = page.locator(".tool-pane:not([hidden])");
const editor = viewer.locator(".workspace-file-editor:not([hidden])");
const codeContains = async (text) => {
  await page.waitForFunction(
    (value) =>
      [
        ...document.querySelectorAll(
          ".tool-pane:not([hidden]) .workspace-file-editor:not([hidden]) .view-line",
        ),
      ].some((line) => line.textContent.includes(value)),
    text,
  );
};
const order = () =>
  page
    .locator(".project-group > .sidebar-sort-row")
    .evaluateAll((rows) => rows.map((row) => row.dataset.sortId));
const waitOrder = async (expected) => {
  await page.waitForFunction(
    (value) =>
      JSON.stringify(
        [...document.querySelectorAll(".project-group > .sidebar-sort-row")].map(
          (row) => row.dataset.sortId,
        ),
      ) === JSON.stringify(value),
    expected,
  );
  assert.deepEqual(await order(), expected);
};
const status = (id, running) =>
  page.evaluate(
    ({ id, running }) => {
      const hub = window.__qa.hub.getState();
      hub.update({
        sessions: hub.sessions.map((session) =>
          session.id === id ? { ...session, status: running ? "thinking" : "completed" } : session,
        ),
      });
    },
    { id, running },
  );
const change = (path, value, event = true, detail = { cwd: "/qa/b" }) =>
  page.evaluate(
    ({ path, value, event, detail }) => {
      window.__qa.fixture.change(path, value);
      if (event) window.dispatchEvent(new CustomEvent("lumo:files-changed", { detail }));
    },
    { path, value, event, detail },
  );
const gitCalls = () =>
  page.evaluate(() => window.__qa.fixture.calls.filter((call) => call.command === "git_changes"));

try {
  await page.addInitScript(() => {
    localStorage.setItem("lumo.onboarding.v1", "complete");
    if (!localStorage.getItem("lumo.sidebar-order.v1"))
      localStorage.setItem(
        "lumo.sidebar-order.v1",
        JSON.stringify({ projects: ["a", "b", "c"], pinnedProjects: ["p"] }),
      );
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__qa?.hub.getState().ready);
  await waitOrder(["p", "a", "b", "c"]);
  await status("s-b", true);
  await waitOrder(["p", "b", "a", "c"]);
  await status("s-b", false);
  await waitOrder(["p", "b", "a", "c"]);
  await status("s-a", true);
  await waitOrder(["p", "a", "b", "c"]);
  await status("s-c", true);
  await waitOrder(["p", "c", "a", "b"]);
  await status("s-c", false);
  await waitOrder(["p", "c", "a", "b"]);
  await status("s-a", false);
  await waitOrder(["p", "c", "a", "b"]);
  await page.evaluate(async () => {
    await window.__qa.hub.getState().save();
  });
  assert.deepEqual(
    await page.evaluate(() =>
      window.__qa.fixture.saved.workspaces.filter((w) => !w.pinnedAt).map((w) => w.id),
    ),
    ["c", "a", "b"],
  );
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(localStorage.getItem("lumo.sidebar-order.v1")).projects),
    ["c", "a", "b"],
  );
  checks.push(
    "Starting a project promotes and persists it despite a previous manual order; overlapping tasks can complete in either order without demotion; pinned projects retain their group.",
  );
  const move = page.getByRole("button", { name: "Project C", exact: true });
  await move.focus();
  await move.press("Alt+ArrowDown");
  await waitOrder(["p", "a", "c", "b"]);
  await page.reload();
  await page.waitForFunction(() => window.__qa?.hub.getState().ready);
  await waitOrder(["p", "a", "c", "b"]);
  checks.push(
    "Keyboard manual ordering still works after automatic promotion and survives a reload.",
  );

  await page.getByRole("button", { name: "展开工具面板", exact: true }).click();
  await page.getByRole("button", { name: "文件与变更", exact: true }).first().click();
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "example.ts" })
    .click();
  await codeContains("INITIAL");
  const iconKinds = {
    "example.ts": "typescript",
    ".prettierignore": "config",
    ".gitignore": "git",
    ".env.example": "config",
    "README.md": "readme",
    "page.html": "html",
    "package.json": "package",
    "pnpm-lock.yaml": "lock",
    "report.pdf": "pdf",
    "document.docx": "document",
    "slides.pptx": "slides",
    "sample.png": "image",
    ts: "file",
    constructor: "file",
    "PHOTO.PNG": "image",
  };
  for (const [path, kind] of Object.entries(iconKinds)) {
    assert.equal(
      await page
        .locator(
          '.tool-pane:not([hidden]) .workspace-file-row[title="' + path + '"] .workspace-file-icon',
        )
        .getAttribute("data-file-kind"),
      kind,
    );
  }
  assert.equal(
    await page
      .locator('.workspace-file-tab [role="tab"][title="example.ts"] .workspace-file-icon')
      .getAttribute("data-file-kind"),
    "typescript",
  );
  const selectedIcon = page.locator(
    '.workspace-file-row.selected[title="example.ts"] .workspace-file-icon',
  );
  assert.notEqual(
    await selectedIcon.evaluate((element) => getComputedStyle(element).color),
    await selectedIcon.evaluate((element) => getComputedStyle(element.parentElement).color),
  );
  checks.push(
    "File rows and tabs distinguish code/config/Git/package/lock/README/PDF/Office/image icons and retain type colors when selected.",
  );
  const pane = await editor.elementHandle();
  await change("example.ts", "export const answer = 'EVENT_UPDATE';\n");
  await codeContains("EVENT_UPDATE");
  assert(
    await pane.evaluate(
      (el) =>
        el ===
        document.querySelector(".tool-pane:not([hidden]) .workspace-file-editor:not([hidden])"),
    ),
  );
  checks.push(
    "A matching file event updates the open Monaco editor and Git list without remounting the editor or showing a loading screen.",
  );

  const beforeFolder = (await gitCalls()).length;
  await viewer.getByRole("button", { name: "fixtures", exact: true }).click();
  await viewer.getByRole("button", { name: "case.ts", exact: true }).waitFor();
  assert.equal((await gitCalls()).length, beforeFolder);
  checks.push("Expanding a directory reads its contents without scanning Git.");

  await viewer.getByRole("tab", { name: /^变更 / }).click();
  await page.waitForFunction(
    (count) =>
      window.__qa.fixture.calls.filter((call) => call.command === "git_changes").length > count,
    beforeFolder,
  );
  await status("s-b", true);
  const beforePolling = (await gitCalls()).length;
  await change("example.ts", "export const answer = 'POLL_UPDATE';\n", false);
  await codeContains("POLL_UPDATE");
  assert.equal((await gitCalls()).length, beforePolling);
  await change("example.ts", "export const answer = 'FINAL_UPDATE';\n", false);
  await status("s-b", false);
  await codeContains("FINAL_UPDATE");
  assert.equal((await gitCalls()).length, beforePolling);
  checks.push(
    "Active project polling and completion refresh open file content without scanning Git while Changes is visible.",
  );
  const idleReads = await page.evaluate(
    () =>
      window.__qa.fixture.calls.filter((call) => call.command === "list_workspace_files").length,
  );
  await page.clock.fastForward(31_000);
  await page.waitForFunction(
    (count) =>
      window.__qa.fixture.calls.filter((call) => call.command === "list_workspace_files").length >
      count,
    idleReads,
  );
  assert.equal((await gitCalls()).length, beforePolling);
  checks.push("An idle Changes tab reads no Git status after 31 seconds.");
  await change("refocused.ts", "export const refocused = true;\n", false);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await viewer.locator('.workspace-file-row[title="refocused.ts"]').waitFor();
  const afterFocus = await gitCalls();
  assert.equal(afterFocus.length, beforePolling + 1);
  assert.equal(afterFocus.at(-1).fresh, true);
  checks.push("Focus and visibility changes recover an external edit with a single Git scan.");
  await viewer.getByRole("tab", { name: "文件", exact: true }).click();

  const lines = editor.locator(".view-line");
  await lines.first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" // UNSAVED_DRAFT");
  await change("example.ts", "export const answer = 'EXTERNAL_WHILE_DIRTY';\n");
  await page.waitForTimeout(300);
  await codeContains("UNSAVED_DRAFT");
  const save = viewer.getByRole("button", { name: "保存文件", exact: true });
  assert.equal(await save.isEnabled(), true);
  await save.click();
  await page.waitForFunction(() =>
    window.__qa.fixture.files["example.ts"].includes("UNSAVED_DRAFT"),
  );
  checks.push(
    "Automatic refresh preserves an unsaved draft and never asks to discard it; explicit save retains the draft.",
  );

  await page.waitForFunction(
    () =>
      !window.__qa.dock
        .getState()
        .tabs.flatMap((tab) => tab.files || [])
        .some((file) => file.dirty),
  );
  await page.evaluate(() => {
    window.__qa.fixture.pauseRead = "example.ts";
  });
  await change("example.ts", "export const answer = 'STALE_PENDING_READ';\n");
  await page.waitForFunction(() => !!window.__qa.fixture.resumeRead);
  await lines.first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" // TYPED_DURING_READ");
  await codeContains("TYPED_DURING_READ");
  await page.evaluate(() => window.__qa.fixture.resumeRead());
  await page.waitForTimeout(300);
  await codeContains("TYPED_DURING_READ");
  await save.click();
  await page.waitForFunction(
    () =>
      !window.__qa.dock
        .getState()
        .tabs.flatMap((tab) => tab.files || [])
        .some((file) => file.dirty),
  );
  checks.push("A delayed refresh response cannot replace edits started after the read began.");

  await page.evaluate(() => {
    window.__qa.fixture.pauseGit = true;
  });
  await change("example.ts", "export const answer = 'FIRST_CHANGE';\n");
  await page.waitForFunction(() => !!window.__qa.fixture.resumeGit);
  await change("example.ts", "export const answer = 'QUEUED_CHANGE';\n");
  await page.evaluate(() => window.__qa.fixture.resumeGit());
  await codeContains("QUEUED_CHANGE");
  checks.push("Changes received during a refresh cause a final follow-up read.");

  await page.evaluate(() => {
    window.__qa.fixture.failRead = "example.ts";
  });
  await change("example.ts", "export const answer = 'AFTER_RETRY';\n");
  await page.waitForTimeout(300);
  await codeContains("QUEUED_CHANGE");
  assert.equal(await editor.getByRole("alert").count(), 0);
  await page.evaluate(() => {
    window.__qa.fixture.failRead = "";
    window.dispatchEvent(new CustomEvent("lumo:files-changed", { detail: { cwd: "/qa/b" } }));
  });
  await codeContains("AFTER_RETRY");
  checks.push(
    "A temporary filesystem failure keeps the current view and a later refresh recovers it.",
  );

  const fileTabs = page.getByRole("tablist", { name: "已打开文件" });
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "notes.md" })
    .click();
  await viewer.getByRole("button", { name: "预览", exact: true }).click();
  await page.getByRole("heading", { name: "Initial notes" }).waitFor();
  await change("example.ts", "export const answer = 'TAB_RETURN';\n", false);
  await fileTabs.getByRole("tab", { name: "example.ts", exact: true }).click();
  await codeContains("TAB_RETURN");
  await viewer.getByRole("button", { name: "差异", exact: true }).click();
  await change("example.ts", "export const answer = 'LIVE_DIFF';\n");
  await codeContains("LIVE_DIFF");
  assert.equal(
    await viewer.getByRole("button", { name: "差异", exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  checks.push(
    "Returning to an inactive file reads its latest contents; a Git diff updates while retaining diff mode.",
  );

  await page.evaluate(() =>
    window.__qa.dock.getState().openFile({
      cwd: "/qa/b",
      sessionId: "s-b",
      path: "example.ts",
      diff: true,
      diffRunId: "historical-run",
    }),
  );
  await codeContains("checkpoint");
  await change("example.ts", "export const answer = 'NEWER_WORKING_TREE';\n");
  await page.waitForTimeout(300);
  await codeContains("checkpoint");
  assert.equal(
    await editor.locator(".view-line").filter({ hasText: "NEWER_WORKING_TREE" }).count(),
    0,
  );
  checks.push("Historical task checkpoint comparisons retain their saved before/after contents.");

  const filesTab = viewer.getByRole("tab", { name: "文件", exact: true });
  await filesTab.click();
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "image.svg" })
    .click();
  await editor.locator(".artifact-image-stage img").waitFor();
  const assetReads = await page.evaluate(() => window.__qa.fixture.assetReads);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("lumo:files-changed", { detail: { cwd: "/qa/b" } })),
  );
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__qa.fixture.assetReads), assetReads);
  await change("image.svg", files["image.svg"].replace("green", "blue"));
  await page.waitForFunction((count) => window.__qa.fixture.assetReads > count, assetReads);
  checks.push(
    "Binary/media preview revisions refresh changed files and avoid reloading an unchanged preview.",
  );

  const search = page.getByRole("textbox", { name: "筛选文件", exact: true });
  await filesTab.click();
  await search.fill("generated");
  await page.getByText("没有匹配的文件", { exact: true }).waitFor();
  await change("generated.ts", "export const generated = true;\n");
  await page.locator(".workspace-file-row").filter({ hasText: "generated.ts" }).waitFor();
  await search.fill("");
  checks.push(
    "File tree, Git changes and an active filename search synchronize after generated files appear.",
  );
  await search.fill("README");
  await page.locator('.workspace-file-row[title="README.md"]').waitFor();
  assert.equal(
    await page
      .locator('.workspace-file-row[title="README.md"] .workspace-file-icon')
      .getAttribute("data-file-kind"),
    "readme",
  );
  await search.fill("");
  await viewer.getByRole("tab", { name: /^变更 / }).click();
  assert.equal(
    await page
      .locator('.workspace-file-row[title="example.ts"] .workspace-file-icon')
      .getAttribute("data-file-kind"),
    "typescript",
  );
  await filesTab.click();
  checks.push("Search results and Git changes reuse the same file-type icons.");

  const before = (await gitCalls()).length;
  await change("example.ts", "export const unrelated = true;\n", true, { cwd: "/another-project" });
  await page.waitForTimeout(300);
  assert.equal((await gitCalls()).length, before);
  checks.push("Events for another project do not refresh this viewer.");

  await change("external.ts", "export const external = true;\n", false);
  await viewer.getByRole("tab", { name: /^变更 / }).click();
  await viewer.locator('.workspace-file-row[title="external.ts"]').waitFor();
  assert.equal((await gitCalls()).at(-1).fresh, true);
  checks.push("Opening Changes picks up an external write without a task event.");
  await filesTab.click();

  const beforeBranch = (await gitCalls()).length;
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("lumo:project-git-change", {
        detail: { sessionId: "s-b", worktreeChanged: false },
      }),
    ),
  );
  await page.waitForTimeout(100);
  assert.equal((await gitCalls()).length, beforeBranch);
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("lumo:project-git-change", {
        detail: { sessionId: "s-b", worktreeChanged: true },
      }),
    ),
  );
  await page.waitForFunction(
    (count) =>
      window.__qa.fixture.calls.filter((call) => call.command === "git_changes").length > count,
    beforeBranch,
  );
  const branchScans = await gitCalls();
  assert.equal(branchScans.length, beforeBranch + 1);
  assert.equal(branchScans.at(-1).fresh, true);
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("lumo:files-changed", { detail: { cwd: "/qa/b", gitReady: true } }),
    ),
  );
  await page.waitForFunction(
    (count) =>
      window.__qa.fixture.calls.filter((call) => call.command === "git_changes").length > count,
    beforeBranch + 1,
  );
  assert.equal((await gitCalls()).at(-1).cachedOnly, true);
  checks.push("Branch checkout refreshes Git once; task completion reuses the captured scan.");

  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
      window.dispatchEvent(new Event("lumo:theme-change"));
    }, theme);
    await page.waitForFunction(
      () => !document.getAnimations().some((animation) => animation.playState === "running"),
    );
    await page.screenshot({ path: join(artifacts, "workspace-refresh-" + theme + ".png") });
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "Page overflow",
    );
  }
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    engine: "Production React App/store/Monaco in Chrome; controlled native IPC",
    checks,
    scriptErrors: errors,
    editorCancellations,
    url,
  };
  await writeFile(
    join(artifacts, "workspace-refresh-result.json"),
    JSON.stringify(report, null, 2),
  );
  console.log("PASS " + JSON.stringify(report));
} catch (error) {
  await page.screenshot({ path: join(artifacts, "workspace-refresh-failure.png") });
  await writeFile(
    join(artifacts, "workspace-refresh-result.json"),
    JSON.stringify(
      { passed: false, checks, error: String(error.stack || error), scriptErrors: errors },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser.close();
  if (!process.argv.includes("--serve")) await new Promise((done) => server.close(done));
}
