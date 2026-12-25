import { build } from "vite";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

// Real App/components and parsers; native filesystem/Agent boundaries use fixtures.
const output = resolve(process.env.LUMO_WORKBENCH_QA_OUTPUT || "work/deploy/workbench-ui");
const manifest = JSON.parse(await readFile("plugins/knowledge-studio/lumo.plugin.json", "utf8"));
const assets = {
  "report.pdf": (
    await readFile("apps/desktop/src-tauri/tests/fixtures/knowledge/documents/codes.pdf")
  ).toString("base64"),
  "document.docx": (
    await readFile("apps/desktop/src-tauri/tests/fixtures/knowledge/documents/service.docx")
  ).toString("base64"),
  "slides.pptx": (await readFile("apps/desktop/tests/fixtures/preview.pptx")).toString("base64"),
  // A 120 × 80 PNG with a blue rectangle surrounded by white.
  "sample.png":
    "iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAIAAABd+SbeAAAA0UlEQVR4nO3bQRHAMAgAQURUWMXGX+piefR2EAD3Z26I2V7gLwqNFBopNFJopNBIoZFCI4VGCo0UGik0Umik0EihkUIjhUYKjRQaKTRSaGQh9POe9fFXFxopNFJopNBIoZFCI4VGCo0UGik0Umik0EihkUIjhUYKjRQaKTRSaKTQSKGRQiOFRgqNFBopNFJopNBIoZFCI4VGCo0UGik0UmikZyGk0EihkUIjhUYKjRQaKTRSaKTQSKGRQiOFRgqNFBopNFJopNBIoZFCI4VGCo187/ZcbQjXn6EAAAAASUVORK5CYII=",
};
const files = {
  "example.ts": "export const answer: number = 42;\n",
  ".prettierignore": "node_modules\ndist\ncoverage",
  "README.md": "# Artifact preview\n\nThis document is rendered locally.\n",
  "page.html": "<h1>Local HTML preview</h1>",
};
const desktopConfig = JSON.parse(await readFile("apps/desktop/src-tauri/tauri.conf.json", "utf8"));
const snapshot = {
  version: 1,
  agentStateVersion: 1,
  agents: [],
  roles: [],
  profiles: [],
  resources: [],
  sessions: [
    {
      id: "qa",
      name: "验收会话",
      mode: "single",
      agentId: "codex",
      workspaceId: "project",
      created: 1,
      permissionMode: "auto",
      nativeIds: {},
      roleIds: [],
      messages: [],
      status: "thinking",
    },
  ],
  plugins: [
    {
      id: manifest.id,
      enabled: true,
      manifest: {
        ...manifest,
        version: "0.1.2",
        contributes: { ...manifest.contributes, tool: { id: "legacy", label: "知识空间" } },
      },
      panelHtml: "<h1>knowledge</h1>",
      script: "",
    },
  ],
  workspaces: [{ id: "project", name: "QA", path: "/qa" }],
  activeSession: "qa",
  activeWorkspace: "project",
  tool: "files",
  toolWidth: 800,
  page: "workbench",
};
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true },
  plugins: [
    {
      name: "fixture-native-boundaries",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
      },
      load(id) {
        if (id !== "\0qa-bridge") return;
        return `
 export const formatTime=value=>new Date(value).toLocaleTimeString();export const desktop=false;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;
 const snapshot=${JSON.stringify(snapshot)},files=${JSON.stringify(files)},assets=${JSON.stringify(assets)},manifest=${JSON.stringify(manifest)};
 export async function call(command,args={}){
   if(command==='load_state')return structuredClone(snapshot);
   if(command==='save_state')return;
   if(command==='client_update_active_sessions'){
     if(window.__qaUpdateReadFailed)throw Error('检测服务暂不可用');
     return window.__qaUpdateSessionIds || [];
   }
   if(command==='client_update_install'){
     window.__qaUpdateSessionIds=['update-local'];
     return {activeSessionIds:window.__qaUpdateSessionIds};
   }
   if(command==='detect_agents')return args.agents.map(a=>({...a,installed:true}));
   if(command==='scan_resources')return [];
   if(command==='list_workspace_files'){
     window.__qaTreeReads=(window.__qaTreeReads || 0)+1;
     return args.path==='src' ? [{name:'nested.ts',path:'src/nested.ts',directory:false}]
       : [{name:'src',path:'src',directory:true},...[...Object.keys(files),...Object.keys(assets)].map(name=>({name,path:name,directory:false}))];
   }
   if(command==='read_preview_size')return files[args.path]!==undefined?new TextEncoder().encode(files[args.path]).length:atob(assets[args.path]||'').length;
   if(command==='read_preview_page')return {bytes:files[args.path]!==undefined?new TextEncoder().encode(files[args.path]).length:atob(assets[args.path]||'').length,revision:'qa-fixture-'+(window.__qaAssetRevision||0)};
   if(command==='file_preview_access')return {editable:true};if(['read_workspace_file','read_preview_file'].includes(command)){
     if(!(args.path in files))throw Error('not a text file');
     if(args.path==='README.md' && window.__qaPauseFileRead) await new Promise(resolve=>{window.__qaResumeFileRead=resolve;});
     return files[args.path];
   }
   if(command==='write_workspace_file'){files[args.path]=args.content;window.__qaSaved=args;return;}
   if(command==='git_changes'){if(window.__qaHoldRefresh)await(window.__qaRefreshGate??=new Promise(resolve=>window.__qaReleaseRefresh=resolve));return {repository:true,branch:'main',files:[{path:'example.ts',status:'M'}]};}
   if(command==='git_file_original')return args.path==='example.ts'?'export const answer: number = 1;\\n':'';
   if(['read_workspace_asset','read_preview_asset'].includes(command))return {data:assets[args.path] || btoa(files[args.path])};
   if(command==='read_chat_attachment')return {data:assets['sample.png']};
   if(command==='import_attachment'){
     window.__qaImported=args;
     return {id:crypto.randomUUID(),name:args.name,mime:'image/png',size:atob(args.data).length,path:args.name};
   }
   if(command==='marketplace_catalog'){await new Promise(r=>setTimeout(r,600));if(window.__qaCatalogFail)throw Error('network unavailable');return {plugins:[{id:manifest.id,version:manifest.version,manifest,official:true,author:'Lumo',packageName:'@lumo-app/knowledge-studio'}]};}
   if(command==='marketplace_install')return {id:manifest.id,manifest,enabled:false,panelHtml:'<h1>knowledge</h1>',script:''};
   return null;
 }
 `;
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx"))
          return (
            code +
            `\nimport {useHub as qaHub} from './lib/store';import {themeColors as qaColors} from './lib/theme';import {useClientUpdates as qaUpdates} from './lib/client-updates';window.__qa={hub:qaHub,colors:qaColors,updates:qaUpdates};`
          );
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    let file = resolve(output, "." + url.pathname);
    if (file !== output && !file.startsWith(output + "/")) throw Error();
    if (file === output) file = resolve(output, "index.html");
    res.setHeader(
      "Content-Type",
      {
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".html": "text/html",
        ".css": "text/css",
        ".png": "image/png",
      }[extname(file)] || "application/octet-stream",
    );
    if (url.searchParams.has("native-csp")) {
      res.setHeader(
        "Content-Security-Policy",
        desktopConfig.app.security.csp.replace(
          "style-src 'self'",
          "style-src 'self' 'nonce-monaco-qa'",
        ),
      );
      return res.end((await readFile(file, "utf8")).replace("__TAURI_STYLE_NONCE__", "monaco-qa"));
    }
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let qaPage;
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    colorScheme: "light",
  });
  await context.addInitScript(() => {
    if (window === window.top) localStorage.setItem("lumo.onboarding.v1", "complete");
  });
  const page = await context.newPage();
  qaPage = page;
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.__qa?.hub.getState().ready);
  // A fresh right dock now defaults to the browser. Open the file viewer through
  // its visible tool choice, instead of assuming a stale initial files tab.
  await page.getByRole("button", { name: "文件与变更", exact: true }).first().click();
  await page.locator(".file-workbench").waitFor();
  await page.locator(".wordmark").dblclick();
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), "");
  await page.locator(".sidebar").evaluate((el) => {
    const r = el.getBoundingClientRect();
    window.__qaSidebar = r.toJSON();
  });
  const side = await page.locator(".sidebar").boundingBox();
  await page.mouse.move(side.x + 15, side.y + 95);
  await page.mouse.down();
  await page.mouse.move(side.x + side.width - 15, side.y + 400, { steps: 12 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), "");
  console.log("PASS sidebar labels reject double-click and drag selection");
  await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    const [chat] = hub.sessions;
    hub.update({
      sessions: [
        { ...chat, status: "idle" },
        { ...chat, id: "qa-sort", name: "排序验收会话", status: "idle" },
      ],
    });
  });
  const projectChats = page.getByRole("region", { name: "QA 的会话", exact: true });
  const firstChat = projectChats.getByRole("button", { name: "验收会话", exact: true });
  const secondChat = projectChats.getByRole("button", { name: "排序验收会话", exact: true });
  await secondChat.waitFor();
  await page.mouse.move(0, 0);
  const initial = await firstChat.boundingBox();
  await firstChat.hover();
  assert.deepEqual(await firstChat.boundingBox(), initial);
  assert.equal(await firstChat.evaluate((el) => getComputedStyle(el).cursor), "pointer");
  const handle = firstChat;
  const start = await handle.boundingBox();
  const end = await secondChat.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + 24, end.y + end.height - 3, { steps: 8 });
  await page.locator(".sidebar-sort-preview").waitFor();
  await page.locator(".sidebar-drop-after").waitFor();
  await page.mouse.up();
  await page.locator(".sidebar-sort-preview").waitFor({ state: "detached" });
  assert.ok((await firstChat.boundingBox()).y > (await secondChat.boundingBox()).y);
  await firstChat.hover();
  await handle.press("Alt+ArrowUp");
  assert.ok((await firstChat.boundingBox()).y < (await secondChat.boundingBox()).y);
  await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    hub.update({ sessions: hub.sessions.filter((chat) => chat.id !== "qa-sort") });
  });
  console.log("PASS stable hover geometry, drag preview and keyboard ordering");
  const projectHeading = page.getByRole("button", { name: "QA", exact: true });
  const projectMenu = page.getByRole("menu", { name: "项目操作" });
  await projectHeading.click({ button: "right" });
  await projectMenu.getByRole("menuitem", { name: "重命名项目…" }).waitFor();
  await page.keyboard.press("Escape");
  await projectMenu.waitFor({ state: "hidden" });
  await projectHeading.press("Shift+F10");
  await projectMenu.getByRole("menuitem", { name: "重命名项目…" }).click();
  const rename = page.getByRole("dialog", { name: "重命名项目" });
  const projectName = rename.getByRole("textbox", { name: "项目名称" });
  await projectName.waitFor();
  await projectName.fill("QA 重命名");
  await rename.getByRole("button", { name: "保存修改" }).click();
  await page
    .getByRole("region", { name: "QA 重命名 的会话", exact: true })
    .getByRole("button", { name: "验收会话", exact: true })
    .waitFor();
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().workspaces[0].path), "/qa");
  console.log(
    "PASS project menu opens by pointer and keyboard; rename retains its path and conversations",
  );
  assert.equal(await page.locator(".tool-tabs").getByText("知识空间", { exact: true }).count(), 0);
  assert.equal(await page.locator(".tool-tabs").getByText("变更", { exact: true }).count(), 0);
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "example.ts" })
    .click();
  await page.locator(".view-line").filter({ hasText: "export const answer" }).waitFor();
  const viewer = await page.locator(".workspace-viewer").boundingBox(),
    tree = await page.locator(".workspace-file-sidebar").boundingBox();
  assert.ok(viewer.x < tree.x);
  await page.getByRole("button", { name: "差异", exact: true }).click();
  await page
    .locator('.workspace-code-shell[data-editor-view="diff"] .char-insert')
    .first()
    .waitFor();
  await page.getByRole("button", { name: "代码", exact: true }).click();
  await page.locator(".workspace-code .view-line").first().click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText("export const answer = 99;");
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  assert.ok((await page.evaluate(() => window.__qaSaved.content)).includes("99"));
  console.log("PASS unified file layout, Monaco highlighting, diff and explicit save");
  const filePanel = page.locator(".tool-pane:not([hidden]) .workspace-file-sidebar");
  await filePanel.getByRole("tab", { name: "文件", exact: true }).click();
  const folder = filePanel.getByRole("button", { name: "src", exact: true });
  await folder.click();
  await filePanel.getByRole("button", { name: "nested.ts", exact: true }).waitFor();
  const originalTree = await filePanel.elementHandle();
  const dock = page.getByRole("tablist", { name: "工具标签页" });
  const count = await dock.getByRole("tab").count();
  const toolbar = page.locator(".workspace-file-header .workspace-viewer-header");
  const assertFullWidthHeader = async () => {
    const workbench = await page.locator(".file-workbench").boundingBox();
    const header = await page.locator(".workspace-file-header").boundingBox();
    const tabs = await page.locator(".workspace-file-tabs").boundingBox();
    const actions = await toolbar.boundingBox();
    const sidebar = await filePanel.boundingBox();
    assert.equal(header.x, workbench.x);
    assert.equal(header.width, workbench.width);
    assert.equal(header.y, workbench.y);
    assert.equal(header.height, 39);
    assert.equal(tabs.x, header.x);
    assert.ok(Math.abs(tabs.x + tabs.width - actions.x) < 1);
    assert.equal(actions.x + actions.width, header.x + header.width);
    assert.equal(sidebar.y, header.y + header.height);
    assert.equal(await toolbar.count(), 1);
  };
  await assertFullWidthHeader();
  await page.locator(".file-workbench").screenshot({ path: output + "/full-width-header.png" });
  await filePanel.getByRole("button", { name: "折叠文件列表", exact: true }).click();
  await assertFullWidthHeader();
  await filePanel.getByRole("button", { name: "展开文件列表", exact: true }).click();
  const beforeOpen = await toolbar.boundingBox();
  await page.evaluate(() => {
    window.__qaPauseFileRead = true;
  });
  await filePanel.getByRole("button", { name: "README.md", exact: true }).click();
  await page.getByText("正在打开文件…", { exact: true }).waitFor();
  const toolbarNow = await toolbar.boundingBox();
  assert.equal(toolbarNow.height, beforeOpen.height);
  assert.equal(toolbarNow.x + toolbarNow.width, beforeOpen.x + beforeOpen.width);
  await page.waitForFunction(() => !!window.__qaResumeFileRead);
  await page.evaluate(() => {
    window.__qaPauseFileRead = false;
    window.__qaResumeFileRead();
  });
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await page.getByRole("heading", { name: "Artifact preview", exact: true }).waitFor();
  {
    const current = await toolbar.boundingBox();
    assert.equal(current.height, beforeOpen.height);
    assert.equal(current.x + current.width, beforeOpen.x + beforeOpen.width);
  }
  await page.getByRole("heading", { name: "Artifact preview", exact: true }).dblclick();
  assert.ok((await page.evaluate(() => window.getSelection()?.toString())).length > 0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "report.pdf" })
    .click();
  await page.locator(".pdf-page canvas").waitFor();
  await page.waitForFunction(() => document.querySelector(".pdf-page canvas")?.height > 0);
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "document.docx" })
    .click();
  await page.locator("section.docx").waitFor();
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "slides.pptx" })
    .click();
  await page.getByText("Lumo artifact preview", { exact: true }).waitFor();
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "page.html" })
    .click();
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await page
    .frameLocator("iframe.artifact-html")
    .getByRole("heading", { name: "Local HTML preview" })
    .waitFor();
  assert.equal(await dock.getByRole("tab").count(), count);
  assert.equal(await dock.getByRole("tab", { name: "文件查看器", exact: true }).count(), 1);
  const fileTabs = page.getByRole("tablist", { name: "已打开文件" });
  assert.equal(await fileTabs.evaluate((el) => getComputedStyle(el).scrollbarWidth), "none");
  {
    const current = await toolbar.boundingBox();
    assert.equal(current.height, beforeOpen.height);
    assert.equal(current.x + current.width, beforeOpen.x + beforeOpen.width);
  }
  assert.equal(await fileTabs.getByRole("tab").count(), 6);
  const selectedFile = fileTabs.getByRole("tab", { name: "page.html", exact: true });
  assert.equal(await selectedFile.getAttribute("aria-selected"), "true");
  assert.ok(await fileTabs.evaluate((el) => el.scrollWidth > el.clientWidth && el.scrollLeft > 0));
  await selectedFile.press("ArrowLeft");
  assert.equal(
    await fileTabs
      .getByRole("tab", { name: "slides.pptx", exact: true })
      .getAttribute("aria-selected"),
    "true",
  );
  await selectedFile.click();
  const exampleTab = fileTabs.getByRole("tab", { name: "example.ts", exact: true });
  await exampleTab.click();
  await page.locator(".workspace-file-editor:not([hidden]) .view-line").first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" // draft");
  await exampleTab.locator("..").getByRole("img", { name: "有未保存的修改" }).waitFor();
  await selectedFile.click();
  await exampleTab.click();
  await page
    .locator(".workspace-file-editor:not([hidden]) .view-line")
    .filter({ hasText: "// draft" })
    .waitFor();
  page.once("dialog", (dialog) => dialog.dismiss());
  await fileTabs.getByRole("button", { name: "关闭标签页：example.ts", exact: true }).click();
  assert.equal(await exampleTab.count(), 1);
  page.once("dialog", (dialog) => dialog.accept());
  await fileTabs.getByRole("button", { name: "关闭标签页：example.ts", exact: true }).click();
  await exampleTab.waitFor({ state: "detached" });
  await selectedFile.click();
  assert.equal(await folder.getAttribute("aria-expanded"), "true");
  assert.ok(
    await originalTree.evaluate(
      (el) => el === document.querySelector(".tool-pane:not([hidden]) .workspace-file-sidebar"),
    ),
  );
  const readsBeforeSwitch = await page.evaluate(() => window.__qaTreeReads);
  await fileTabs.getByRole("tab", { name: "README.md", exact: true }).click();
  await fileTabs.getByRole("tab", { name: "page.html", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__qaTreeReads), readsBeforeSwitch);
  await page.getByRole("button", { name: "调整查看器布局", exact: true }).click();
  const customizer = page.getByRole("region", { name: "调整查看器布局" });
  await customizer.waitFor();
  await customizer.screenshot({ path: output + "/visual-layout.png" });
  for (const [name, position] of [
    ["文件列表", "left"],
    ["终端", "right"],
    ["终端", "left"],
    ["终端", "bottom"],
    ["文件列表", "right"],
  ]) {
    const module = customizer.getByRole("button", { name: "移动" + name, exact: true });
    const start = await module.boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    if (name === "文件列表" && position === "left")
      await customizer.screenshot({ path: output + "/visual-layout-drag.png" });
    const end = await customizer.locator("[data-layout-target=" + position + "]").boundingBox();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(
      ({ name, position }) =>
        document
          .querySelector(name === "文件列表" ? ".file-workbench" : ".workspace-editor-area")
          ?.getAttribute(name === "文件列表" ? "data-files-side" : "data-terminal-position") ===
        position,
      { name, position },
    );
    await assertFullWidthHeader();
  }
  await customizer.getByRole("button", { name: "完成", exact: true }).click();
  await customizer.waitFor({ state: "detached" });
  assert.ok(
    await originalTree.evaluate(
      (el) => el === document.querySelector(".tool-pane:not([hidden]) .workspace-file-sidebar"),
    ),
  );
  console.log("PASS visual drag layout preserves file tree and editor instances");
  // Widen the file tool for toolbar tooltip checks; compact mode uses the tested More menu.
  await page.evaluate(() => (document.querySelector(".file-workbench").style.width = "1100px"));
  const reference = toolbar.getByRole("button", { name: "将文件添加到会话" });
  await reference.hover();
  await page.getByRole("tooltip", { name: "将文件添加到会话" }).waitFor({ state: "attached" });
  await page.keyboard.press("Escape");
  await page.getByRole("tooltip", { name: "将文件添加到会话" }).waitFor({ state: "detached" });
  assert.equal(await reference.getAttribute("title"), null);
  const projectTrigger = page.locator(".context-bar .project-actions");
  await projectTrigger.focus();
  await page
    .getByRole("tooltip", { name: "QA 重命名 · 1 个关联目录", exact: true })
    .waitFor({ state: "attached" });
  assert.deepEqual(
    await projectTrigger.evaluate((el) => [
      getComputedStyle(el).paddingLeft,
      getComputedStyle(el).paddingRight,
    ]),
    ["8px", "8px"],
  );
  await page.keyboard.press("Escape");
  await page.evaluate(() => (document.querySelector(".file-workbench").style.width = ""));
  console.log(
    "PASS one File Viewer tool tab, scrollable file tabs, retained file tree, and hover and focus tooltips",
  );
  console.log("PASS local Markdown, PDF, DOCX, PPTX and sandboxed HTML previews");
  const openFile = (path) =>
    page.locator(".tool-pane:not([hidden]) .workspace-file-row").filter({ hasText: path }).click();
  const addSelection = () =>
    page.getByRole("menuitem", { name: "将所选内容添加到会话", exact: true }).click();
  const chips = page.locator(".composer .text-reference-chip");
  await openFile("README.md");
  await toolbar.getByRole("button", { name: "预览", exact: true }).click();
  const heading = page.getByRole("heading", { name: "Artifact preview", exact: true });
  await heading.dblclick({ position: { x: 22, y: 12 } });
  await heading.click({ button: "right", position: { x: 22, y: 12 } });
  await addSelection();
  await chips.filter({ hasText: "README.md · 片段" }).waitFor();
  await openFile("example.ts");
  const code = page
    .locator(
      ".tool-pane:not([hidden]) .workspace-file-editor:not([hidden]) .workspace-code .view-line",
    )
    .first();
  await code.click();
  await page.keyboard.press("ControlOrMeta+A");
  await code.click({ button: "right" });
  await addSelection();
  await chips.filter({ hasText: "example.ts · 片段" }).waitFor();
  await openFile("report.pdf");
  const pdfText = page.locator(".pdf-text-layer span").first();
  await pdfText.waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector(".pdf-text-layer span");
    const bounds = el?.getBoundingClientRect();
    return (
      bounds?.width > 100 &&
      document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === el
    );
  });
  const pdfLine = await pdfText.boundingBox();
  const pdfY = pdfLine.y + pdfLine.height / 2;
  await page.mouse.move(pdfLine.x + pdfLine.width * 0.25, pdfY);
  await page.mouse.down();
  await page.mouse.move(pdfLine.x + pdfLine.width * 0.77, pdfY, { steps: 10 });
  await page.mouse.up();
  assert.ok((await page.evaluate(() => window.getSelection().toString())).length > 4);
  await page.mouse.click(pdfLine.x + pdfLine.width / 2, pdfY, { button: "right" });
  await addSelection();
  await chips.filter({ hasText: "report.pdf · 片段" }).waitFor();
  await openFile("page.html");
  await toolbar.getByRole("button", { name: "预览", exact: true }).click();
  const pageHeading = page
    .frameLocator(".artifact-html")
    .getByRole("heading", { name: "Local HTML preview" });
  await pageHeading.waitFor();
  const titleWidth = await pageHeading.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().width;
  });
  const htmlHeading = await pageHeading.boundingBox();
  const htmlY = htmlHeading.y + htmlHeading.height / 2;
  await page.mouse.move(htmlHeading.x + 2, htmlY);
  await page.mouse.down();
  await page.mouse.move(htmlHeading.x + titleWidth - 2, htmlY, { steps: 8 });
  await page.mouse.up();
  assert.match(await pageHeading.evaluate(() => window.getSelection().toString()), /HTML preview/);
  await page.mouse.click(htmlHeading.x + 20, htmlY, { button: "right" });
  await addSelection();
  await chips.filter({ hasText: "page.html · 片段" }).waitFor();
  await openFile("sample.png");
  const image = page.locator(".artifact-image img");
  await image.waitFor();
  await page.getByRole("button", { name: "全屏查看图片", exact: true }).click();
  const viewerDialog = page.getByRole("dialog", { name: "sample.png", exact: true });
  const editButton = (name) => viewerDialog.getByRole("button", { name, exact: true });
  const imageViewport = viewerDialog.getByRole("region", { name: "图片" });
  await editButton("标注").waitFor();
  await page.waitForFunction(
    () => !document.querySelector('.image-viewer-tools button[aria-label="标注"]').disabled,
  );
  assert.deepEqual(await viewerDialog.boundingBox(), { x: 0, y: 0, width: 1600, height: 1000 });
  assert.equal(await viewerDialog.evaluate((el) => getComputedStyle(el).borderWidth), "0px");
  assert.equal((await imageViewport.boundingBox()).width, 1280);
  assert.match(
    await page
      .locator(".image-viewer-backdrop")
      .evaluate((el) => getComputedStyle(el).backdropFilter),
    /blur/,
  );
  const previewFrame = viewerDialog.locator(".image-viewer-frame");
  const fitBounds = await previewFrame.boundingBox();
  assert.ok(fitBounds.x >= 160 && fitBounds.y > 50 && fitBounds.y + fitBounds.height < 950);
  await editButton("放大图片").click();
  assert.ok(
    await imageViewport.evaluate((el) => el.scrollWidth > el.clientWidth && el.scrollLeft > 0),
  );
  await editButton("适合窗口").click();
  assert.ok(await imageViewport.evaluate((el) => el.scrollWidth === el.clientWidth));
  await editButton("移除背景").click();
  await editButton("取左上角颜色").click();
  const pixels = async (x, y) =>
    previewFrame
      .locator("canvas:not(.image-annotation-layer)")
      .evaluate(
        (canvas, [x, y]) => Array.from(canvas.getContext("2d").getImageData(x, y, 1, 1).data),
        [x, y],
      );
  assert.equal((await pixels(0, 0))[3], 0);
  assert.deepEqual(await pixels(60, 40), [20, 80, 180, 255]);
  await editButton("标注").click();
  const annotationCanvas = viewerDialog.locator(".image-annotation-layer");
  const annotationColor = viewerDialog.getByLabel("标注颜色");
  const annotateDrag = async (x, y, toX, toY) => {
    const frame = await annotationCanvas.boundingBox();
    await page.mouse.move(frame.x + frame.width * x, frame.y + frame.height * y);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width * toX, frame.y + frame.height * toY, { steps: 8 });
    await page.mouse.up();
  };
  const annotationPixel = (x, y) =>
    annotationCanvas.evaluate(
      (canvas, [x, y]) =>
        Array.from(
          canvas
            .getContext("2d")
            .getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data,
        ),
      [x, y],
    );
  await viewerDialog.getByRole("group", { name: "标注工具", exact: true }).waitFor();
  await annotationColor.fill("#00d6fa");
  await annotateDrag(0.4, 0.4, 0.6, 0.4);
  assert.ok((await annotationPixel(0.5, 0.4))[1] > 160);
  await editButton("选择并拖动").click();
  await annotateDrag(0.5, 0.4, 0.5, 0.5);
  assert.equal((await annotationPixel(0.5, 0.4))[3], 0);
  await editButton("撤销标注").click();
  assert.ok((await annotationPixel(0.5, 0.4))[1] > 160);
  await editButton("重做标注").click();
  assert.equal((await annotationPixel(0.5, 0.4))[3], 0);
  await editButton("文本").click();
  const textFrame = await annotationCanvas.boundingBox();
  await annotationCanvas.click({
    position: { x: textFrame.width * 0.34, y: textFrame.height * 0.3 },
  });
  const inlineText = previewFrame.getByRole("textbox", { name: "标注文本", exact: true });
  await inlineText.fill("QA 标注");
  const textBox = await inlineText.boundingBox();
  assert.ok(Math.abs(textBox.x - (textFrame.x + textFrame.width * 0.34)) < 3);
  assert.ok(Math.abs(textBox.y - (textFrame.y + textFrame.height * 0.3)) < 3);
  assert.deepEqual(await previewFrame.boundingBox(), textFrame);
  await inlineText.press("Enter");
  await inlineText.waitFor({ state: "detached" });
  await annotationCanvas.click({
    position: { x: textFrame.width * 0.98, y: textFrame.height * 0.98 },
  });
  await inlineText.fill("取消这条标注");
  const edgeText = await inlineText.boundingBox();
  assert.ok(edgeText.x + edgeText.width <= textFrame.x + textFrame.width + 1);
  assert.ok(edgeText.y + edgeText.height <= textFrame.y + textFrame.height + 1);
  await inlineText.press("Escape");
  await inlineText.waitFor({ state: "detached" });
  await viewerDialog.getByRole("group", { name: "标注工具", exact: true }).waitFor();
  await editButton("矩形").click();
  await annotateDrag(0.65, 0.6, 0.73, 0.7);
  assert.ok((await annotationPixel(0.69, 0.6))[1] > 160);
  await editButton("保存标注").click();
  assert.ok((await pixels(60, 40))[1] > 110);
  await editButton("标注").click();
  await editButton("擦除标注").click();
  const eraseFrame = await annotationCanvas.boundingBox();
  await annotationCanvas.click({
    position: { x: eraseFrame.width * 0.5, y: eraseFrame.height * 0.5 },
  });
  assert.equal((await annotationPixel(0.5, 0.5))[3], 0);
  await editButton("取消标注").click();
  assert.ok((await pixels(60, 40))[1] > 110);
  await editButton("撤销").click();
  assert.deepEqual(await pixels(60, 40), [20, 80, 180, 255]);
  await editButton("重做").click();
  assert.ok((await pixels(60, 40))[1] > 110);
  await editButton("擦除").click();
  await previewFrame.click();
  assert.ok((await pixels(60, 40))[3] < 8);
  await editButton("添加评论").click();
  await previewFrame.click();
  const inlineComment = page.getByRole("textbox", { name: "图片评论" });
  await inlineComment.fill("请检查这里");
  const {
    x: pinX,
    y: pinY,
    width: pinWidth,
    height: pinHeight,
  } = await previewFrame.locator(".image-viewer-pin").boundingBox();
  const commentBox = await page.locator(".image-comment-editor").boundingBox();
  assert.ok(commentBox.x >= 0 && commentBox.x + commentBox.width <= page.viewportSize().width);
  assert.ok(Math.abs(commentBox.x - (pinX + pinWidth)) < 40);
  assert.ok(Math.abs(commentBox.y - (pinY + pinHeight / 2)) < 40);
  await page
    .locator(".image-comment-editor")
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await viewerDialog.getByRole("button", { name: "编辑评论 1", exact: true }).waitFor();
  await editButton("裁切").click();
  const frame = await previewFrame.boundingBox();
  await page.mouse.move(frame.x + frame.width * 0.25, frame.y + frame.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(frame.x + frame.width * 0.75, frame.y + frame.height * 0.75, { steps: 8 });
  await page.mouse.up();
  await viewerDialog.locator("form").getByRole("button", { name: "裁切", exact: true }).click();
  assert.deepEqual(
    await previewFrame.locator("canvas").evaluate((el) => [el.width, el.height]),
    [60, 40],
  );
  await editButton("调整大小").click();
  await viewerDialog.getByRole("spinbutton", { name: /宽/ }).fill("90");
  await editButton("应用").click();
  const download = page.waitForEvent("download");
  await editButton("导出 PNG 副本").click();
  const png = await readFile(await (await download).path());
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [90, 60]);
  await page.keyboard.press("Escape");
  await viewerDialog.waitFor({ state: "hidden" });
  await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    const session = hub.sessions[0];
    hub.update({
      sessions: [
        {
          ...session,
          messages: [
            {
              id: "preview-qa",
              role: "user",
              name: "你",
              time: Date.now(),
              blocks: [],
              attachments: [
                {
                  id: "image-qa",
                  name: "chat-image.png",
                  path: "/qa/chat-image.png",
                  mime: "image/png",
                  size: 68,
                },
              ],
            },
          ],
        },
      ],
    });
  });
  await page.getByRole("button", { name: "预览附件 chat-image.png" }).click();
  const attachmentViewer = page.getByRole("dialog", { name: "chat-image.png", exact: true });
  await attachmentViewer.locator(".image-viewer-stage img").waitFor();
  assert.deepEqual(await attachmentViewer.boundingBox(), { x: 0, y: 0, width: 1600, height: 1000 });
  await attachmentViewer.getByRole("button", { name: "关闭图片预览", exact: true }).click();
  await attachmentViewer.waitFor({ state: "hidden" });
  await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    hub.update({ sessions: [{ ...hub.sessions[0], messages: [] }] });
  });
  console.log(
    "PASS shared image viewer with movable colored annotations, text, shapes, comments, crop, resizing and PNG export",
  );
  await image.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制图片", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await reference.click();
  await chips.filter({ hasText: "sample.png" }).waitFor();
  assert.equal(await page.evaluate(() => window.__qaImported.name), "sample.png");
  const referencePositions = await chips.evaluateAll((elements) =>
    elements.map((el) => el.getBoundingClientRect().top),
  );
  assert.ok(new Set(referencePositions).size < referencePositions.length);
  assert.ok(new Set(referencePositions).size > 1);
  const removeImage = chips
    .filter({ hasText: "sample.png" })
    .getByRole("button", { name: "移除引用 sample.png" });
  assert.equal(await removeImage.evaluate((el) => getComputedStyle(el).opacity), "1");
  await removeImage.click();
  assert.equal(await chips.filter({ hasText: "sample.png" }).count(), 0);
  while (await chips.count())
    await page.locator(".composer .text-reference-remove").first().click();
  const reload = page.locator('.workspace-file-header [data-action="refresh"] button');
  const refreshFile = async () => {
    await page.evaluate(() => {
      window.__qaHoldRefresh = true;
    });
    if (await reload.isVisible()) await reload.click();
    else {
      await page.getByRole("button", { name: "更多文件操作", exact: true }).click();
      await page.getByRole("menuitem", { name: "刷新文件与变更", exact: true }).click();
    }
    await page.waitForFunction(
      () =>
        document
          .querySelector('.workspace-file-header [data-action="refresh"] button')
          ?.getAttribute("aria-busy") === "true",
    );
  };
  const imageSource = await image.getAttribute("src");
  await page.evaluate(() => {
    window.__qaAssetRevision = (window.__qaAssetRevision || 0) + 1;
  });
  await refreshFile();
  assert.equal(await reload.getAttribute("aria-busy"), "true");
  assert.equal(
    await reload
      .locator(".refresh-button-icon")
      .evaluate((el) => getComputedStyle(el).animationName),
    "spin",
  );
  await page.evaluate(() => {
    window.__qaHoldRefresh = false;
    window.__qaReleaseRefresh();
    window.__qaRefreshGate = undefined;
  });
  await page.waitForFunction((src) => {
    const image = document.querySelector(".artifact-image img");
    return image?.getAttribute("src") && image.getAttribute("src") !== src;
  }, imageSource);
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="刷新文件与变更"]')?.getAttribute("aria-busy") ===
      "false",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await refreshFile();
  assert.equal(await reload.getAttribute("aria-busy"), "true");
  assert.equal(
    await reload
      .locator(".refresh-button-icon")
      .evaluate((el) => getComputedStyle(el).animationName),
    "none",
  );
  await page.evaluate(() => {
    window.__qaHoldRefresh = false;
    window.__qaReleaseRefresh();
    window.__qaRefreshGate = undefined;
  });
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="刷新文件与变更"]')?.getAttribute("aria-busy") ===
      "false",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  console.log(
    "PASS selected Markdown, code, PDF and HTML, whole image, wrapping references and binary refresh",
  );
  await page
    .locator(".tool-pane:not([hidden]) .workspace-file-row")
    .filter({ hasText: "example.ts" })
    .click();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.locator(".tool-pane:not([hidden]) .monaco-editor").waitFor();
  const editorPalette = JSON.parse(
    await readFile("packages/design-tokens/editor-dark.json", "utf8"),
  );
  const expectedDarkBackground =
    "rgb(" +
    editorPalette.colors["editor.background"]
      .slice(1)
      .match(/../g)
      .map((value) => parseInt(value, 16))
      .join(", ") +
    ")";
  const waitEditorDark = () =>
    page.waitForFunction(
      (expected) => {
        const editor = [
          ...document.querySelectorAll(
            ".tool-pane:not([hidden]) .workspace-code .monaco-editor-background",
          ),
        ].find((node) => node.getBoundingClientRect().width > 0);
        return editor && getComputedStyle(editor).backgroundColor === expected;
      },
      expectedDarkBackground,
      { timeout: 5000 },
    );
  await waitEditorDark();
  await page
    .locator(".workspace-file-header")
    .getByRole("button", { name: "差异", exact: true })
    .click();
  await page.locator('.workspace-code-shell[data-editor-view="diff"]').waitFor();
  await waitEditorDark();
  await page
    .locator(".workspace-file-header")
    .getByRole("button", { name: "代码", exact: true })
    .click();
  await waitEditorDark();
  await page.getByRole("button", { name: "新建标签页", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "浏览器地址" }).inputValue(), "");
  await page.getByRole("button", { name: "终端", exact: true }).click();
  await page.locator(".xterm-rows").waitFor();
  const dark = await page.evaluate(() => window.__qa.colors());
  assert.notEqual(dark.background, dark.foreground);
  await mkdir(resolve("work/deploy/screenshots"), { recursive: true });
  await page.screenshot({ path: resolve("work/deploy/screenshots/terminal-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  const light = await page.evaluate(() => window.__qa.colors());
  assert.notEqual(light.background, light.foreground);
  assert.notEqual(light.background, dark.background);
  await page.screenshot({ path: resolve("work/deploy/screenshots/terminal-light.png") });
  console.log(
    "PASS system appearance changes update code and terminal colors with distinct foreground/background",
  );
  await page.getByRole("button", { name: "权限审批：自动审批", exact: true }).click();
  await page.getByRole("button", { name: /完全访问.*允许 Agent/ }).click();
  await page.getByRole("button", { name: "权限审批：完全访问", exact: true }).waitFor();
  console.log("PASS permission picker remains usable while an Agent is running");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    const t = h.getState().sessions[0];
    h.setState({
      send: async (...args) => {
        window.__qaRetried = args;
      },
    });
    h.getState().update({
      sessions: [
        {
          ...t,
          status: "error",
          messages: [
            {
              id: "failed-user",
              role: "user",
              status: "error",
              name: "你",
              time: Date.now(),
              blocks: [{ id: "body", type: "text", text: "失败消息原文" }],
              attachments: [
                {
                  id: "attachment",
                  name: "original.txt",
                  path: "/qa/original.txt",
                  size: 20,
                  mime: "text/plain",
                },
              ],
            },
          ],
        },
      ],
    });
    navigator.clipboard.writeText = async (text) => {
      window.__qaCopied = text;
    };
  });
  const user = page.locator("#message-failed-user");
  await user.locator(".markdown").dblclick();
  assert.ok((await page.evaluate(() => window.getSelection()?.toString())).length > 0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await user.getByRole("button", { name: "复制消息", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__qaCopied), "失败消息原文");
  assert.ok(await user.locator(".user-message-actions time").innerText());
  await user.getByRole("button", { name: "编辑", exact: true }).click();
  await page.locator(".tiptap").filter({ hasText: "失败消息原文" }).waitFor();
  await user.getByRole("button", { name: "预览附件 original.txt" }).waitFor();
  await user.getByRole("button", { name: "重试", exact: true }).click();
  await page.waitForFunction(() => !!window.__qaRetried);
  assert.equal((await page.evaluate(() => window.__qaRetried))[0], "失败消息原文");
  assert.equal((await page.evaluate(() => window.__qaRetried))[1][0].name, "original.txt");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      sessions: h.getState().sessions.map((t) => ({ ...t, status: "thinking" })),
    });
  });
  await user.getByRole("button", { name: "重试", exact: true }).waitFor({ state: "hidden" });
  const title = page.locator(".header-title");
  await title.dblclick();
  assert.equal(await title.evaluate((el) => getComputedStyle(el).textDecorationLine), "none");
  await page.screenshot({ path: resolve("work/deploy/screenshots/message-actions-desktop.png") });
  console.log(
    "PASS user timestamp/copy, failed-turn edit with attachments, direct retry, busy guard and title double click",
  );
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      roles: [{ id: "architect", name: "架构师", avatar: "preset:shield" }],
      sessions: h.getState().sessions.map((t) => ({
        ...t,
        mode: "team",
        status: "completed",
        teamRun: {
          id: "qa-team",
          userMessageId: "failed-user",
          status: "complete",
          coordinatorId: "architect",
          tasks: [
            {
              id: "qa-task",
              title: "处理当前指派",
              instruction: "task",
              roleId: "architect",
              status: "completed",
              dependsOn: [],
              paths: [],
              access: "read",
              phase: "work",
              messageId: "failed-user",
            },
          ],
        },
      })),
    });
  });
  const team = page.locator(".team-workflow.complete");
  await team.getByRole("status").waitFor();
  assert.match(await team.getByRole("status").innerText(), /团队协作/);
  assert.match(await team.locator(".team-progress-count").innerText(), /1\s*\/\s*1/);
  await team.getByRole("button", { name: "查看协作", exact: true }).waitFor();
  await team.getByRole("button", { name: "协作摘要", exact: true }).waitFor();
  assert.equal(await team.getByRole("button", { name: "重新执行协作" }).count(), 0);
  await page.screenshot({ path: resolve("work/deploy/screenshots/team-status.png") });
  console.log(
    "PASS completed team status and task count remain available without a visualization plugin",
  );

  // An empty conversation sits at the bottom, with a single joined context/input frame.
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      tool: null,
      sessions: h.getState().sessions.map((t) => ({
        ...t,
        mode: "single",
        status: "idle",
        messages: [],
        teamRun: undefined,
      })),
    });
  });
  await page.getByRole("button", { name: "在 QA 重命名 中新建会话", exact: true }).click();
  assert.equal(
    await page.evaluate(
      () =>
        window.__qa.hub
          .getState()
          .sessions.find((t) => t.id === window.__qa.hub.getState().activeSession).workspaceId,
    ),
    "project",
  );
  const { composer, conversation, bar } = await page.locator(".conversation").evaluate((node) => ({
    composer: node.querySelector(".composer-area .composer").getBoundingClientRect().toJSON(),
    conversation: node.getBoundingClientRect().toJSON(),
    bar: node.querySelector(".composer-area .context-bar").getBoundingClientRect().toJSON(),
  }));
  assert.ok(
    conversation.y + conversation.height - composer.y - composer.height < 55,
    "empty composer stays near bottom",
  );
  assert.ok(
    Math.abs(bar.x - composer.x) < 1 &&
      Math.abs(bar.width - composer.width) < 1 &&
      Math.abs(bar.y + bar.height - composer.y) < 1,
    `context/editor share one seam: ${JSON.stringify({ bar, composer })}`,
  );
  const actions = Array.from({ length: 10 }, (_, i) => ({
    id: `cmd-${i}`,
    type: "tool",
    text: JSON.stringify({ type: "commandExecution", command: `echo ${i}`, status: "completed" }),
  }));
  await page.evaluate((actions) => {
    const h = window.__qa.hub;
    h.getState().update({
      sessions: h.getState().sessions.map((t) =>
        t.id === h.getState().activeSession
          ? {
              ...t,
              status: "thinking",
              messages: [
                {
                  id: "timeline",
                  role: "assistant",
                  name: "Codex",
                  time: Date.now(),
                  status: "thinking",
                  blocks: [
                    { id: "before", type: "text", text: "保留第一段进展" },
                    ...actions,
                    { id: "after", type: "text", text: "保留第二段进展" },
                  ],
                },
              ],
            }
          : t,
      ),
    });
  }, actions);
  await page.getByText("保留第一段进展", { exact: true }).waitFor();
  await page.getByText("保留第二段进展", { exact: true }).waitFor();
  assert.equal(await page.locator("#message-timeline .execution-item").count(), 0);
  await page.locator("#message-timeline .process-toggle").click();
  assert.equal(await page.locator("#message-timeline .execution-item").count(), 10);
  const toggle = page.getByRole("button", { name: "执行概览浮窗", exact: true });
  const overview = page.locator(".execution-float");
  await page.evaluate(() =>
    window.__qa.hub
      .getState()
      .update({ tool: "files", toolWidth: 320, activityFloatEnabled: true }),
  );
  const resizeTools = async (width) => {
    const handle = await page
      .getByRole("separator", { name: "调整工具面板宽度", exact: true })
      .boundingBox();
    const panel = await page.locator("#workbench-tools").boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      handle.x + handle.width / 2 - (width - panel.width),
      handle.y + handle.height / 2,
      { steps: 12 },
    );
    await page.mouse.up();
    await page.waitForFunction(
      (width) =>
        Math.abs(document.querySelector("#workbench-tools").getBoundingClientRect().width - width) <
        2,
      width,
    );
  };
  await page.waitForFunction(
    () =>
      Math.abs(document.querySelector("#workbench-tools").getBoundingClientRect().width - 320) <
        2 && document.querySelector(".workbench").getBoundingClientRect().width >= 840,
  );
  const dragChatWidth = await page
    .locator(".workbench")
    .evaluate((node) => node.getBoundingClientRect().width);
  await overview.waitFor();
  await resizeTools(700);
  await overview.waitFor({ state: "hidden" });
  await resizeTools(320);
  console.log(
    "Restored real tool drag",
    JSON.stringify({
      initial: dragChatWidth,
      restored: await page
        .locator(".workbench")
        .evaluate((node) => node.getBoundingClientRect().width),
      enabled: await page.evaluate(() => window.__qa.hub.getState().activityFloatEnabled),
    }),
  );
  await overview.waitFor({ timeout: 5000 });
  await page.screenshot({
    path: resolve("work/deploy/screenshots/overview-real-drag-restored.png"),
  });
  await toggle.click();
  await overview.waitFor({ state: "hidden" });
  await resizeTools(700);
  await resizeTools(320);
  assert.equal(
    await overview.isVisible(),
    false,
    "real tool drag reopened a manually closed overview",
  );
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activityFloatEnabled), false);
  await toggle.click();
  await overview.waitFor();
  await resizeTools(700);
  await overview.waitFor({ state: "hidden" });
  await resizeTools(320);
  await overview.waitFor();
  await resizeTools(560);
  await overview.waitFor({ state: "hidden" });
  await toggle.click();
  await overview.waitFor();
  await resizeTools(700);
  await overview.waitFor({ state: "hidden" });
  const maximumToolsWidth = Number(
    await page
      .getByRole("separator", { name: "调整工具面板宽度", exact: true })
      .getAttribute("aria-valuemax"),
  );
  await resizeTools(maximumToolsWidth);
  await page.locator(".main-shell").waitFor({ state: "hidden" });
  await resizeTools(560);
  await overview.waitFor();
  await toggle.click();
  await overview.waitFor({ state: "hidden" });
  await resizeTools(700);
  await resizeTools(560);
  assert.equal(
    await overview.isVisible(),
    false,
    "compact explicit closing was lost after real dragging",
  );
  await resizeTools(320);
  await overview.waitFor();
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activityFloatEnabled), true);
  console.log(
    "PASS real tool divider drag restores the overview at its previous compact width and preserves explicit closing",
  );
  await page.evaluate(() => window.__qa.hub.getState().update({ tool: null }));
  const resizeChat = async (width) => {
    await page.locator(".workbench").evaluate((node, width) => {
      node.style.width = `${width}px`;
    }, width);
    await page.waitForFunction((width) => {
      const node = document.querySelector(".workbench");
      const overviewWidth = Number.parseFloat(
        getComputedStyle(node).getPropertyValue("--execution-float-width"),
      );
      return (
        Math.abs(node.getBoundingClientRect().width - width) < 1 &&
        Math.abs(overviewWidth - Math.max(240, Math.min(292, width - 720))) < 1
      );
    }, width);
  };
  const readChatGeometry = () =>
    page.locator(".workbench > .conversation").evaluate((conversation) =>
      [".messages", ".composer-area .composer-wrap"].map((selector) => {
        const { x, width } = conversation.querySelector(selector).getBoundingClientRect();
        return { x, width };
      }),
    );
  await page.evaluate(() => window.__qa.hub.getState().update({ activityFloatEnabled: true }));
  await resizeChat(1200);
  await overview.waitFor();
  const overviewBox = await overview.boundingBox();
  const workbenchBox = await page.locator(".workbench").boundingBox();
  const openChat = await readChatGeometry();
  assert.ok(
    Math.abs(overviewBox.x + overviewBox.width - (workbenchBox.x + workbenchBox.width - 16)) < 1 &&
      Math.abs(overviewBox.y - (workbenchBox.y + 18)) < 1,
    "overview is not anchored to the top-right corner of the workbench",
  );
  await page.screenshot({ path: resolve("work/deploy/screenshots/overview-auto-room.png") });
  await toggle.click();
  await overview.waitFor({ state: "hidden" });
  assert.deepEqual(await readChatGeometry(), openChat, "overview toggle resized or moved the chat");
  await resizeChat(720);
  await resizeChat(1200);
  assert.equal(await overview.isVisible(), false, "manual closing was lost after resizing");
  await toggle.click();
  await overview.waitFor();
  await resizeChat(720);
  await overview.waitFor({ state: "hidden" });
  await page.screenshot({ path: resolve("work/deploy/screenshots/overview-auto-compact.png") });
  await resizeChat(1200);
  await overview.waitFor();
  await resizeChat(720);
  await overview.waitFor({ state: "hidden" });
  await toggle.click();
  await overview.waitFor();
  assert.equal((await overview.boundingBox()).width, 240, "compact overview minimum width");
  await toggle.click();
  await overview.waitFor({ state: "hidden" });
  await resizeChat(1200);
  await overview.waitFor();
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activityFloatEnabled), true);
  await page.locator(".workbench").evaluate((node) => node.style.removeProperty("width"));
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      sessions: h.getState().sessions.map((t) => ({
        ...t,
        status: "completed",
        messages: t.messages.map((m) => ({ ...m, status: "completed" })),
      })),
    });
  });
  await page.getByText("保留第一段进展", { exact: true }).waitFor();
  await page.getByText("保留第二段进展", { exact: true }).waitFor();
  console.log(
    "PASS bottom composer, joined context frame, project new chat, chronological commentary and automatic overview with persistent manual closing",
  );
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      sessions: h.getState().sessions.map((s) => ({ ...s, messages: [], status: "idle" })),
      tool: "",
    });
  });
  for (const height of [1000, 760]) {
    await page.setViewportSize({ width: 1600, height });
    const scroll = await page.locator(".conversation-scroll").boundingBox(),
      welcome = await page.locator(".welcome").boundingBox(),
      composer = await page.locator(".composer-area").boundingBox();
    assert.ok(
      Math.abs(welcome.y + welcome.height / 2 - scroll.y - scroll.height / 2) < 2,
      JSON.stringify({ height, welcome, scroll }),
    );
    assert.ok(composer.y + composer.height >= height - 30);
    await page.screenshot({ path: `work/deploy/screenshots/welcome-centered-${height}.png` });
  }
  await page.setViewportSize({ width: 1600, height: 1000 });
  console.log(
    "PASS welcome mascot and quick starts centered above the bottom composer at tall and short window heights",
  );

  await page.evaluate(() => window.__qa.hub.getState().update({ page: "tools" }));
  await page.locator(".settings-tabs").getByRole("button", { name: "插件", exact: true }).click();
  await page.getByRole("tab", { name: "插件市场", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "正在加载插件" }).waitFor();
  await page.locator(".marketplace-grid article").waitFor();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await page.getByRole("button", { name: "确认下载", exact: true }).click();
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await page.getByRole("button", { name: "已安装", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().plugins[0].enabled), true);
  console.log(
    "PASS marketplace auto-load, loading state, update detection and enabled-state preservation",
  );
  await page.getByRole("tab", { name: /已安装/ }).click();
  await page.evaluate(() => (window.__qaCatalogFail = true));
  await page.getByRole("tab", { name: "插件市场", exact: true }).click();
  await page.getByText("插件列表加载失败", { exact: true }).waitFor();
  await page.evaluate(() => (window.__qaCatalogFail = false));
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.locator(".marketplace-grid article").waitFor();
  console.log("PASS marketplace request failure displays retry and successfully recovers");
  await page.evaluate(() =>
    window.__qa.updates.setState({
      opened: false,
      status: {
        phase: "available",
        currentVersion: "0.1.2",
        version: "0.1.3",
        downloaded: 0,
        notes: "更新验收",
      },
    }),
  );
  const updateButton = page.getByRole("button", { name: "下载更新 v0.1.3", exact: true });
  await updateButton.waitFor();
  assert.ok((await updateButton.boundingBox()).y > 500);
  await updateButton.click();
  await page.getByRole("dialog", { name: "Lumo v0.1.3" }).waitFor();
  await page.getByRole("button", { name: "稍后", exact: true }).click();
  await updateButton.waitFor();
  await page.screenshot({ path: resolve("work/deploy/screenshots/sidebar-update-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.screenshot({ path: resolve("work/deploy/screenshots/sidebar-update-dark.png") });
  await page.evaluate((session) => {
    const { hub, updates } = window.__qa;
    const state = hub.getState();
    const localSessions = [
      { id: "update-local", name: "验证桌面更新流程", workspaceId: "project" },
      { id: "update-local-queue", name: "检查任务队列的状态刷新", workspaceId: "project" },
      { id: "update-local-release", name: "整理本周发布验收结果", workspaceId: "release-qa" },
    ];
    hub.setState({
      workspaces: [
        ...state.workspaces,
        { id: "release-qa", name: "发布验收", path: "/qa/release" },
      ],
      sessions: [
        ...state.sessions,
        ...localSessions.map((local) => ({ ...session, ...local, status: "idle", messages: [] })),
        {
          ...session,
          id: "update-remote",
          name: "协作电脑执行会话",
          status: "thinking",
          messages: [
            {
              id: "remote-reply",
              role: "assistant",
              time: Date.now(),
              status: "thinking",
              blocks: [],
              deviceExecution: {
                deviceId: "peer",
                deviceName: "协作电脑",
                taskId: "remote-task",
                runId: "remote-run",
                userMessageId: "remote-request",
              },
            },
          ],
        },
      ],
    });
    window.__qaUpdateSessionIds = localSessions.map(({ id }) => id);
    updates.setState({
      status: {
        phase: "ready",
        currentVersion: "0.1.2",
        version: "0.1.3",
        downloaded: 100,
        total: 100,
      },
    });
  }, snapshot.sessions[0]);
  const readyUpdate = page.getByRole("button", { name: "安装更新 v0.1.3", exact: true });
  const updateDialog = page.getByRole("dialog", { name: "Lumo v0.1.3" });
  const installUpdate = updateDialog.getByRole("button", { name: "安装并重启", exact: true });
  const taskSummary = updateDialog.locator(".client-update-task-details > summary");
  const openLocal = updateDialog.getByRole("button", {
    name: "打开会话 整理本周发布验收结果",
    exact: true,
  });
  await readyUpdate.click();
  await taskSummary.waitFor();
  assert.match(await taskSummary.innerText(), /本机有 3 个会话正在执行任务/);
  assert.equal(await openLocal.isVisible(), false);
  assert.equal(await installUpdate.isDisabled(), true);
  await updateDialog.screenshot({ path: resolve("work/deploy/screenshots/update-collapsed.png") });
  await taskSummary.press("Enter");
  await openLocal.waitFor();
  assert.equal(await updateDialog.getByRole("listitem").count(), 3);
  assert.equal(await updateDialog.getByText("协作电脑执行会话", { exact: true }).count(), 0);
  await updateDialog.screenshot({ path: resolve("work/deploy/screenshots/update-expanded.png") });
  await taskSummary.click();
  await openLocal.waitFor({ state: "hidden" });
  await taskSummary.click();
  await openLocal.click();
  await updateDialog.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() => window.__qa.hub.getState().activeSession),
    "update-local-release",
  );
  await readyUpdate.click();
  await taskSummary.waitFor();
  assert.equal(await openLocal.isVisible(), false);
  const refreshTasks = updateDialog.getByRole("button", { name: "刷新检测", exact: true });
  await page.evaluate(() => {
    window.__qaUpdateReadFailed = true;
  });
  await refreshTasks.click();
  await updateDialog.getByText(/本机任务检测失败.*检测服务暂不可用/).waitFor();
  assert.equal(await installUpdate.isDisabled(), true);
  await page.evaluate(() => {
    window.__qaUpdateReadFailed = false;
    window.__qaUpdateSessionIds = [];
  });
  await refreshTasks.click();
  await updateDialog.getByText("本机没有正在执行的任务。", { exact: true }).waitFor();
  assert.equal(await installUpdate.isEnabled(), true);
  await installUpdate.click();
  await taskSummary.waitFor();
  assert.match(await taskSummary.innerText(), /本机有 1 个会话正在执行任务/);
  assert.equal(await installUpdate.isDisabled(), true);
  assert.equal(await updateDialog.locator("details[open]").count(), 0);
  console.log("PASS failed checks block installation and a late local run defers restart");
  await page.getByRole("button", { name: "稍后", exact: true }).click();
  await page.evaluate(() =>
    window.__qa.updates.setState({
      status: { phase: "latest", currentVersion: "0.1.3", downloaded: 0 },
    }),
  );
  assert.equal(await page.locator(".client-update-entry").count(), 0);
  console.log(
    "PASS update entry, collapsed local execution list, session links and manual task refresh",
  );
  const cspPage = await context.newPage();
  try {
    await cspPage.goto(`http://127.0.0.1:${server.address().port}/?native-csp`);
    await cspPage.getByRole("button", { name: "文件与变更", exact: true }).first().click();
    await cspPage.getByRole("button", { name: ".prettierignore", exact: true }).click();
    const codeLines = cspPage.locator(".workspace-code:visible .view-lines .view-line");
    await codeLines.filter({ hasText: "coverage" }).waitFor({ state: "attached" });
    const tops = await codeLines.evaluateAll((lines) =>
      lines.slice(0, 3).map((line) => line.getBoundingClientRect().top),
    );
    assert.ok(tops[2] > tops[1] && tops[1] > tops[0], JSON.stringify(tops));
    console.log("PASS Monaco positions each line under the native style policy");
  } finally {
    await cspPage.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(
    resolve("work/deploy/workbench-ui-result.json"),
    JSON.stringify({ passed: true, checkedAt: new Date().toISOString(), errors }, null, 2),
  );
} catch (error) {
  if (qaPage) {
    console.error((await qaPage.locator("body").innerText()).slice(-3500));
    await qaPage.screenshot({ path: resolve("work/deploy/screenshots/workbench-failure.png") });
  }
  throw error;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
