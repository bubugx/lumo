import { createServer as createViteServer } from "vite";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const output = resolve("work/editor-tools-ui");
await mkdir(output, { recursive: true });
await writeFile(
  output + "/index.html",
  '<div id="root"></div><script type="module" src="/fixture.tsx"></script>',
);
await writeFile(
  output + "/fixture.tsx",
  `
import React from 'react';import{createRoot}from'react-dom/client';
import{FileWorkbench}from'${resolve("apps/desktop/src/components/FileWorkbench.tsx")}';
import{Browser}from'${resolve("apps/desktop/src/components/Browser.tsx")}';
import{useToolDock}from'${resolve("apps/desktop/src/lib/tool-dock.ts")}';
import'${resolve("apps/desktop/src/styles.less")}';import'${resolve("apps/desktop/src/theme.less")}';import'${resolve("packages/ui/style.less")}';
window.qaState={activeSession:'qa',sessions:[{id:'qa',workspaceId:'w',permissionMode:'full',messages:[],status:'idle'}],workspaces:[{id:'w',path:'/qa'}],notify:console.log,save:async()=>{}};
window.qaDrafts=[];window.addEventListener('lumo:compose',event=>window.qaDrafts.push(event.detail));
const dock=useToolDock.getState();dock.activateContext('qa');dock.openFile({cwd:'/qa',sessionId:'qa',path:'example.ts',diff:!new URLSearchParams(location.search).has('undo')});
window.qaDock=useToolDock;
window.qaEmpty=()=>dock.patch(useToolDock.getState().tabs[0].id,{files:[],activeFileId:undefined});
window.qaOpen=(path,diff=false)=>dock.openFile({cwd:'/qa',sessionId:'qa',path,diff});
window.qaBrowser=()=>dock.replace(useToolDock.getState().tabs[0].id,'browser',{url:'https://example.test',sessionId:'qa'});
function App(){const tab=useToolDock(state=>state.tabs[0]);return <div className="tool-pane" style={{height:'100vh'}}>{tab.kind==='browser'?<Browser tab={tab} visible/>:<FileWorkbench cwd="/qa" tab={tab}/>}</div>};createRoot(document.getElementById('root')).render(<App/>);
`,
);
const server = await createViteServer({
  root: output,
  configFile: false,
  logLevel: "error",
  esbuild: { jsx: "automatic" },
  server: { host: "127.0.0.1", port: 0, fs: { allow: [resolve(".")] } },
  resolve: {
    alias: { react: resolve("node_modules/react"), "react-dom": resolve("node_modules/react-dom") },
  },
  plugins: [
    {
      name: "editor-tools-fixtures",
      enforce: "pre",
      transform(code, id) {
        if (id.endsWith("/ExtensionWorkbench.tsx"))
          return code.replace(
            "flushSync(() => onPrepared({ id, document: documentKey }));",
            'if (!current.current.shown) (window.qaPreparedStates ||= []).push({presented:window.qaPresented,previousFileVisible:!!window.document.querySelector(".workspace-file-editor:not([hidden])")}); flushSync(() => onPrepared({ id, document: documentKey }));',
          );
        if (id.endsWith("/WorkspaceCodeEditor.tsx"))
          return code.replace(
            "active.current = code;",
            "active.current = code; window.qaEditor = code; window.qaBaseModel = base; window.qaDiff = viewer;",
          );
        if (id.endsWith("/TerminalPaneImpl.tsx"))
          return code
            .replace(
              "terminal.current = term;",
              "terminal.current = term; (window.qaTerminals ||= new Map()).set(id,term);",
            )
            .replace("term.dispose();", "window.qaTerminals.delete(id); term.dispose();");
      },
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0tools-bridge";
        if (/(?:^|\/)store$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0tools-store";
        if (source === "@tauri-apps/api/event") return "\0tools-event";
      },
      load(id) {
        if (id === "\0tools-store")
          return "export const useHub=selector=>selector(window.qaState);useHub.getState=()=>window.qaState;useHub.subscribe=()=>()=>{};";
        if (id === "\0tools-event")
          return `window.qaListeners=new Map();window.qaEmit=(name,payload)=>{if(name==='editor-extensions-state'&&(payload.command==null||payload.command>=(window.qaNativeSnapshot?.command||0)))window.qaNativeSnapshot=payload;window.qaListeners.get(name)?.forEach(callback=>callback({payload}));};
export const listen=async(name,callback)=>{const callbacks=window.qaListeners.get(name)||new Set();window.qaListeners.set(name,callbacks);callbacks.add(callback);return()=>callbacks.delete(callback);};export const emit=async()=>{};`;
        if (id !== "\0tools-bridge") return;
        return `export const desktop=true;export const errorText=e=>String(e.message||e);export const uid=()=>crypto.randomUUID();
window.qaCalls=[];
export async function call(command,args={}){
 window.qaCalls.push({command,args});
 if(window.qaReadDelay&&['read_preview_file','git_file_original'].includes(command))await new Promise(resolve=>setTimeout(resolve,window.qaReadDelay));
 if(command==='editor_extensions_layout')window.qaPresented=args.visible&&!args.mirror;
 if(command==='editor_extensions_layout' && args.dock)window.qaSidebarWidth=args.dock.width;
 if(command==='editor_extensions_status')return {installed:window.qaRuntimeInstalled!==false,state:args.id?{phase:window.qaReady?'ready':'starting',stage:window.qaStartupStage||'extensions',dirty:[],active:window.qaNativeActive,command:window.qaNativeAck,...window.qaNativeSnapshot,id:args.id}:undefined};
 if(command==='editor_extensions_open'){while(!window.qaReady)await new Promise(r=>setTimeout(r,50));return {id:args.id,state:{id:args.id,phase:'ready',dirty:[]}};}
 if(command==='editor_extensions_sidebar'){if(args.width)window.qaSidebarWidth=args.width;return window.qaSidebarWidth||230;}
 if(command==='editor_extensions_snapshot'||command==='browser_snapshot'){
   if(window.qaNoSnapshot)return null;
   const canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;
   const context=canvas.getContext('2d');context.fillStyle='#ffffff';context.fillRect(0,0,8,8);
   return canvas.toDataURL();
 }
 if(command==='editor_extensions_action'){
   const sequence=window.qaCommand=(window.qaCommand||0)+1;
   if(args.action==='clear'){window.qaNativeSnapshot=undefined;if(!args.args.paths?.includes(window.qaNativeActive))window.qaNativeActive=undefined;window.qaNativeAck=sequence;return {command:sequence};}
   if(args.action==='open'){
     if(window.qaPauseNativeOpen)await new Promise(resolve=>{window.qaResumeNativeOpen=resolve;});
     window.qaNativeActive=args.args.path;
     if(window.qaNativeSnapshot)window.qaNativeSnapshot={...window.qaNativeSnapshot,active:args.args.path,command:sequence};
     if(window.qaPauseNativeReply)await new Promise(resolve=>{window.qaResumeNativeReply=resolve;});
   }
   if(['extensions','search','editor'].includes(args.action)){
     window.qaNativeSnapshot={active:window.qaNativeActive,command:sequence,dirty:[],manager:args.action==='extensions',search:args.action==='search'};
     if(window.qaPausePanel)await new Promise(resolve=>{window.qaResumePanel=resolve;});
   }
   window.qaNativeAck=sequence;
   return {opened:true,command:sequence};
 }
 if(command==='list_workspace_files')return ['example.ts','first.ts','skipped.ts','last.ts','sample.png'].map(name=>({name,path:name,directory:false}));
 if(command==='git_changes')return {files:window.qaGitFiles??[{path:'example.ts',status:'M'}],branch:'main'};
 if(command==='write_workspace_file'){window.qaContent=args.content;return;}
 if(command==='file_preview_access')return {editable:true};
 if(command==='read_preview_file' && window.qaContent !== undefined)return window.qaContent;
 if(command==='git_file_original' && window.qaOriginal !== undefined)return window.qaOriginal;
 if(command==='read_preview_file')return '// Workspace sample\\nconst greeting = "Hello Lumo";\\nexport function greet(name: string) {\\n  return greeting + name;\\n}';
 if(command==='git_file_original')return '// Workspace sample\\nconst greeting = "Before";';
 if(command==='read_preview_size')return 150;
 if(command==='read_preview_page')return {bytes:150,revision:'1'};
 if(command==='terminal_open')return {bytes:[],start:0,end:0,running:true};
 if(command==='open_media_preview')return {id:'qa-media',url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1sAAAAASUVORK5CYII='};
 if(command==='read_preview_asset')return {data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1sAAAAASUVORK5CYII='};
 return null;
}`;
      },
    },
  ],
});
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const progressPage = await browser.newPage({ viewport: { width: 1120, height: 740 } });
  await progressPage.addInitScript(() => {
    window.qaRuntimeInstalled = false;
    window.qaStartupStage = "prepare";
  });
  await progressPage.goto(server.resolvedUrls.local[0] + "?undo");
  await progressPage.waitForFunction(() => window.qaEditor?.getRawOptions().readOnly === false);
  const progressEditor = await progressPage.evaluate(() => {
    window.qaProgressEditor = window.qaEditor;
    return window.qaEditor.getValue();
  });
  const extensionProgress = progressPage.getByRole("button", {
    name: "安装和管理 VS Code 扩展",
    exact: true,
  });
  await extensionProgress.click();
  await progressPage.waitForFunction(
    () => window.qaListeners?.get("editor-extensions-progress")?.size > 0,
  );
  await progressPage.evaluate(() =>
    window.qaEmit("editor-extensions-progress", {
      phase: "download",
      bytes: 64 * 1024 * 1024,
      total: 256 * 1024 * 1024,
    }),
  );
  await progressPage.mouse.move(10, 700);
  await extensionProgress.hover();
  const progressTip = progressPage.getByRole("tooltip");
  await progressTip.getByText("25%", { exact: true }).waitFor();
  await progressTip.getByText("正在下载编辑器环境 · 64 MB / 256 MB", { exact: true }).waitFor();
  assert.equal(
    await progressTip.locator('li[data-state="current"]').textContent(),
    "1准备环境进行中",
  );
  await progressPage.waitForFunction(() =>
    [...document.querySelectorAll(".extension-preparation-tooltip-time")].some(
      (node) => !node.textContent.includes("已用时 0 秒"),
    ),
  );
  await progressPage.screenshot({ path: output + "/extension-progress-download-light.png" });
  await progressPage.evaluate(() =>
    window.qaEmit("editor-extensions-progress", { phase: "download", bytes: 96 * 1024 * 1024 }),
  );
  await progressTip.getByText("正在下载编辑器环境 · 96 MB", { exact: true }).waitFor();
  assert.equal(
    await progressTip.locator("progress").getAttribute("value"),
    null,
    "unknown download size displayed a fake percentage",
  );
  await progressPage.evaluate(() =>
    window.qaEmit("editor-extensions-progress", {
      phase: "extract",
      bytes: 256 * 1024 * 1024,
      total: 256 * 1024 * 1024,
      files: 1420,
    }),
  );
  await progressTip
    .getByText("正在解压编辑器环境 · 已处理 1,420 个文件", { exact: true })
    .waitFor();
  assert.equal(
    await progressTip.locator("progress").count(),
    0,
    "download bar stayed at 100% while extracting",
  );
  await extensionProgress.click();
  await progressPage.keyboard.press("Escape");
  await progressPage.locator(".workspace-code .view-line").first().click();
  await progressPage.evaluate(() =>
    window.qaEditor.setPosition(
      window.qaEditor.getModel().getPositionAt(window.qaEditor.getValue().length),
    ),
  );
  await progressPage.keyboard.insertText(" // progress draft");
  assert.ok(
    await progressPage.evaluate(
      () =>
        window.qaEditor === window.qaProgressEditor &&
        window.qaEditor.getValue().endsWith(" // progress draft"),
    ),
  );
  await progressPage.setViewportSize({ width: 320, height: 640 });
  await progressPage.mouse.move(10, 600);
  await extensionProgress.hover();
  await progressTip.getByText("正在准备编辑器扩展", { exact: true }).waitFor();
  await progressPage.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.colorScheme = "dark";
    window.dispatchEvent(new Event("lumo:theme-change"));
  });
  await progressPage.waitForFunction(() =>
    [...document.querySelectorAll(".lumo-tooltip")].some(
      (node) => getComputedStyle(node).opacity === "1",
    ),
  );
  await progressPage.screenshot({ path: output + "/extension-progress-extract-dark-narrow.png" });
  const tipBounds = await progressPage.locator("[data-radix-popper-content-wrapper]").boundingBox();
  assert.ok(
    tipBounds.x >= 0 && tipBounds.x + tipBounds.width <= 320,
    "preparation tooltip overflowed a narrow viewer",
  );
  for (const [stage, text] of [
    ["launch", "正在启动编辑器服务，已下载的环境会直接复用"],
    ["page", "正在加载编辑器界面"],
    ["extensions", "正在连接扩展宿主，首次启动可能需要稍等片刻"],
  ]) {
    await progressPage.evaluate((stage) => {
      const id = document.querySelector(".workspace-extension-editor").dataset.extensionHost;
      window.qaStartupStage = stage;
      window.qaEmit("editor-extensions-state", { id, phase: "starting", stage });
    }, stage);
    await progressTip.getByText(text, { exact: true }).waitFor();
  }
  assert.equal(await progressTip.locator('li[data-state="complete"]').count(), 3);
  await progressPage.evaluate(() => {
    window.qaReady = true;
    const id = document.querySelector(".workspace-extension-editor").dataset.extensionHost;
    window.qaEmit("editor-extensions-state", {
      id,
      phase: "ready",
      dirty: [],
      active: "example.ts",
    });
  });
  await progressPage.waitForFunction(
    () =>
      document.querySelector('[aria-label="安装和管理 VS Code 扩展"]').getAttribute("aria-busy") ===
      null,
  );
  assert.equal(await progressPage.locator(".extension-preparation-tooltip").count(), 0);
  assert.ok(
    await progressPage.evaluate(
      () =>
        window.qaEditor === window.qaProgressEditor &&
        window.qaEditor.getValue().startsWith("// Workspace sample") &&
        window.qaEditor.getValue().endsWith(" // progress draft"),
    ),
  );
  assert.ok(progressEditor.length > 0);
  await progressPage.close();
  console.log(
    "PASS first-install hover progress, determinate/unknown downloads, extraction and launch stages, narrow/dark layout and retained editor draft",
  );
  const shortcuts = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const shortcutPage = await shortcuts.newPage();
  await shortcutPage.goto(server.resolvedUrls.local[0] + "?undo");
  await shortcutPage.waitForFunction(() => window.qaEditor?.getRawOptions().readOnly === false);
  for (const modifier of ["Control", "Meta"]) {
    const before = await shortcutPage.evaluate(() => {
      window.qaEditor.focus();
      return window.qaEditor.getValue();
    });
    await shortcutPage.keyboard.press(modifier + "+a");
    assert.equal(
      await shortcutPage.evaluate(() =>
        window.qaEditor.getModel().getValueInRange(window.qaEditor.getSelection()),
      ),
      before,
    );
    await shortcutPage.keyboard.press(modifier + "+c");
    await shortcutPage.waitForFunction(
      async (expected) => (await navigator.clipboard.readText()) === expected,
      before,
    );
    await shortcutPage.keyboard.press(modifier + "+x");
    await shortcutPage.waitForFunction(() => window.qaEditor.getValue() === "");
    await shortcutPage.keyboard.press(modifier + "+z");
    await shortcutPage.waitForFunction(
      (expected) => window.qaEditor.getValue() === expected,
      before,
    );
    const pasted = "Clipboard 中文\nsecond line";
    await shortcutPage.evaluate((text) => navigator.clipboard.writeText(text), pasted);
    await shortcutPage.keyboard.press(modifier + "+a");
    await shortcutPage.keyboard.press(modifier + "+v");
    await shortcutPage.waitForFunction(
      (expected) => window.qaEditor.getValue() === expected,
      pasted,
    );
    await shortcutPage.keyboard.press(modifier + "+s");
    await shortcutPage.waitForFunction(
      (expected) =>
        window.qaContent === expected && !document.querySelector(".workspace-file-dirty"),
      pasted,
    );
    await shortcutPage.keyboard.press(modifier + "+z");
    await shortcutPage.waitForFunction(
      (expected) => window.qaEditor.getValue() === expected,
      before,
    );
    await shortcutPage.keyboard.press(modifier + "+Shift+z");
    await shortcutPage.waitForFunction(
      (expected) => window.qaEditor.getValue() === expected,
      pasted,
    );
    await shortcutPage.keyboard.press(modifier + "+z");
    await shortcutPage.keyboard.press(modifier + "+f");
    await shortcutPage.locator(".find-widget.visible").waitFor();
    await shortcutPage.keyboard.press("Escape");
    await shortcutPage.evaluate(() => window.qaEditor.focus());
    await shortcutPage.keyboard.press(modifier === "Control" ? "Control+h" : "Meta+Alt+f");
    await shortcutPage.locator(".find-widget.visible .replace-part textarea").first().waitFor();
    await shortcutPage.keyboard.press("Escape");
  }
  await shortcutPage.evaluate(() => window.qaOpen("example.ts", true));
  await shortcutPage.waitForFunction(() => !!window.qaDiff);
  for (const side of ["getOriginalEditor", "getModifiedEditor"]) {
    const before = await shortcutPage.evaluate((side) => {
      const code = window.qaDiff[side]();
      code.focus();
      return code.getValue();
    }, side);
    await shortcutPage.keyboard.press("Control+a");
    assert.equal(
      await shortcutPage.evaluate((side) => {
        const code = window.qaDiff[side]();
        return code.getModel().getValueInRange(code.getSelection());
      }, side),
      before,
    );
    await shortcutPage.keyboard.press("Control+c");
    await shortcutPage.waitForFunction(
      async (expected) => (await navigator.clipboard.readText()) === expected,
      before,
    );
    await shortcutPage.keyboard.press("Control+x");
    await shortcutPage.keyboard.press("Control+v");
    assert.equal(
      await shortcutPage.evaluate((side) => window.qaDiff[side]().getValue(), side),
      before,
    );
  }
  await shortcuts.close();
  console.log(
    "PASS Ctrl/Cmd select all, real clipboard copy/cut/paste, undo/redo, save, find/replace and read-only diff panes",
  );
  const undoPage = await browser.newPage({ viewport: { width: 1120, height: 740 } });
  await undoPage.goto(server.resolvedUrls.local[0] + "?undo");
  await undoPage.waitForFunction(() => window.qaEditor?.getRawOptions().readOnly === false);
  for (const modifier of ["Control", "Meta"]) {
    const before = await undoPage.evaluate(() => {
      window.qaUndoEditor = window.qaEditor;
      const model = window.qaEditor.getModel();
      window.qaEditor.setPosition(model.getPositionAt(model.getValueLength()));
      window.qaEditor.focus();
      window.qaEditor.pushUndoStop();
      return model.getValue();
    });
    const initialTab = await undoPage.locator(".workspace-file-tab").boundingBox();
    await undoPage.keyboard.type("undo" + modifier);
    const after = await undoPage.evaluate(() => window.qaEditor.getValue());
    await undoPage.getByRole("img", { name: "有未保存的修改", exact: true }).waitFor();
    const dirtyTab = await undoPage.locator(".workspace-file-tab").boundingBox();
    assert.equal(initialTab.width, dirtyTab.width, "dirty marker changed tab width");
    const dot = await undoPage.locator(".workspace-file-dirty").boundingBox();
    const close = await undoPage.locator(".workspace-file-tab-close").boundingBox();
    assert.ok(
      dot.width === 6 &&
        dot.height === 6 &&
        Math.abs(dot.x + dot.width / 2 - close.x - close.width / 2) < 1 &&
        Math.abs(dot.y + dot.height / 2 - close.y - close.height / 2) < 1,
      "dirty dot is not in the close button position",
    );
    if (modifier === "Control") await undoPage.screenshot({ path: output + "/dirty-dot.png" });
    await undoPage.locator(".workspace-file-tab").hover();
    assert.ok(
      await undoPage.locator(".workspace-file-close-icon").isVisible(),
      "hover did not reveal close icon",
    );
    assert.equal(
      await undoPage.locator(".workspace-file-dirty").isVisible(),
      false,
      "hover did not hide dirty dot",
    );
    if (modifier === "Control")
      await undoPage.screenshot({ path: output + "/dirty-hover-close.png" });
    await undoPage.mouse.move(1000, 700);
    await undoPage.locator(".workspace-file-dirty").waitFor({ state: "visible" });
    await undoPage.keyboard.press(modifier + "+z");
    await undoPage.waitForFunction((before) => window.qaEditor.getValue() === before, before);
    assert.equal(await undoPage.locator(".workspace-file-dirty").count(), 0);
    await undoPage.keyboard.press(modifier + "+Shift+Z");
    await undoPage
      .waitForFunction((after) => window.qaEditor.getValue() === after, after, { timeout: 3000 })
      .catch(async (error) => {
        console.log(
          JSON.stringify(
            await undoPage.evaluate(
              (modifier) => ({
                modifier,
                text: window.qaEditor.getValue(),
                canUndo: window.qaEditor.getModel().canUndo(),
                canRedo: window.qaEditor.getModel().canRedo(),
                focus: window.qaEditor.hasTextFocus(),
                active: document.activeElement?.outerHTML.slice(0, 200),
              }),
              modifier,
            ),
          ),
        );
        throw error;
      });
    await undoPage.getByRole("button", { name: "保存文件", exact: true }).click();
    await undoPage.waitForFunction(() => !document.querySelector(".workspace-file-dirty"));
    await undoPage.evaluate(() => window.qaEditor.focus());
    await undoPage.keyboard.press(modifier + "+z");
    await undoPage.waitForFunction((before) => window.qaEditor.getValue() === before, before);
    assert.equal(
      await undoPage.locator(".workspace-file-dirty").count(),
      1,
      "undo after save did not mark the document dirty",
    );
    await undoPage.keyboard.press(modifier + "+Shift+Z");
    await undoPage.waitForFunction((after) => window.qaEditor.getValue() === after, after);
    assert.ok(
      await undoPage.evaluate(() => window.qaEditor === window.qaUndoEditor),
      "undo rebuilt the editor",
    );
    assert.equal(await undoPage.locator(".workspace-file-dirty").count(), 0);
  }
  await undoPage.screenshot({ path: output + "/undo-clean.png" });
  await undoPage.close();
  console.log(
    "PASS Ctrl/Cmd undo and redo, undo after saving, retained model history and fixed green dirty dot geometry",
  );
  const modePage = await browser.newPage({ viewport: { width: 1120, height: 740 } });
  await modePage.addInitScript(() => {
    window.qaContent = window.qaOriginal = "const clean = true;";
    window.qaGitFiles = [];
  });
  await modePage.goto(server.resolvedUrls.local[0] + "?undo");
  await modePage.waitForFunction(() => window.qaEditor?.getRawOptions().readOnly === false);
  const modes = modePage.getByRole("group", { name: "文件显示方式", exact: true });
  assert.equal(await modes.count(), 0, "clean file displayed code/diff mode controls");
  await modePage.evaluate(() => window.qaOpen("example.ts", true));
  await modePage.waitForFunction(
    () =>
      !window.qaDock.getState().tabs[0].files[0].diff &&
      window.qaEditor?.getRawOptions().readOnly === false,
  );
  const modeTabId = await modePage.locator(".workspace-file-tab").getAttribute("id");
  await modePage.evaluate(() => {
    const model = window.qaEditor.getModel();
    window.qaEditor.setPosition(model.getPositionAt(model.getValueLength()));
    window.qaEditor.focus();
  });
  await modePage.keyboard.type(" // edited");
  await modes.getByRole("button", { name: "差异", exact: true }).click();
  await modePage.waitForFunction(() => window.qaDock.getState().tabs[0].files[0].diff);
  await modes.getByRole("button", { name: "代码", exact: true }).click();
  await modePage.waitForFunction(
    () =>
      !window.qaDock.getState().tabs[0].files[0].diff &&
      window.qaEditor.getRawOptions().readOnly === false,
  );
  assert.ok(await modePage.evaluate(() => window.qaEditor.getValue().endsWith(" // edited")));
  await modePage.getByRole("button", { name: "保存文件", exact: true }).click();
  await modePage.waitForFunction(() => !document.querySelector(".workspace-file-dirty"));
  await modePage.evaluate(() => {
    window.qaGitFiles = [{ path: "example.ts", status: "M" }];
    window.qaReady = true;
    window.dispatchEvent(new CustomEvent("lumo:files-changed"));
  });
  await modePage.waitForFunction(
    () => !document.querySelector(".workspace-extension-editor").hidden,
  );
  await modes.getByRole("button", { name: "差异", exact: true }).click();
  await modePage.getByRole("button", { name: "安装和管理 VS Code 扩展", exact: true }).click();
  await modePage.waitForFunction(
    () =>
      !document.querySelector(".workspace-extension-editor").hidden &&
      document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
  );
  assert.equal(
    await modes.getByRole("button", { name: "差异", exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await modes.getByRole("button", { name: "代码", exact: true }).getAttribute("aria-pressed"),
    "false",
  );
  await modes.getByRole("button", { name: "代码", exact: true }).click();
  await modePage.waitForFunction(
    () =>
      !window.qaDock.getState().tabs[0].files[0].diff &&
      document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
  );
  assert.equal(
    await modes.getByRole("button", { name: "代码", exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await modePage.locator(".workspace-file-tab").getAttribute("id"), modeTabId);
  for (const name of ["代码", "example.ts"]) {
    const opens = await modePage.evaluate(
      () =>
        window.qaCalls.filter(
          (call) => call.command === "editor_extensions_action" && call.args.action === "open",
        ).length,
    );
    if (name === "代码") await modes.getByRole("button", { name, exact: true }).click();
    else await modePage.getByRole("tab", { name, exact: true }).click();
    await modePage.waitForFunction(
      (opens) =>
        window.qaCalls.filter(
          (call) => call.command === "editor_extensions_action" && call.args.action === "open",
        ).length > opens,
      opens,
    );
  }
  await modePage.screenshot({ path: output + "/code-mode-with-extensions.png" });
  await modePage.getByRole("button", { name: "安装和管理 VS Code 扩展", exact: true }).click();
  await modePage.evaluate(() => {
    window.qaGitFiles = [];
    window.dispatchEvent(new CustomEvent("lumo:files-changed"));
  });
  await modePage.waitForFunction(() => !document.querySelector(".workspace-view-modes"));
  const treeOpens = await modePage.evaluate(
    () =>
      window.qaCalls.filter(
        (call) => call.command === "editor_extensions_action" && call.args.action === "open",
      ).length,
  );
  await modePage
    .locator(".workspace-file-sidebar")
    .getByRole("button", { name: "文件", exact: true })
    .click();
  await modePage.locator(".workspace-file-row").filter({ hasText: "example.ts" }).first().click();
  await modePage.waitForFunction(
    (opens) =>
      window.qaCalls.filter(
        (call) => call.command === "editor_extensions_action" && call.args.action === "open",
      ).length > opens,
    treeOpens,
  );
  await modePage.close();
  console.log(
    "PASS clean file modes hidden; code/diff switching preserves the file and draft, and works with the native extensions panel open",
  );
  const headerPage = await browser.newPage({ viewport: { width: 1120, height: 740 } });
  await headerPage.addInitScript(() => {
    window.qaGitFiles = ["example.ts", "first.ts", "last.ts"].map((path) => ({
      path,
      status: "M",
    }));
  });
  await headerPage.goto(server.resolvedUrls.local[0]);
  await headerPage.locator('.workspace-code-shell[data-editor-view="diff"]').waitFor();
  await headerPage.evaluate(() => {
    window.qaReadDelay = 250;
    window.qaHeader = document.querySelector(".workspace-viewer-header");
    window.qaModeButtons = [...document.querySelectorAll(".workspace-view-modes button")];
    window.qaHeaderFrames = [];
    window.qaHeaderRemoved = false;
    window.qaHeaderObserver = new MutationObserver((records) => {
      if (
        records.some((record) =>
          [...record.removedNodes].some(
            (node) =>
              node === window.qaHeader ||
              (node instanceof Element &&
                (node.contains(window.qaHeader) ||
                  window.qaModeButtons.some((button) => node === button || node.contains(button)))),
          ),
        )
      )
        window.qaHeaderRemoved = true;
    });
    window.qaHeaderObserver.observe(document.querySelector(".workspace-file-header"), {
      subtree: true,
      childList: true,
    });
    const sample = () => {
      window.qaHeaderFrames.push({
        same: document.querySelector(".workspace-viewer-header") === window.qaHeader,
        modes: window.qaModeButtons.every(
          (button) => button.isConnected && button.getBoundingClientRect().width > 0,
        ),
        width: window.qaHeader.getBoundingClientRect().width,
      });
      window.qaHeaderFrame = requestAnimationFrame(sample);
    };
    sample();
  });
  for (const path of ["first.ts", "last.ts", "example.ts", "last.ts"]) {
    await headerPage.evaluate((path) => window.qaOpen(path, true), path);
    await headerPage.waitForFunction(
      (path) =>
        document
          .querySelector(".workspace-file-tab[data-selected=true]")
          ?.textContent.includes(path) &&
        !!document.querySelector(
          ".workspace-file-editor:not([hidden]) .workspace-code-shell[data-editor-view=diff]",
        ),
      path,
    );
    await headerPage.waitForTimeout(80);
  }
  const headerFrames = await headerPage.evaluate(() => {
    cancelAnimationFrame(window.qaHeaderFrame);
    window.qaHeaderObserver.disconnect();
    return { removed: window.qaHeaderRemoved, frames: window.qaHeaderFrames };
  });
  assert.ok(headerFrames.frames.length > 15);
  assert.equal(
    headerFrames.removed,
    false,
    "file switches detached the header or its code/diff buttons",
  );
  assert.ok(
    headerFrames.frames.every(
      (frame) => frame.same && frame.modes && frame.width === headerFrames.frames[0].width,
    ),
    "file switches changed the toolbar or briefly hid the mode buttons",
  );
  await headerPage.screenshot({ path: output + "/persistent-diff-header.png" });
  await headerPage.close();
  console.log(
    "PASS delayed diff file switches keep one header, the same code/diff buttons and constant toolbar width in every sampled frame",
  );
  const page = await browser.newPage({ viewport: { width: 1120, height: 740 } });
  const errors = [];
  page.on("pageerror", (error) => {
    // Monaco cancels delayed word highlighting when a document is closed.
    if (error.name === "Canceled" && error.message === "Canceled") return;
    errors.push(String(error.stack || error));
    console.error(error.stack || error);
  });
  await page.addInitScript(() => {
    window.qaContent = Array.from({ length: 90 }, (_, i) => `const line${i} = ${i};`).join("\n");
    window.qaOriginal = window.qaContent.replace("line50 = 50", "line50 = 49");
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.workspace-code-shell[data-editor-view="diff"]').waitFor();
  const assertHeader = async (sidebarVisible = true) => {
    const workbench = await page.locator(".file-workbench").boundingBox();
    assert.ok(workbench, errors.join("\n") || "file workbench unmounted");
    const header = await page.locator(".workspace-file-header").boundingBox();
    const toolbar = page.locator(".workspace-file-header .workspace-viewer-header");
    const actions = await toolbar.boundingBox();
    assert.equal(await toolbar.count(), 1);
    assert.equal(header.x, workbench.x);
    assert.equal(header.y, workbench.y);
    assert.equal(header.width, workbench.width);
    assert.equal(header.height, 39);
    assert.equal(actions.height, 39);
    assert.equal(actions.x + actions.width, header.x + header.width);
    const sidebar = page.locator(".workspace-file-sidebar");
    assert.equal(await sidebar.isVisible(), sidebarVisible);
    if (sidebarVisible) assert.equal((await sidebar.boundingBox()).y, header.y + header.height);
    const terminal = page.locator(".workspace-inline-terminal:not([hidden])");
    if (await terminal.count())
      assert.ok((await terminal.boundingBox()).y >= header.y + header.height);
  };
  await assertHeader();
  const code = await page.locator(".workspace-code").elementHandle();
  await page.evaluate(() => {
    window.qaStableEditor = window.qaEditor;
    window.qaStableModel = window.qaEditor.getModel();
    window.qaStableBase = window.qaBaseModel;
    window.qaModelChanges = [];
    window.qaStableModel.onDidChangeContent((event) => window.qaModelChanges.push(event));
    window.qaEditor.setSelection({
      startLineNumber: 30,
      startColumn: 2,
      endLineNumber: 31,
      endColumn: 6,
    });
    window.qaEditor.setScrollTop(window.qaEditor.getTopForLineNumber(20));
    window.qaStableSelection = window.qaEditor.getSelection();
    window.qaStableScroll = window.qaEditor.getScrollTop();
  });
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("lumo:files-changed")));
    await page.waitForTimeout(100);
  }
  assert.equal(
    await page.evaluate(() => window.qaModelChanges.length),
    0,
    "unchanged refresh modified the document",
  );
  await page.evaluate(() => {
    window.qaContent = window.qaContent.replace("line50 = 50", "line50 = 51");
    window.qaOriginal = window.qaOriginal.replace("line60 = 60", "line60 = 59");
    window.dispatchEvent(new CustomEvent("lumo:files-changed"));
  });
  await page.waitForFunction(
    () =>
      window.qaEditor.getModel().getValue() === window.qaContent &&
      window.qaBaseModel.getValue() === window.qaOriginal,
  );
  assert.ok(
    await page.evaluate(
      () =>
        window.qaEditor === window.qaStableEditor &&
        window.qaEditor.getModel() === window.qaStableModel &&
        window.qaBaseModel === window.qaStableBase,
    ),
    "silent diff refresh rebuilt the editor or model",
  );
  assert.ok(
    await page.evaluate(
      () => window.qaModelChanges.length === 1 && !window.qaModelChanges[0].isFlush,
    ),
    "silent refresh flushed the document",
  );
  assert.ok(
    await page.evaluate(
      () =>
        JSON.stringify(window.qaEditor.getSelection()) ===
          JSON.stringify(window.qaStableSelection) &&
        Math.abs(window.qaEditor.getScrollTop() - window.qaStableScroll) < 1,
    ),
    "silent refresh reset selection or scroll",
  );
  console.log(
    "PASS unchanged refresh is a no-op; changed text/diff updates in place without rebuilding models, flushing tokens, or moving selection/scroll",
  );
  for (const eol of ["\r\n", "\n"]) {
    await page.evaluate((eol) => {
      window.qaContent = window.qaContent.replace(/\r\n|\n/g, eol);
      window.dispatchEvent(new CustomEvent("lumo:files-changed"));
    }, eol);
    await page.waitForFunction(() => window.qaEditor.getModel().getValue() === window.qaContent);
  }
  assert.ok(
    await page.evaluate(
      () =>
        window.qaEditor.getModel() === window.qaStableModel &&
        window.qaModelChanges.every((event) => !event.isFlush),
    ),
    "line-ending refresh flushed or recreated the document",
  );
  const tree = await page.locator(".workspace-file-sidebar").elementHandle();
  await page.locator(".file-workbench").screenshot({ path: output + "/full-width-header.png" });
  for (const width of [320, 420, 600]) {
    await page.setViewportSize({ width, height: 740 });
    await assertHeader();
    await page.getByRole("button", { name: "更多文件操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "搜索项目内容", exact: true }).waitFor();
    await page.getByRole("menuitem", { name: "搜索项目内容", exact: true }).focus();
    await page.keyboard.press("Escape");
    await page.locator("[role=menu]").waitFor({ state: "detached" });
    if (width === 320) await page.screenshot({ path: output + "/full-width-header-narrow.png" });
  }
  await page.setViewportSize({ width: 1120, height: 740 });
  await page.getByRole("button", { name: "打开项目终端", exact: true }).click();
  const terminal = await page.locator(".workspace-inline-terminal").elementHandle();
  await page.waitForFunction(() => window.qaTerminals?.size === 1);
  const heightHandle = page.getByRole("separator", { name: "调整项目终端高度", exact: true });
  const beforeHeight = await page.locator(".workspace-inline-terminal").boundingBox();
  const handleBox = await heightHandle.boundingBox();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 3);
  await page.mouse.down();
  assert.equal(await page.locator(".resize-shield").count(), 1);
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 3 - 100, { steps: 10 });
  assert.equal(
    await page.locator("body").evaluate((node) => getComputedStyle(node).cursor),
    "row-resize",
  );
  await page.mouse.up();
  assert.ok(
    Math.abs(
      (await page.locator(".workspace-inline-terminal").boundingBox()).height -
        beforeHeight.height -
        100,
    ) < 2,
    "terminal did not follow pointer drag",
  );
  assert.equal(await page.locator(".resize-shield").count(), 0);
  await heightHandle.focus();
  await page.keyboard.press("Home");
  assert.equal((await page.locator(".workspace-inline-terminal").boundingBox()).height, 100);
  await page.keyboard.press("End");
  assert.ok(
    (await page.locator(".workspace-viewer").boundingBox()).height >= 119,
    "terminal covered the entire editor",
  );
  await page.setViewportSize({ width: 1120, height: 360 });
  await page.waitForFunction(
    () =>
      document.querySelector(".workspace-inline-terminal").getBoundingClientRect().height <= 202,
  );
  assert.ok(
    (await page.locator(".workspace-viewer").boundingBox()).height >= 119,
    "small window lost editor space",
  );
  await page.setViewportSize({ width: 1120, height: 740 });
  await heightHandle.focus();
  await page.keyboard.press("Home");
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() =>
    window.qaCalls.some((call) => call.command === "terminal_resize" && call.args.rows > 10),
  );
  const terminalManager = page.locator(".terminal-manager");
  const originalShell = await page.locator(".terminal-session").getAttribute("data-terminal-id");
  await terminalManager.getByRole("button", { name: "左右分栏终端", exact: true }).click();
  await page.waitForFunction(() => window.qaTerminals.size === 2);
  let panes = await page.locator(".terminal-session:not([hidden])").all();
  assert.equal(panes.length, 2);
  assert.ok((await panes[1].boundingBox()).x > (await panes[0].boundingBox()).x);
  await terminalManager.getByRole("button", { name: "上下分栏终端", exact: true }).click();
  await page.waitForFunction(() => window.qaTerminals.size === 3);
  panes = await page.locator(".terminal-session:not([hidden])").all();
  assert.equal(panes.length, 3);
  assert.ok((await panes[1].boundingBox()).y > (await panes[0].boundingBox()).y);
  await terminalManager.getByRole("button", { name: "新建终端", exact: true }).click();
  await page.waitForFunction(() => window.qaTerminals.size === 4);
  assert.equal(await page.locator(".terminal-session:not([hidden])").count(), 1);
  const openCount = await page.evaluate(
    () => window.qaCalls.filter((call) => call.command === "terminal_open").length,
  );
  await page.getByRole("button", { name: "切换到终端 1", exact: true }).click();
  assert.equal(await page.locator(".terminal-session:not([hidden])").count(), 3);
  assert.equal(
    await page.evaluate(
      () => window.qaCalls.filter((call) => call.command === "terminal_open").length,
    ),
    openCount,
    "switching terminals opened another process",
  );
  await page.evaluate(async (id) => {
    const term = window.qaTerminals.get(id);
    await new Promise((resolve) =>
      term.write("\x1b[2J\x1b[HERROR: terminal context reference", resolve),
    );
    term.select(0, 0, 33);
  }, originalShell);
  await page
    .locator(".terminal-session[data-active] .xterm-screen")
    .click({ button: "right", position: { x: 20, y: 10 } });
  const menuStarts = await page.getByRole("menuitem").evaluateAll((items) =>
    items.map((item) => {
      const node = [...item.childNodes].find(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
      );
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().left;
    }),
  );
  assert.ok(
    Math.max(...menuStarts) - Math.min(...menuStarts) < 1,
    "terminal menu labels are not left aligned",
  );
  await page.getByRole("menuitem", { name: "将所选内容添加到会话", exact: true }).click();
  assert.equal(await page.evaluate(() => window.qaDrafts.at(-1).sessionId), "qa");
  assert.ok(
    await page.evaluate(() =>
      window.qaDrafts.at(-1).textReferences[0].text.includes("ERROR: terminal context reference"),
    ),
  );
  await page.locator(".file-workbench").screenshot({ path: output + "/terminal-splits.png" });
  const list = page.locator(".terminal-session-list");
  for (const name of ["终端 4", "终端 3", "终端 2"])
    await list.getByRole("button", { name: "关闭" + name, exact: true }).click();
  await page.waitForFunction(() => window.qaTerminals.size === 1);
  assert.equal(
    await page.locator(".terminal-session").getAttribute("data-terminal-id"),
    originalShell,
  );
  assert.equal(
    await page.evaluate(
      (id) =>
        window.qaCalls.filter((call) => call.command === "terminal_close" && call.args.id === id)
          .length,
      originalShell,
    ),
    0,
    "closing a split killed another terminal",
  );
  console.log(
    "PASS terminal pointer/keyboard height resize, bounds, split groups, process reuse, close isolation and output references",
  );
  await page.getByRole("button", { name: "调整查看器布局", exact: true }).click();
  const customizer = page.getByRole("region", { name: "调整查看器布局" });
  for (const [name, position] of [
    ["文件列表", "左侧"],
    ["终端", "右侧"],
    ["终端", "左侧"],
    ["终端", "下方"],
    ["文件列表", "右侧"],
  ]) {
    await customizer.getByRole("button", { name: "移动" + name, exact: true }).click();
    await customizer.getByRole("button", { name: "放到" + position, exact: true }).click();
    await assertHeader();
    assert.ok(await code.evaluate((el) => el === document.querySelector(".workspace-code")));
    assert.ok(
      await tree.evaluate((el) => el === document.querySelector(".workspace-file-sidebar")),
    );
    assert.ok(
      await terminal.evaluate((el) => el === document.querySelector(".workspace-inline-terminal")),
    );
  }
  await customizer.getByRole("button", { name: "完成", exact: true }).click();
  await assertHeader();
  await page
    .locator(".file-workbench")
    .screenshot({ path: output + "/full-width-header-terminal.png" });
  await page
    .getByRole("region", { name: "项目终端", exact: true })
    .getByRole("button", { name: "收起项目终端", exact: true })
    .click();
  const search = page.getByRole("button", { name: "搜索项目内容", exact: true });
  await search.click();
  assert.equal(await page.locator(".editor-tools-panel").count(), 0);
  assert.equal(
    await code.evaluate((node) => node === document.querySelector(".workspace-code")),
    true,
  );
  await page.evaluate(() => {
    window.qaReady = true;
  });
  await page.waitForFunction(() =>
    window.qaCalls.some(
      (call) => call.command === "editor_extensions_action" && call.args.action === "search",
    ),
  );
  await page.waitForFunction(() => !document.querySelector(".workspace-extension-editor").hidden);
  assert.ok(
    await page.evaluate(
      () =>
        window.qaPreparedStates?.length > 0 &&
        window.qaPreparedStates[0].presented &&
        window.qaPreparedStates[0].previousFileVisible,
    ),
    "extension handoff removed the file before native pixels were presented",
  );
  await assertHeader(false);
  await page.waitForFunction(() => {
    const bounds = document.querySelector(".extension-native-host").getBoundingClientRect();
    const layout = window.qaCalls.findLast(
      (call) => call.command === "editor_extensions_layout" && call.args.visible,
    );
    return (
      layout?.args.bounds.y === bounds.y &&
      bounds.y === document.querySelector(".workspace-file-header").getBoundingClientRect().bottom
    );
  });
  await search.click();
  await page.getByRole("button", { name: "安装和管理 VS Code 扩展", exact: true }).click();
  await page.waitForFunction(() =>
    window.qaCalls.some(
      (call) => call.command === "editor_extensions_action" && call.args.action === "extensions",
    ),
  );
  await page.getByRole("button", { name: "安装和管理 VS Code 扩展", exact: true }).click();
  await page.evaluate(() => window.qaOpen("example.ts"));
  await page.waitForFunction(
    () =>
      !document.querySelector(".workspace-extension-editor").hidden &&
      window.qaNativeActive === "example.ts",
  );
  await page.waitForFunction(
    () =>
      !document.querySelector(".extension-panel-frame") &&
      document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
  );
  await page
    .locator(".workspace-file-sidebar")
    .getByRole("button", { name: "文件", exact: true })
    .click();
  await page.getByRole("button", { name: "打开项目终端", exact: true }).click();
  const native = await page.locator(".extension-native-host").elementHandle();
  const terminalBeforeDrag = await page.locator(".workspace-inline-terminal").boundingBox();
  const resizeStart = await page.evaluate(() => window.qaCalls.length);
  const nativeResize = await page
    .getByRole("separator", { name: "调整项目终端高度", exact: true })
    .boundingBox();
  await page.mouse.move(nativeResize.x + nativeResize.width / 2, nativeResize.y + 1);
  await page.mouse.down();
  await page.mouse.move(nativeResize.x + nativeResize.width / 2, nativeResize.y - 79, { steps: 8 });
  await page.waitForFunction(
    () =>
      window.qaCalls.findLast((call) => call.command === "editor_extensions_layout")?.args
        .passthrough === true,
  );
  const draggedTerminal = await page.locator(".workspace-inline-terminal").boundingBox();
  const draggedToolbar = await page.locator(".terminal-manager-toolbar").boundingBox();
  assert.ok(Math.abs(draggedTerminal.height - terminalBeforeDrag.height - 80) < 2);
  assert.ok(
    Math.abs(draggedToolbar.y - draggedTerminal.y - 1) < 1,
    "terminal toolbar did not follow its resized container",
  );
  assert.ok(
    await page.evaluate(
      () =>
        window.qaPresented &&
        !document.querySelector(".extension-native-host").hasAttribute("data-mirrored"),
    ),
    "terminal resize froze the native editor",
  );
  assert.ok(
    await page.evaluate(
      (start) =>
        window.qaCalls
          .slice(start)
          .every(
            (call) =>
              call.command !== "editor_extensions_snapshot" &&
              (call.command !== "editor_extensions_layout" ||
                (call.args.visible && !call.args.mirror)),
          ),
      resizeStart,
    ),
  );
  await page.screenshot({ path: output + "/terminal-drag-live.png" });
  await page.mouse.up();
  await page.waitForFunction(
    () =>
      window.qaCalls.findLast((call) => call.command === "editor_extensions_layout")?.args
        .passthrough === false,
  );
  console.log(
    "PASS native terminal drag keeps live editor pixels, passes drag input through and moves the terminal toolbar with its container",
  );
  const originalViewport = await page.locator(".extension-native-host").boundingBox();
  const manager = page.getByRole("button", { name: "安装和管理 VS Code 扩展", exact: true });
  const panelCalls = await page.evaluate(() => window.qaCalls.length);
  await page.evaluate(() => {
    window.qaPausePanel = true;
  });
  await manager.click();
  await page.waitForFunction(() => !!window.qaResumePanel);
  assert.equal(await page.locator(".extension-panel-frame").count(), 0);
  assert.equal(
    (await page.locator(".extension-native-host").boundingBox()).width,
    originalViewport.width,
  );
  assert.ok(await page.locator(".workspace-file-sidebar").isVisible());
  assert.ok(
    await page.evaluate(() =>
      window.qaCalls
        .filter((call) => call.command === "editor_extensions_layout")
        .every((call) => !call.args.visible || !call.args.mirror),
    ),
  );
  await page.evaluate(() => {
    window.qaPausePanel = false;
    window.qaResumePanel();
    window.qaResumePanel = undefined;
  });
  await page.waitForFunction(
    () => document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
  );
  await assertHeader(false);
  assert.equal(await page.evaluate(() => window.qaSidebarWidth), 230);
  const sidebarSwitchStart = await page.evaluate(() => window.qaCalls.length);
  for (const button of [search, manager, search, manager]) {
    await button.click();
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    await page.waitForFunction(
      () => document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
    );
  }
  const sidebarSwitchCalls = await page.evaluate(
    (start) => window.qaCalls.slice(start),
    sidebarSwitchStart,
  );
  assert.equal(
    sidebarSwitchCalls.filter(
      (call) =>
        call.command === "editor_extensions_action" &&
        ["extensions", "search"].includes(call.args.action),
    ).length,
    4,
  );
  assert.ok(
    sidebarSwitchCalls.every(
      (call) =>
        call.command !== "editor_extensions_snapshot" &&
        (call.command !== "editor_extensions_layout" ||
          (call.args.visible && !call.args.mirror && !call.args.focus)) &&
        (call.command !== "editor_extensions_action" || call.args.action !== "open"),
    ),
    "switching native sidebars parked, refocused or reopened the editor",
  );
  const terminalWithSidebar = await page.locator(".workspace-inline-terminal").boundingBox();
  assert.ok(terminalWithSidebar, "terminal was hidden during sidebar layout checks");
  {
    const host = await page.locator(".extension-native-host").boundingBox();
    assert.ok(
      Math.abs(terminalWithSidebar.x + terminalWithSidebar.width - (host.x + host.width - 230)) <=
        1,
      "bottom terminal extends below the native sidebar",
    );
  }
  const expandedViewport = await page.locator(".extension-native-host").boundingBox();
  await page.evaluate(() => {
    window.qaPausePanel = true;
  });
  await manager.click();
  await page.waitForFunction(() => !!window.qaResumePanel);
  assert.equal(await page.locator(".extension-panel-frame").count(), 0);
  assert.equal(
    (await page.locator(".extension-native-host").boundingBox()).width,
    expandedViewport.width,
  );
  await page.evaluate(() => {
    window.qaPausePanel = false;
    window.qaResumePanel();
    window.qaResumePanel = undefined;
  });
  await page.waitForFunction(
    () => document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
  );
  await assertHeader();
  assert.equal(
    await page.locator(".workspace-file-sidebar").getAttribute("data-panel-overlay"),
    null,
  );
  assert.ok(
    await native.evaluate((node) => node === document.querySelector(".extension-native-host")),
  );
  const panels = await page.evaluate((start) => window.qaCalls.slice(start), panelCalls);
  assert.ok(
    panels.every(
      (call) => call.command !== "editor_extensions_action" || call.args.action !== "open",
    ),
  );
  console.log(
    "PASS file/sidebar switching keeps the native editor live at a fixed width without snapshots, parking, or document reopening",
  );
  for (let i = 0; i < 2; i++) {
    const start = await page.evaluate(() => {
      const start = window.qaCalls.length;
      const bounds = document.querySelector(".workspace-viewer").getBoundingClientRect();
      const overlay = document.createElement("div");
      overlay.className = "lumo-message qa-overlay";
      Object.assign(overlay.style, {
        position: "fixed",
        left: bounds.left + 30 + "px",
        top: bounds.top + 30 + "px",
        width: "80px",
        height: "30px",
      });
      document.body.append(overlay);
      return start;
    });
    await page.waitForFunction(
      (start) =>
        window.qaCalls
          .slice(start)
          .some(
            (call) =>
              call.command === "editor_extensions_layout" &&
              call.args.visible &&
              !call.args.mirror &&
              call.args.regions.length > 1,
          ),
      start,
    );
    const calls = await page.evaluate((start) => window.qaCalls.slice(start), start);
    assert.ok(
      calls.every(
        (call) =>
          call.command !== "editor_extensions_snapshot" &&
          (call.command !== "editor_extensions_layout" || (call.args.visible && !call.args.mirror)),
      ),
      "small overlay replaced the live editor",
    );
    await page.evaluate(() => document.querySelector(".qa-overlay").remove());
    await page.waitForFunction(
      () =>
        window.qaCalls.findLast((call) => call.command === "editor_extensions_layout")?.args.regions
          ?.length === 1,
    );
  }
  console.log(
    "PASS repeated small overlays expose only their own native cutout and keep editor pixels live without snapshots",
  );
  await page
    .locator(".workspace-file-sidebar")
    .getByRole("button", { name: "折叠文件列表", exact: true })
    .click();
  assert.equal(
    await page.locator(".workspace-file-sidebar.is-collapsed button").count(),
    1,
    "collapsed file rail has extra controls",
  );
  assert.equal(
    await page.getByRole("button", { name: "调整查看器布局", exact: true }).count(),
    0,
    "collapsed file rail still shows layout control",
  );
  await manager.click();
  await page.waitForFunction(
    () =>
      document.querySelector(".workspace-file-sidebar").hasAttribute("data-native-placeholder") &&
      !document.querySelector(".extension-panel-frame"),
  );
  await manager.click();
  await page.waitForFunction(
    () =>
      !document.querySelector(".workspace-file-sidebar").hasAttribute("data-native-placeholder") &&
      !document.querySelector(".extension-panel-frame"),
  );
  assert.equal(
    await page
      .locator(".workspace-file-sidebar")
      .getByRole("button", { name: "展开文件列表", exact: true })
      .count(),
    1,
  );
  await page
    .locator(".workspace-file-sidebar")
    .getByRole("button", { name: "展开文件列表", exact: true })
    .click();
  await page.evaluate(() => {
    window.qaNoSnapshot = true;
  });
  await manager.click();
  await page.waitForFunction(() =>
    document.querySelector(".workspace-file-sidebar").hasAttribute("data-native-placeholder"),
  );
  await manager.click();
  await page.waitForFunction(
    () =>
      !document.querySelector(".workspace-file-sidebar").hasAttribute("data-native-placeholder"),
  );
  assert.equal(await page.locator(".extension-panel-frame").count(), 0);
  await page.evaluate(() => {
    window.qaNoSnapshot = false;
  });
  const startCalls = await page.evaluate(() => window.qaCalls.length);
  await page.evaluate(() => {
    window.qaPauseNativeOpen = true;
    window.qaSwitchFrames = [];
    window.qaSampleSwitch = true;
    const sample = () => {
      if (!window.qaSampleSwitch) return;
      const node = document.querySelector(".workspace-extension-editor");
      window.qaSwitchFrames.push({
        hidden: !node || node.hidden,
        fallback: !!document.querySelector(".workspace-file-editor:not([hidden])"),
        header: document.querySelector(".workspace-file-header").getBoundingClientRect().height,
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const openFromTree = (name) =>
    page.locator(".workspace-file-sidebar").getByRole("button", { name, exact: true }).click();
  await openFromTree("first.ts");
  await page.waitForFunction(() => !!window.qaResumeNativeOpen);
  assert.equal(await page.locator(".workspace-viewer").getAttribute("aria-busy"), "true");
  // Let the first request remain in flight while two newer selections arrive.
  await openFromTree("skipped.ts");
  await openFromTree("last.ts");
  await page.waitForFunction(() => window.qaSwitchFrames.length >= 8);
  assert.equal(await page.getByText("正在打开文件…", { exact: true }).isVisible(), false);
  await assertHeader();
  await page.evaluate(() => {
    window.qaPauseNativeOpen = false;
    window.qaResumeNativeOpen();
  });
  await page.waitForFunction(() => window.qaNativeActive === "last.ts");
  await page.waitForFunction(
    () => document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
  );
  const switched = await page.evaluate((start) => {
    window.qaSampleSwitch = false;
    return { frames: window.qaSwitchFrames, calls: window.qaCalls.slice(start) };
  }, startCalls);
  assert.ok(switched.frames.length >= 8);
  assert.ok(
    switched.frames.every((frame) => !frame.hidden && !frame.fallback && frame.header === 39),
  );
  assert.deepEqual(
    switched.calls
      .filter((call) => call.command === "editor_extensions_action" && call.args.action === "open")
      .map((call) => call.args.args.path),
    ["first.ts", "last.ts"],
  );
  assert.ok(
    switched.calls.every(
      (call) =>
        !["read_preview_file", "git_file_original", "read_preview_size"].includes(call.command),
    ),
  );
  assert.ok(
    await native.evaluate((node) => node === document.querySelector(".extension-native-host")),
  );
  assert.equal(
    await page.getByRole("tab", { name: "last.ts", exact: true }).getAttribute("aria-selected"),
    "true",
  );
  const returnCalls = await page.evaluate(() => {
    window.qaResumeNativeOpen = undefined;
    window.qaPauseNativeOpen = true;
    window.qaOpen("first.ts");
    return window.qaCalls.length;
  });
  await page.waitForFunction(() => !!window.qaResumeNativeOpen);
  await page.evaluate(() => window.qaOpen("last.ts"));
  await page.waitForFunction(() =>
    document.querySelector('[role="tab"][aria-selected="true"]')?.textContent.includes("last.ts"),
  );
  await page.evaluate(() => {
    window.qaPauseNativeOpen = false;
    window.qaResumeNativeOpen();
  });
  await page.waitForFunction(
    () =>
      window.qaNativeActive === "last.ts" &&
      document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
  );
  assert.deepEqual(
    await page.evaluate(
      (start) =>
        window.qaCalls
          .slice(start)
          .filter(
            (call) => call.command === "editor_extensions_action" && call.args.action === "open",
          )
          .map((call) => call.args.args.path),
      returnCalls,
    ),
    ["first.ts", "last.ts"],
  );
  await page.evaluate(() => {
    window.qaCommand = 124;
    const id = document.querySelector(".workspace-extension-editor").dataset.extensionHost;
    window.qaEmit("editor-extensions-state", {
      id,
      phase: "ready",
      active: "last.ts",
      dirty: [],
      command: 124,
    });
    window.qaEmit("editor-extensions-state", {
      id,
      phase: "ready",
      active: "first.ts",
      dirty: [],
      command: 123,
    });
  });
  assert.equal(
    await page.getByRole("tab", { name: "last.ts", exact: true }).getAttribute("aria-selected"),
    "true",
  );
  await page.evaluate(() => {
    const id = document.querySelector(".workspace-extension-editor").dataset.extensionHost;
    window.qaEmit("editor-extensions-state", {
      id,
      phase: "ready",
      active: "definition.ts",
      dirty: [],
      command: 124,
    });
  });
  await page.getByRole("tab", { name: "definition.ts", exact: true }).waitFor();
  await page.waitForFunction(() => window.qaNativeActive === "definition.ts");
  await page.evaluate(() => {
    const id = document.querySelector(".workspace-extension-editor").dataset.extensionHost;
    window.qaEmit("editor-extensions-state", {
      id,
      phase: "ready",
      active: "next.ts",
      dirty: [],
      command: null,
    });
  });
  await page.getByRole("tab", { name: "next.ts", exact: true }).waitFor();
  await page.waitForFunction(() => window.qaNativeActive === "next.ts");
  await page.waitForFunction(
    () => document.querySelector(".workspace-viewer").getAttribute("aria-busy") !== "true",
  );
  await page.evaluate(() => {
    window.qaPauseNativeReply = true;
    window.qaOpen("pending.ts");
  });
  await page.waitForFunction(() => !!window.qaResumeNativeReply);
  await page.evaluate(() => {
    const id = document.querySelector(".workspace-extension-editor").dataset.extensionHost;
    window.qaEmit("editor-extensions-state", {
      id,
      phase: "ready",
      dirty: [],
      active: "jumped.ts",
      command: window.qaCommand,
    });
    window.qaPauseNativeReply = false;
    window.qaResumeNativeReply();
  });
  await page.getByRole("tab", { name: "jumped.ts", exact: true }).waitFor();
  await page.waitForFunction(() => window.qaNativeActive === "jumped.ts");
  console.log(
    "PASS native navigation arriving before command acknowledgement is synchronized after completion",
  );
  console.log(
    "PASS warm file switches retain the native view, coalesce pending selections and ignore stale command feedback",
  );
  await page.evaluate(() => window.qaEmpty());
  await page.getByText("选择文件查看", { exact: true }).waitFor();
  await assertHeader();
  assert.equal(await page.locator(".workspace-file-tab").count(), 0);
  assert.equal(await page.locator(".workspace-extension-editor").getAttribute("hidden"), "");
  await page.screenshot({ path: output + "/empty-viewer.png" });
  await search.click();
  await page.waitForFunction(() =>
    window.qaCalls.some(
      (call) => call.command === "editor_extensions_action" && call.args.action === "clear",
    ),
  );
  await page.waitForFunction(() => !document.querySelector(".workspace-extension-editor").hidden);
  await assertHeader(false);
  assert.equal(await page.locator(".workspace-file-tab").count(), 0);
  assert.ok(
    await page.evaluate(() =>
      window.qaCalls.every(
        (call) => !["search_workspace_text", "editor_extensions_catalog"].includes(call.command),
      ),
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS queued native panels, preserved preview, no bespoke search/catalog, and empty viewer without ghost documents",
  );
  console.log(
    "PASS full-width header in file/native/empty views, narrow windows and retained terminal layouts",
  );
  await page.evaluate(() => window.qaBrowser());
  await page.waitForFunction(() =>
    window.qaCalls.some((call) => call.command === "browser_layout" && call.args.visible),
  );
  const browserOpens = await page.evaluate(
    () => window.qaCalls.filter((call) => call.command === "browser_open").length,
  );
  await page.evaluate(() => {
    const node = document.createElement("div");
    node.className = "resize-shield";
    document.body.append(node);
  });
  const liveResize = await page.evaluate(() => /Mac/i.test(navigator.platform));
  if (!liveResize) await page.locator(".browser-pixel-mirror").waitFor();
  await page.waitForFunction((live) => {
    const args = window.qaCalls.findLast((call) => call.command === "browser_layout")?.args;
    return live ? args?.visible === true && args.passthrough === true : args?.visible === false;
  }, liveResize);
  if (!liveResize)
    assert.ok(
      await page
        .locator(".browser-pixel-mirror")
        .evaluate((image) => image.complete && image.naturalWidth > 0),
    );
  await page.evaluate(() => {
    document.querySelector(".tool-pane").style.width = "800px";
  });
  await page.waitForFunction((live) => {
    const args = window.qaCalls.findLast((call) => call.command === "browser_layout")?.args;
    return !live || (args?.bounds.width <= 800 && args?.visible && args?.passthrough);
  }, liveResize);
  if (liveResize) assert.equal(await page.locator(".browser-pixel-mirror").count(), 0);
  await page.evaluate(() => document.querySelector(".resize-shield").remove());
  await page.waitForFunction(
    () =>
      window.qaCalls.findLast((call) => call.command === "browser_layout")?.args.visible === true,
  );
  await page.locator(".browser-pixel-mirror").waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(
      () => window.qaCalls.filter((call) => call.command === "browser_open").length,
    ),
    browserOpens,
    "dragging reloaded the browser",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS native browser updates its live viewport during macOS resize and restores input without navigation",
  );
} finally {
  await browser.close();
  await server.close();
}
