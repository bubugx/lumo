// Full extension runtime with synthetic workspace and a real native WebView.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, rm, copyFile, cp, readdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { constants } from "node:fs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

const exec = promisify(execFile);
const requestedOutput = resolve(
  process.env.LUMO_EDITOR_QA_OUTPUT || "work/editor-extensions-native",
);
await mkdir(requestedOutput, { recursive: true });
const output = await realpath(requestedOutput);
const project = output + "/project";
const cachedInstall = process.env.LUMO_EDITOR_QA_CACHED_INSTALL === "1";
const progressive = process.env.LUMO_EDITOR_QA_PROGRESSIVE === "1";
const notificationsOnly = process.env.LUMO_EDITOR_QA_NOTIFICATIONS_ONLY === "1";
const uiOnly = notificationsOnly || process.env.LUMO_EDITOR_QA_UI_ONLY === "1";
const legacyLayout = process.env.LUMO_EDITOR_QA_LEGACY_LAYOUT === "1";
const startupOnly = process.env.LUMO_EDITOR_QA_STARTUP_ONLY === "1";
const undoOnly = process.env.LUMO_EDITOR_QA_UNDO_ONLY === "1";
const shortcutsOnly = process.env.LUMO_EDITOR_QA_SHORTCUTS_ONLY === "1";
const clipboardToken = randomUUID();
const clipboardEnv = { ...process.env, LC_ALL: "en_US.UTF-8" };
const clipboardBefore = shortcutsOnly
  ? (await exec("/usr/bin/pbpaste", [], { maxBuffer: 16 * 1024 * 1024, env: clipboardEnv })).stdout
  : undefined;
async function writeClipboard(text) {
  const process = spawn("/usr/bin/pbcopy", [], {
    stdio: ["pipe", "ignore", "ignore"],
    env: clipboardEnv,
  });
  process.stdin.end(text);
  await new Promise((resolve, reject) => {
    process.once("error", reject);
    process.once("exit", (code) => (code === 0 ? resolve() : reject(Error("pbcopy failed"))));
  });
}
const undoBaseline = process.env.LUMO_EDITOR_QA_UNDO_BASELINE === "1";
const hoverOnly = process.env.LUMO_EDITOR_QA_HOVER_ONLY === "1";
const diffOnly = process.env.LUMO_EDITOR_QA_DIFF_ONLY === "1";
const resizeOnly = process.env.LUMO_EDITOR_QA_RESIZE_ONLY === "1";
const missingBridge = process.env.LUMO_EDITOR_QA_MISSING_BRIDGE === "1";
const workspace = process.env.LUMO_EDITOR_QA_WORKSPACE || project;
const runtime = cachedInstall
  ? resolve(homedir(), ".lumo/editor-extensions/runtime/4.150.0")
  : resolve(".tools/editor-runtime/code-server-4.150.0-macos-arm64");
const identifier = "studio.lumo.qa.extensions-" + Date.now();
const qaRoot = resolve(homedir(), ".lumo/instances", identifier);
if (cachedInstall)
  await cp(runtime, qaRoot + "/editor-extensions/runtime/4.150.0", {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
  });
if (missingBridge) {
  assert.ok(cachedInstall, "fault fixture must use its private cached runtime copy");
  await writeFile(
    qaRoot + "/editor-extensions/runtime/4.150.0/out/node/entry.js",
    `const http=require('node:http');const args=process.argv.slice(2);const address=args[args.indexOf('--bind-addr')+1];const [host,port]=address.split(':');console.log('QA fixture: service started without an extension bridge');http.createServer((req,res)=>{res.writeHead(200,{'content-type':req.url==='/healthz'?'application/json':'text/html'});res.end(req.url==='/healthz'?'{}':'<html><body>Extension bridge intentionally unavailable</body></html>');}).listen(Number(port),host);`,
  );
}
await mkdir(output, { recursive: true });
await mkdir(project + "/src", { recursive: true });
await writeFile(
  project + "/package.json",
  JSON.stringify({
    private: true,
    name: "lumo-editor-acceptance",
    dependencies: { vue: "3.5.30", typescript: "5.9.3" },
  }),
);
await exec("pnpm", ["--dir", project, "--ignore-workspace", "install", "--lockfile=false"]);
await rm(project + "/.qa-extensions-installed", { force: true });
await rm(project + "/.qa-extensions-tested", { force: true });
let child,
  timeout,
  finish,
  installed = false,
  tested = false,
  hang = false,
  restored = false;
const progress = [];
const cachedExtensions = output + "/extension-cache";
const official = (name) =>
  ["vue.volar-", "llvm-vs-code-extensions.vscode-clangd-", "rust-lang.rust-analyzer-"].some(
    (prefix) => name.toLowerCase().startsWith(prefix),
  );
await mkdir(cachedExtensions, { recursive: true });
for (const entry of await readdir(cachedExtensions, { withFileTypes: true })) {
  if (entry.isDirectory() && official(entry.name))
    await cp(
      cachedExtensions + "/" + entry.name,
      qaRoot + "/editor-extensions/extensions/" + entry.name,
      { recursive: true },
    );
}
let relaunch = false,
  uiCommand = null,
  uiResult = null;
let done = new Promise((resolve) => (finish = resolve));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "GET") {
    if (req.url === "/ui") {
      const value = uiCommand;
      uiCommand = null;
      return res.end(JSON.stringify(value));
    }
    if (req.url === "/ui-result") return res.end(JSON.stringify(uiResult));
    if (shortcutsOnly && req.url === "/clipboard-read/" + clipboardToken)
      return res.end(
        JSON.stringify(
          (await exec("/usr/bin/pbpaste", [], { maxBuffer: 16 * 1024 * 1024, env: clipboardEnv }))
            .stdout,
        ),
      );
    res.setHeader("content-type", "application/json");
    return res.end(
      JSON.stringify(req.url === "/hang" ? hang : { installed, tested, restored, relaunch }),
    );
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  try {
    const value = JSON.parse(body);
    if (shortcutsOnly && req.url === "/clipboard-seed/" + clipboardToken) {
      const text = "Lumo clipboard 中文\nsecond line";
      await writeClipboard(text);
      return res.end(JSON.stringify(text));
    }
    if (req.url === "/capture") {
      assert.match(value.name, /^[a-z0-9-]+$/);
      assert.ok(value.source.startsWith("data:image/png;base64,"));
      await writeFile(
        output + "/" + value.name + "-native.png",
        Buffer.from(value.source.split(",")[1], "base64"),
      );
      res.end("ok");
      return;
    }
    if (req.url === "/ui-command") {
      uiCommand = value;
      uiResult = null;
    } else if (req.url === "/ui-result") uiResult = value;
    else if (req.url === "/done") finish(value);
    else {
      progress.push(value);
      console.log(JSON.stringify(value));
      if (value.check === "restart-for-extensions") installed = true;
      if (value.check === "checks-finished") {
        tested = true;
        hang = true;
      }
      if (value.check === "hang-started") hang = false;
      if (value.check === "restored-after-fault") restored = true;
      if (value.check === "failed") finish({ passed: false, ...value });
      if (value.capture && child) {
        assert.equal(child.exitCode, null, "QA application exited before capture");
        assert.equal(child.signalCode, null, "QA application was terminated before capture");
        const { stdout } = await exec("swift", [output + "/window-id.swift", String(child.pid)]);
        assert.match(stdout.trim(), /^\d+$/, "QA application window is unavailable for capture");
        try {
          await exec("screencapture", [
            "-x",
            "-l" + stdout.trim(),
            output + "/" + value.capture + ".png",
          ]);
        } catch (error) {
          if (!String(error.stderr).includes("could not create image from window")) throw error;
          const skipped = {
            check: "capture-unavailable",
            capture: value.capture,
            reason:
              "Window is on another macOS Space or minimized; live application and native assertions continue.",
          };
          progress.push(skipped);
          console.log(JSON.stringify(skipped));
        }
      }
    }
    res.end("ok");
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
    finish({ passed: false, error: String(error) });
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = "http://127.0.0.1:" + server.address().port;
await writeFile(
  project + "/src/App.vue",
  '<script setup lang="ts">\nimport Counter from "./Counter.vue";\nconst item = { title: "hello", count: 1 };\nitem.\n</script>\n<template><Counter :count="item.count" /></template>',
);
await writeFile(
  project + "/src/Counter.vue",
  '<script setup lang="ts">\ndefineProps<{count: number}>();\n</script>\n<template><span>{{ count }}</span></template>',
);
await writeFile(
  project + "/src/main.cpp",
  "struct Item { int count; bool enabled; };\nint main() { Item item; item. }\n",
);
await writeFile(
  project + "/src/lib.rs",
  "struct Item { count: u32, title: u32 }\npub fn sample() { let item = Item { count: 1, title: 2 }; item. }\n",
);
await writeFile(
  project + "/Cargo.toml",
  '[package]\nname = "lumo_editor_qa"\nversion = "0.1.0"\nedition = "2021"\n',
);
await mkdir(project + "/.vscode", { recursive: true });
await writeFile(
  project + "/.vscode/settings.json",
  JSON.stringify({
    "clangd.path": "/usr/bin/clangd",
    "rust-analyzer.checkOnSave": false,
  }),
);
await writeFile(
  project + "/tsconfig.json",
  JSON.stringify({
    compilerOptions: {
      strict: true,
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      lib: ["ES2022", "DOM"],
    },
    include: ["src/**/*.vue"],
  }),
);
await writeFile(
  project + "/README.md",
  "# Editor preview\n\nPreview remains available with extensions.\n",
);
await writeFile(project + "/readme.txt", "Lumo extension host acceptance workspace\n".repeat(300));
if (legacyLayout) {
  const user =
    qaRoot +
    "/editor-extensions/workspaces/" +
    createHash("sha256").update(workspace).digest("hex") +
    "/User";
  await mkdir(user, { recursive: true });
  await writeFile(
    user + "/settings.json",
    JSON.stringify({
      "workbench.experimental.modernUI": true,
      "workbench.layoutControl.enabled": true,
      "workbench.startupEditor": "none",
      "workbench.editor.showTabs": "none",
      "workbench.activityBar.location": "hidden",
      "workbench.statusBar.visible": false,
      "window.menuBarVisibility": "hidden",
      "window.commandCenter": false,
      "window.customTitleBarVisibility": "never",
      "workbench.editor.editorActionsLocation": "hidden",
      "workbench.secondarySideBar.defaultVisibility": "hidden",
      "workbench.colorTheme": "Default Light+",
      "editor.minimap.enabled": false,
      "editor.fontSize": 13,
      "extensions.autoUpdate": false,
      "chat.disableAIFeatures": true,
      "git.enabled": false,
    }),
  );
}
await writeFile(
  project + "/sample.png",
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1sAAAAASUVORK5CYII=",
    "base64",
  ),
);
await writeFile(
  output + "/window-id.swift",
  "import CoreGraphics\nimport Foundation\nlet pid=Int(CommandLine.arguments[1])!\nlet rows=CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]\nif let row=rows.first(where:{($0[kCGWindowOwnerPID as String] as? Int)==pid && ($0[kCGWindowLayer as String] as? Int)==0}) {print(row[kCGWindowNumber as String]!)}",
);
const extension = output + "/qa-extension/extension";
await mkdir(extension, { recursive: true });
await copyFile(resolve("scripts/fixtures/editor-extension-qa.cjs"), extension + "/extension.cjs");
await writeFile(
  extension + "/package.json",
  JSON.stringify({
    name: "extension-runtime-qa",
    publisher: "lumo",
    version: "1.0.0",
    engines: { vscode: "^1.88.0" },
    main: "./extension.cjs",
    activationEvents: ["*"],
  }),
);
await writeFile(
  extension + "/qa.json",
  JSON.stringify({
    endpoint,
    runtime,
    uiOnly,
    profile:
      qaRoot +
      "/editor-extensions/workspaces/" +
      createHash("sha256").update(project).digest("hex"),
  }),
);
const vsix = output + "/qa-extension.vsix";
await exec("python3", [
  "-c",
  'import zipfile,pathlib,sys\nroot=pathlib.Path(sys.argv[1])\nwith zipfile.ZipFile(sys.argv[2],"w") as z:\n for p in root.rglob("*"):\n  if p.is_file(): z.write(p,p.relative_to(root).as_posix())',
  output + "/qa-extension",
  vsix,
]);
const liveExtension = output + "/live-extension/extension";
await mkdir(liveExtension, { recursive: true });
await writeFile(
  liveExtension + "/package.json",
  JSON.stringify({
    name: "editor-capability-qa",
    publisher: "lumo",
    version: "1.0.0",
    engines: { vscode: "^1.88.0" },
    main: "./extension.cjs",
    activationEvents: ["*"],
  }),
);
await writeFile(
  liveExtension + "/extension.cjs",
  `const vscode=require('vscode');exports.activate=context=>{context.subscriptions.push(vscode.languages.registerCompletionItemProvider('plaintext',{provideCompletionItems(){return [new vscode.CompletionItem('__LUMO_LIVE_EXTENSION__',vscode.CompletionItemKind.Keyword)]}}));};`,
);
const liveVsix = output + "/live-extension.vsix";
await exec("python3", [
  "-c",
  'import zipfile,pathlib,sys\nroot=pathlib.Path(sys.argv[1])\nwith zipfile.ZipFile(sys.argv[2],"w") as z:\n for p in root.rglob("*"):\n  if p.is_file(): z.write(p,p.relative_to(root).as_posix())',
  output + "/live-extension",
  liveVsix,
]);
await writeFile(
  output + "/index.html",
  '<meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}#viewer{position:absolute;left:24px;top:100px;right:24px;bottom:24px}#pulse{position:absolute;top:36px;left:100px;font:14px system-ui}</style><div id="root"></div><script type="module" src="/test.tsx"></script>',
);
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{FileWorkbench}from'./apps/desktop/src/components/FileWorkbench';import{useToolDock}from'./apps/desktop/src/lib/tool-dock';import{extensionHostForViewer,editorExtensionsEnabled,setEditorExtensionsEnabled}from'./apps/desktop/src/lib/editor-extensions';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';import'${resolve("packages/ui/style.less")}';
const invoke=window.__TAURI_INTERNALS__.invoke,endpoint=${JSON.stringify(endpoint)},cwd=${JSON.stringify(workspace)};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));const assert=(condition,message)=>{if(!condition)throw Error(message)};
const report=async value=>{if(value.capture&&window.__qaSnapshotId){const source=await invoke('editor_extensions_snapshot',{id:window.__qaSnapshotId,width:1400}).catch(()=>null);if(source)await fetch(endpoint+'/capture',{method:'POST',body:JSON.stringify({name:value.capture,source})});}return fetch(endpoint+'/native',{method:'POST',body:JSON.stringify(value)});};
const wait=async(fn,label,limit=300)=>{for(let i=0;i<limit;i++){if(await fn())return;await sleep(100)}throw Error('Timeout '+label)};
const gaps=[];let last=performance.now(),ticks=0;setInterval(()=>{const now=performance.now();gaps.push(now-last);last=now;document.querySelector('#pulse')?.replaceChildren('客户端界面运行中 · '+(++ticks));},20);
const action=(id,action,args={})=>invoke('editor_extensions_action',{id,action,args});
document.documentElement.dataset.theme='dark';document.documentElement.style.colorScheme='dark';
(async()=>{try{
 await report({check:'fixture-version',run:"fresh-entry-4"});
 await invoke('plugin:window|set_focus',{label:'main'});
 window.__qaState={...initial,workspaces:[{id:'qa-project',name:'QA',path:cwd}],sessions:[{id:'qa',name:'QA',workspaceId:'qa-project',directory:cwd,permissionMode:'full',messages:[],status:'idle',created:Date.now()}],activeSession:'qa',notify:message=>report({check:'notice',message}),save:async()=>{},update:()=>{}};
 await invoke('save_state',{snapshot:window.__qaState});
 const resuming=(await fetch(endpoint+'/state').then(r=>r.json())).relaunch;
 if(!resuming)setEditorExtensionsEnabled(cwd,${progressive});else assert(editorExtensionsEnabled(cwd),'extension preference was lost across a complete app restart');
 const dock=useToolDock.getState();dock.activateContext('qa');dock.openFile({cwd,sessionId:'qa',path:resuming?'src/App.vue':${JSON.stringify(startupOnly ? "README.md" : "readme.txt")}});
 const viewerId=useToolDock.getState().activeId;let id;const hostId=()=>extensionHostForViewer(viewerId);
 function App(){const tab=useToolDock(state=>state.tabs.find(tab=>tab.id===viewerId));const [mounted,setMounted]=React.useState(true);window.__qaMount=setMounted;return <><div id="pulse"/><div id="viewer">{mounted&&<FileWorkbench cwd={cwd} tab={tab}/>}</div></>};createRoot(document.getElementById('root')).render(<App/>);
 const startedAt=performance.now();
 if(!resuming&&!${progressive}){await wait(()=>document.querySelector('[aria-label="安装和管理 VS Code 扩展"]'),'extension entry');document.querySelector('[aria-label="安装和管理 VS Code 扩展"]').click();await sleep(100);document.querySelector('[aria-label="安装和管理 VS Code 扩展"]').click();}
 await wait(()=>window.__qaBasicEditor?.getValue().length>0,'file shown before extensions',100);
 const firstFileMs=performance.now()-startedAt;
 assert(firstFileMs<2500,'file display is still gated by extension startup: '+firstFileMs);
 assert(!document.querySelector('.workspace-extension-editor')||document.querySelector('.workspace-extension-editor').hidden,'extension preparation covered the file');
 await report({check:'first-file-visible',milliseconds:firstFileMs,resuming,capture:resuming?'resume-file-first':'file-first'});
 let fastEditor;
 if (${progressive} && !resuming) {
   await wait(()=>window.__qaBasicEditor.getRawOptions().readOnly===false,'basic editor permission');
   fastEditor=window.__qaBasicEditor;fastEditor.focus();
   fastEditor.executeEdits('qa',[{range:{startLineNumber:1,startColumn:1,endLineNumber:1,endColumn:1},text:'// Edited during extension startup\\n'}]);
   fastEditor.setSelection({selectionStartLineNumber:20,selectionStartColumn:4,positionLineNumber:21,positionColumn:9,startLineNumber:20,startColumn:4,endLineNumber:21,endColumn:9});
   fastEditor.setScrollTop(fastEditor.getTopForLineNumber(18),1);
   await wait(()=>fastEditor.getVisibleRanges()[0]?.startLineNumber>=18,'basic scroll position');
   document.querySelector('.workspace-code textarea').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
 }
 if (${missingBridge}) {
   await wait(()=>hostId(),'background host registration');id=hostId();let failure;
   await wait(async()=>{failure=await invoke('editor_extensions_status',{id});return failure.state?.phase==='stopped'},'bounded background startup failure',650);
   assert(failure.state.message.includes('扩展连接超时'),'missing startup failure reason');
   assert(document.querySelector('.workspace-file-editor:not([hidden])'),'failure hid the file');
   await report({check:'startup-timeout-keeps-file',message:failure.state.message,capture:'startup-timeout'});
   document.querySelector('[aria-label="安装和管理 VS Code 扩展"]').click();
   await wait(()=>hostId()&&hostId()!==id,'background retry starts fresh host');
   const retryId=hostId();window.__qaMount(false);await sleep(1000);
   const retry=await invoke('editor_extensions_status',{id:retryId});assert(retry.installed===true,'retry removed the cached runtime');
   await report({check:'startup-retry-cancel',cached:true});
   await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,missingBridge:true})});return;
 }
 let polls=0;await wait(async()=>{id=hostId();if(!id){if(++polls%100===0)await report({check:'missing-host',html:document.querySelector('#viewer')?.innerHTML.slice(0,3000)});return false;}const state=await invoke('editor_extensions_status',{id});if(++polls%100===0)await report({check:'startup-status',id,state});return state.state?.phase==='ready'},'native extension host',900);
 if (${progressive} && !resuming) {
   assert(document.querySelector('.workspace-file-editor:not([hidden])'),'background ready discarded the basic editor');
   assert(fastEditor.getValue().includes('Edited during extension startup'),'background ready discarded edits');
   document.querySelector('.workspace-file-header [aria-label="保存文件"]').click();
   await wait(()=>!useToolDock.getState().tabs.find(tab=>tab.id===viewerId).files[0].dirty,'save startup draft');
   assert(document.querySelector('.workspace-file-editor:not([hidden])'),'handoff interrupted composition');
   document.querySelector('.workspace-code textarea').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
   document.querySelector('[aria-label="调整查看器布局"]').click();await sleep(800);
   assert(document.querySelector('.workspace-file-editor:not([hidden])')&&document.querySelector('.file-layout-customizer'),'handoff interrupted an open layout panel');
   document.querySelector('[aria-label="完成布局调整"]').click();
   await report({check:'startup-edit-composition-and-overlay-preserved'});
 }
 await wait(()=>document.querySelector('.workspace-extension-editor')?.hidden===false,'silent extension handoff',150);
 window.__qaSnapshotId=id;const before=await invoke('editor_extensions_status',{id});assert(before.serverPid!==${"childPID"},'server shares main PID');assert(before.state.pid!==before.serverPid,'extensions share server process');
 await wait(()=>document.querySelector('[aria-label="安装和管理 VS Code 扩展"]')?.disabled===false,'frontend ready after dropped event');
 assert(window.__qaDroppedReady===true,'readiness event was not dropped by fixture');
 await report({check:'cached-startup-ready',milliseconds:performance.now()-startedAt,cachedInstall:${cachedInstall},workspace:cwd,droppedReadyRecovered:true});
 await wait(()=>window.__qaStatusReleased===true,'delayed startup snapshot',200);await sleep(100);
 assert(document.querySelector('[aria-label="安装和管理 VS Code 扩展"]')?.disabled===false,'stale startup snapshot reverted the ready interface');
 await report({check:'stale-startup-snapshot-ignored'});
 await report({check:'native-process-isolation',...before,capture:'editor-ready'});
 const versions=diagnostics=>diagnostics.extensions.filter(item=>['Vue.volar','llvm-vs-code-extensions.vscode-clangd','rust-lang.rust-analyzer'].includes(item.id)).map(({id,version})=>({id,version})).sort((a,b)=>a.id.localeCompare(b.id));
 if(resuming){
   await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.active==='src/App.vue'},'automatically restored editor file',200);
   let diagnostics;await wait(async()=>{diagnostics=await action(id,'diagnostics');return diagnostics.extensions.find(item=>item.id==='Vue.volar')?.active},'installed Vue activation after relaunch');
   const extensionVersions=versions(diagnostics);assert(extensionVersions.length===3,'installed extensions were lost across app restart');
   assert(!document.querySelector('.workspace-file-editor:not([hidden])'),'relaunch opened the basic editor');
   await report({check:'app-relaunch-editor',extensionVersions,capture:'editor-resumed'});
   await invoke('editor_extensions_close',{id});
   await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,relaunched:true,extensionVersions,serverPid:before.serverPid,extensionHostPid:before.state.pid})});return;
 }
 if (${startupOnly}) { await invoke('editor_extensions_close',{id});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,startupOnly:true,serverPid:before.serverPid,extensionHostPid:before.state.pid})});return; }
 const bridgeReply=await action(id,'install',{path:${JSON.stringify(vsix)}});assert(Number.isInteger(bridgeReply.command),'bridge omitted its command acknowledgement');
 await sleep(500);
 const qaAction=async action=>{const nonce=crypto.randomUUID();await fetch(endpoint+'/ui-command',{method:'POST',body:JSON.stringify({nonce,action})});let reply;await wait(async()=>{reply=await fetch(endpoint+'/ui-result').then(r=>r.json());return reply?.error||reply?.nonce===nonce},action+' UI fixture',200);if(reply.error)throw Error(reply.error);return reply.result;};
 if(${notificationsOnly}) {
   const fileBefore=await qaAction('inspect'),origin=(await invoke('editor_extensions_inspect',{id})).timeOrigin;
   await qaAction('notifications');
   const contained=async label=>{
     let observed;
     await wait(async()=>{
       observed=await invoke('editor_extensions_inspect',{id});
       const editor=observed.containers.find(node=>String(node.class).includes('part editor'));
       const notes=observed.notifications.filter(node=>node.width>0&&node.height>0&&node.display!=='none');
       return editor&&notes.length&&notes.every(node=>node.x>=editor.x&&node.y>=editor.y&&node.x+node.width<=editor.x+editor.width+1&&node.y+node.height<=editor.y+editor.height+1&&node.scrollWidth<=node.clientWidth+1);
     },label+' notifications stay inside the visible editor',100);
     assert(observed.notifications.some(node=>node.text.includes('工作区文件')),'notification text missing');
     const actions=observed.notifications.filter(node=>node.width>0&&node.display!=='none').flatMap(node=>node.actions).filter(node=>node.width>0&&node.height>0&&node.visibility==='visible'&&Number(node.opacity)>0);
     assert(actions.some(node=>node.hit),'notification controls are not reachable');
     await report({check:'native-notifications-'+label,notifications:observed.notifications,editor:observed.containers.find(node=>String(node.class).includes('part editor')),capture:'notifications-'+label});
   };
   await sleep(400);await contained('files-right');
   document.querySelector('[aria-label="调整项目文件列表宽度"]').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}));
   await sleep(250);await contained('files-wide');
   document.querySelector('[aria-label="折叠文件列表"]').click();
   await wait(()=>document.querySelector('.workspace-file-sidebar').classList.contains('is-collapsed'),'collapse file list');
   await contained('files-collapsed');
   document.querySelector('[aria-label="展开文件列表"]').click();
   document.querySelector('[aria-label="打开项目终端"]').click();
   await wait(()=>window.__qaTerminals?.size===1,'terminal opens below notifications');
   await contained('terminal');
   const box=document.querySelector('#viewer');box.style.width='640px';box.style.right='auto';
   await sleep(300);await contained('narrow');
   document.documentElement.dataset.theme='light';document.documentElement.style.colorScheme='light';
   await action(id,'theme',{dark:false});await qaAction('notification-center');
   await sleep(300);await contained('center');
   const fileAfter=await qaAction('inspect'),after=await invoke('editor_extensions_inspect',{id});
   await report({check:'notification-editor-preserved',sameOrigin:origin===after.timeOrigin,sameText:fileBefore.text===fileAfter.text,beforeSelection:fileBefore.selection,afterSelection:fileAfter.selection});
   assert(origin===after.timeOrigin&&fileBefore.text===fileAfter.text,'notification layouts recreated or changed the editor');
   await invoke('editor_extensions_close',{id});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,notificationsOnly:true,uiOnly:true})});return;
 }
 if(${resizeOnly}) {
   const fileBefore=await qaAction('inspect');
   const origin=(await invoke('editor_extensions_inspect',{id})).timeOrigin;
   document.querySelector('[aria-label="打开项目终端"]').click();
   await wait(()=>window.__qaTerminals?.size===1,'terminal ready for live resize');
   const terminal=document.querySelector('.workspace-inline-terminal'),manager=terminal.querySelector('.terminal-manager');
   const shellId=terminal.querySelector('.terminal-session').dataset.terminalId,shell=window.__qaTerminals.get(shellId);
   const initialRows=shell.rows;
   const handle=terminal.querySelector('[aria-label="调整项目终端高度"]');
   const traceStart=window.__qaEditorTrace.length,paintStart=(await invoke('editor_extensions_inspect',{id})).paintFrames.at(-1).time;
   const aligned=async(passthrough=false)=>{
     const box=terminal.getBoundingClientRect(),toolbar=manager.querySelector('.terminal-manager-toolbar').getBoundingClientRect(),host=document.querySelector('.extension-native-host').getBoundingClientRect();
     assert(Math.abs(toolbar.top-box.top-1)<=1,'terminal toolbar detached from the dragged boundary');
     const state=await invoke('editor_extensions_inspect',{id});
     const editor=state.containers.find(node=>String(node.class).includes('part editor'));
     const desired=document.querySelector('.workspace-viewer').getBoundingClientRect(),screen=terminal.querySelector('.xterm-screen').getBoundingClientRect();
     assert(screen.top>=toolbar.bottom&&screen.top-toolbar.bottom<=12,'terminal content did not follow the toolbar');
     assert(state.sashes.some(sash=>String(sash.class).includes('horizontal'))&&state.sashes.every(sash=>sash.visibility==='hidden'&&sash.pointerEvents==='none'),'native layout sash can still intercept terminal dragging');
     const edge=handle.getBoundingClientRect(),hit=document.elementFromPoint(edge.x+edge.width/2,edge.y+1);
     assert(passthrough?hit?.matches('.resize-shield'):(hit===handle||handle.contains(hit)),'upper edge does not hit the project terminal resize handle or its drag shield: '+JSON.stringify({passthrough,hit:hit?.outerHTML.slice(0,250),edge:{x:edge.x,y:edge.y,width:edge.width,height:edge.height}}));
     return editor&&Math.abs(editor.width-desired.width)<=2&&Math.abs(host.y+editor.y+editor.height-box.top)<=1&&state.native?.separatorPassesThrough&&state.native.terminalPassesThrough&&state.native.inputPassthrough===passthrough&&(!passthrough||state.native.editorPassesThrough);
   };
   await wait(()=>aligned(),'initial terminal boundary');
   const pointer=71,edge=handle.getBoundingClientRect(),pointerX=edge.x+edge.width/2,pointerY=edge.y+1;
   const capture=handle.setPointerCapture;handle.setPointerCapture=()=>{};
   handle.dispatchEvent(new PointerEvent('pointerdown',{pointerId:pointer,pointerType:'mouse',bubbles:true,button:0,buttons:1,clientX:pointerX,clientY:pointerY}));
   await wait(()=>aligned(true),'native drag input passes through while pixels remain live');
   const movingSamples=[];let moving=true;
   const sampleMoving=(async()=>{
     while(moving) {
       const before=terminal.getBoundingClientRect().top;
       const state=await invoke('editor_extensions_inspect',{id,geometryOnly:true});
       const after=terminal.getBoundingClientRect().top,host=document.querySelector('.extension-native-host').getBoundingClientRect();
       const editor=state.containers.find(node=>String(node.class).includes('part editor'));
       const error=value=>Math.max(Math.min(before,after)-value,value-Math.max(before,after),0);
       movingSamples.push({code:error(host.y+editor.y+editor.height),mask:error(host.bottom-state.native.terminalHeight+3),before,after,editorBottom:host.y+editor.y+editor.height});
       await sleep(8);
     }
   })();
   const motionFrames=[{time:performance.now(),wallTime:Date.now(),top:terminal.getBoundingClientRect().top}];
   for(let i=0;i<128;i++) {
     const step=i%32,distance=(step<16?step+1:31-step)*16;
     window.dispatchEvent(new PointerEvent('pointermove',{pointerId:pointer,pointerType:'mouse',bubbles:true,buttons:1,clientX:pointerX,clientY:pointerY-distance}));
     motionFrames.push(await new Promise(resolve=>requestAnimationFrame(time=>resolve({time,wallTime:Date.now(),top:terminal.getBoundingClientRect().top}))));
   }
   moving=false;await sampleMoving;
   const painted=await invoke('editor_extensions_inspect',{id}),host=document.querySelector('.extension-native-host').getBoundingClientRect();
   const nativeFrames=painted.paintFrames.filter(frame=>frame.wallTime>=motionFrames[0].wallTime&&frame.wallTime<=motionFrames.at(-1).wallTime);
   const frameGaps=nativeFrames.map(frame=>{
     let i=motionFrames.findLastIndex(main=>main.wallTime<=frame.wallTime);
     const range=motionFrames.slice(Math.max(0,i-1),i+2).map(main=>main.top);
     const bottom=host.y+frame.y+frame.height;
     return Math.max(Math.min(...range)-bottom,bottom-Math.max(...range),0);
   });
   const sorted=frameGaps.sort((a,b)=>a-b);
   const frameTimes=motionFrames.slice(1).map((frame,i)=>frame.time-motionFrames[i].time).sort((a,b)=>a-b);
   const dragMetrics={check:'native-continuous-terminal-drag',frames:motionFrames.length-1,samples:nativeFrames.length,maxCodeGap:Math.max(...sorted),p95CodeGap:sorted[Math.floor(sorted.length*.95)],maxMaskGap:Math.max(...movingSamples.map(frame=>frame.mask)),p95FrameMs:frameTimes[Math.floor(frameTimes.length*.95)]};
   await report(dragMetrics);
   await report({check:'native-continuous-terminal-samples',samples:movingSamples,motionFrames,nativeFrames});
   assert(nativeFrames.length>=64&&dragMetrics.maxCodeGap<=18&&dragMetrics.p95CodeGap<=2&&dragMetrics.maxMaskGap<=17&&dragMetrics.p95FrameMs<35,'continuous terminal drag exceeded one frame of layout lag: '+JSON.stringify(dragMetrics));
   for(const key of ['ArrowUp','ArrowUp','ArrowUp','ArrowDown','ArrowDown','ArrowUp']) {
     handle.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));await sleep(25);
   }
   await wait(()=>aligned(true),'terminal boundary follows rapid height changes');
   assert(shell.rows>initialRows,'terminal rows did not grow with its container');
   assert(window.__qaPresented&&!document.querySelector('.extension-native-host').hasAttribute('data-mirrored'),'terminal resizing froze the editor');
   await report({check:'native-terminal-live-drag',height:terminal.getBoundingClientRect().height,rows:shell.rows,capture:'terminal-live-drag'});
   window.dispatchEvent(new PointerEvent('pointerup',{pointerId:pointer,pointerType:'mouse',bubbles:true,button:0,buttons:0,clientX:pointerX,clientY:pointerY}));handle.setPointerCapture=capture;
   await wait(()=>aligned(),'native input restored after drag');
   const timings=[];
   for(let i=0;i<6;i++) {
     const start=performance.now();
     document.querySelector('.workspace-files-toggle').click();
     await wait(()=>aligned(),'terminal and code aligned after file sidebar toggle');
     timings.push(Math.round(performance.now()-start));
     assert(terminal===document.querySelector('.workspace-inline-terminal')&&shell===window.__qaTerminals.get(shellId),'sidebar toggle recreated the terminal');
   }
   const final=await invoke('editor_extensions_inspect',{id}),fileAfter=await qaAction('inspect');
   const frames=final.paintFrames.filter(frame=>frame.time>paintStart);
   assert(frames.length>5&&frames.every(frame=>frame.lines&&!frame.panelVisible&&!frame.sidebarVisible),'native explorer/output appeared during terminal/sidebar resize');
   assert(final.timeOrigin===origin&&fileAfter.text===fileBefore.text,'resize reloaded or changed the editor');
   assert(window.__qaEditorTrace.slice(traceStart).every(call=>call.command!=='editor_extensions_snapshot'&&(call.command!=='editor_extensions_layout'||call.args.visible&&!call.args.mirror)&&(call.command!=='editor_extensions_action'||call.args.action!=='open')),'resize captured, parked or reopened the editor');
   await report({check:'native-sidebar-resize-aligned',frames:frames.length,toggleMilliseconds:timings,capture:'sidebar-terminal-aligned'});
   document.querySelector('[aria-label="收起项目终端"]').click();
   await invoke('editor_extensions_close',{id});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,resizeOnly:true})});return;
 }
 if(${diffOnly}) {
   const origin=(await invoke('editor_extensions_inspect',{id})).timeOrigin;
   for(const [name,args,expected] of [
     ['deleted',{path:'src/deleted-preview.js',original:'// deleted source\\nexport const before = true;\\n'},''],
     ['historical',{path:'src/deleted-preview.js',original:'// historical before\\n',modified:'// historical after\\n'},'// historical after\\n'],
     ['empty-history',{path:'src/deleted-preview.js',original:'',modified:''},''],
   ]) {
     await action(id,'open',args);
     const diff=await qaAction('diff-inspect');
     assert(diff.original===args.original&&diff.modified===expected,'wrong diff contents for '+name+': '+JSON.stringify(diff));
     assert(diff.originalScheme==='lumo-comparison'&&diff.modifiedScheme==='lumo-comparison','missing file diff used the deleted disk path');
     const layout=await invoke('editor_extensions_inspect',{id});
     assert(!/cannot open vscode-remote|无法解析不存在的文件/.test(layout.text),'deleted diff raised a missing-file notification');
     assert(layout.timeOrigin===origin,'opening a diff reloaded the workbench');
     await report({check:'native-diff-'+name,...diff});
   }
   await action(id,'open',{path:'readme.txt'});
   const before=await qaAction('inspect');
   await qaAction('draft');
   const draft=await qaAction('inspect');
   await action(id,'open',{path:'readme.txt',original:before.text});
   const diff=await qaAction('diff-inspect');
   assert(diff.original===before.text&&diff.modified===draft.text&&diff.dirty,'existing diff lost its unsaved working content');
   await report({check:'native-diff-preserves-existing-draft',dirty:diff.dirty});
   await action(id,'open',{path:'readme.txt'});await qaAction('undo');
   await invoke('editor_extensions_close',{id});
   await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,diffOnly:true})});return;
 }
 if(${shortcutsOnly}) {
   for(const modifier of ['command','control']) {
     const edit=await qaAction('keyboard-focus');
     const layout=window.__qaEditorTrace.findLast(call=>call.command==='editor_extensions_layout'&&call.args.visible&&!call.args.mirror).args;
     await invoke('plugin:window|set_focus',{label:'main'});
     await invoke('editor_extensions_layout',{...layout,focus:true});
     const key=letter=>invoke('editor_extensions_key',{id,key:modifier+'-'+letter});
     await key('a');
     await wait(async()=>(await qaAction('inspect')).selectedText===edit.before,modifier+' select all');
     await key('c');
     const clipboard=()=>fetch(endpoint+'/clipboard-read/'+${JSON.stringify(clipboardToken)}).then(response=>response.json());
     await wait(async()=>(await clipboard())===edit.before,modifier+' copy');
     await key('x');
     await wait(async()=>(await qaAction('inspect')).text==='',modifier+' cut');
     assert(await clipboard()===edit.before,'cut did not copy selection');
     await key('z');
     await wait(async()=>(await qaAction('inspect')).text===edit.before,modifier+' undo cut');
     const pasted=await fetch(endpoint+'/clipboard-seed/'+${JSON.stringify(clipboardToken)},{method:'POST',body:'{}'}).then(response=>response.json());
     assert(await clipboard()===pasted,'native clipboard fixture did not store Unicode text');
     await key('a');
     await wait(async()=>(await qaAction('inspect')).selectedText===edit.before,modifier+' select all before paste');
     await key('v');
     await sleep(300);
     const pasteState=await qaAction('inspect');
     await report({check:'native-paste-observed',modifier,expectedLength:pasted.length,length:pasteState.text.length,start:pasteState.text.slice(0,90),selectedLength:pasteState.selectedText.length});
     await wait(async()=>(await qaAction('inspect')).text===pasted,modifier+' multiline Unicode paste');
     await key('s');
     await wait(async()=>!(await qaAction('inspect')).dirty,modifier+' save pasted file');
     await key('z');
     await wait(async()=>(await qaAction('inspect')).text===edit.before,modifier+' undo paste');
     await key('shift-z');
     await wait(async()=>(await qaAction('inspect')).text===pasted,modifier+' redo paste');
     await key('z');
     await wait(async()=>(await qaAction('inspect')).text===edit.before,modifier+' restore file');
     if(modifier==='control') {
       await key('y');
       await wait(async()=>(await qaAction('inspect')).text===pasted,'Control+Y redo');
       await key('z');
       await wait(async()=>(await qaAction('inspect')).text===edit.before,'Control+Z after Control+Y');
     }
     await key('s');
     await wait(async()=>!(await qaAction('inspect')).dirty,modifier+' save restored file');
     await key('f');
     await wait(async()=>(await invoke('editor_extensions_inspect',{id})).focused?.ariaLabel==='查找',modifier+' find');
     if(modifier==='control') {
       await qaAction('keyboard-focus');await key('h');
       await wait(async()=>['查找','替换'].includes((await invoke('editor_extensions_inspect',{id})).focused?.ariaLabel),'Control+H replace');
     }
     await report({check:'native-edit-shortcuts',modifier,all:true,copy:true,cut:true,paste:true,undo:true,redo:true,save:true,find:true,replace:modifier==='control'});
   }
   await invoke('editor_extensions_close',{id});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,shortcutsOnly:true})});return;
 }
 if(${undoOnly}) {
   window.__qaHoverOnly=${hoverOnly};
   for(const modifier of (window.__qaHoverOnly ? [] : ['command','control'])) {
     const edit=await qaAction('keyboard-focus');edit.after=edit.before+'b';
     const layout=window.__qaEditorTrace.findLast(call=>call.command==='editor_extensions_layout'&&call.args.visible&&!call.args.mirror).args;
     await invoke('plugin:window|set_focus',{label:'main'});
     await invoke('editor_extensions_layout',{...layout,focus:true});
     await sleep(150);
     await invoke('editor_extensions_key',{id,key:'input-b'});
     let typed;await wait(async()=>{typed=await qaAction('inspect');return typed.text!==edit.before},'native typing from an actual key event');
     await report({check:'native-typing',modifier,beforeLength:edit.before.length,afterLength:typed.text.length,beforeTail:edit.before.slice(-80),afterTail:typed.text.slice(-80),selection:typed.selection,focus:(await invoke('editor_extensions_inspect',{id})).focused});
     assert(typed.text===edit.after,'native input did not type at the requested end position');
     await wait(()=>document.querySelector('.workspace-file-tab [aria-label="有未保存的修改"]'),'native dirty indicator');
     await invoke('editor_extensions_key',{id,key:modifier+'-z'});
     let undone=false,undoState;
     for(let i=0;i<12;i++){undoState=await qaAction('inspect');if(undoState.text===edit.before){undone=true;break;}await sleep(80);}
     const undoLayout=await invoke('editor_extensions_inspect',{id});
     await report({check:'native-keyboard-undo',modifier,undone,baseline:${undoBaseline},afterLength:undoState.text.length,afterTail:undoState.text.slice(-80),focused:undoLayout.focused,hasFocus:undoLayout.hasFocus});
     if(!undone) {
       if(!${undoBaseline})throw Error(modifier+'+Z did not undo editor text');
       await qaAction('undo');
     } else {
       await invoke('editor_extensions_key',{id,key:modifier+'-shift-z'});
       await wait(async()=>(await qaAction('inspect')).text===edit.after,'native '+modifier+' redo');
       await qaAction('undo');
     }
     const history=await qaAction('inspect');
     await report({check:'native-undo-history',modifier,dirty:history.dirty,sameText:history.text===edit.before,tail:history.text.slice(-50),state:(await invoke('editor_extensions_status',{id})).state,dockDirty:useToolDock.getState().tabs.find(tab=>tab.id===viewerId).files.filter(file=>file.dirty).map(file=>file.path)});
     await wait(()=>!document.querySelector('.workspace-file-dirty'),'clear native dirty indicator after undo');
   }
   await report({check:'native-undo-clean-state',capture:'native-undo-clean'});
   useToolDock.getState().openFile({cwd,sessionId:'qa',path:'readme.txt',diff:true});
   await wait(()=>document.querySelector('.workspace-file-editor:not([hidden]) .workspace-code-shell[data-editor-view=diff]'),'initial diff toolbar');
   const headerNode=document.querySelector('.workspace-viewer-header');
   const modeNodes=[...document.querySelectorAll('.workspace-view-modes button')];
   const headerWidth=headerNode.getBoundingClientRect().width;
   const headerFrames=[];let samplingHeader=true;
   const sampleHeader=()=>{headerFrames.push({same:document.querySelector('.workspace-viewer-header')===headerNode,modes:modeNodes.every(node=>node.isConnected&&node.getBoundingClientRect().width>0),width:headerNode.getBoundingClientRect().width});if(samplingHeader)requestAnimationFrame(sampleHeader)};sampleHeader();
   for(const path of ['package.json','Cargo.toml','readme.txt']) {
     useToolDock.getState().openFile({cwd,sessionId:'qa',path,diff:true});
     await wait(()=>document.querySelector('.workspace-file-tab[data-selected=true]')?.textContent.includes(path)&&document.querySelector('.workspace-file-editor:not([hidden]) .workspace-code-shell[data-editor-view=diff]'),'diff file '+path);
     await sleep(120);
   }
   samplingHeader=false;
   assert(headerFrames.length>5&&headerFrames.every(frame=>frame.same&&frame.modes&&Math.abs(frame.width-headerWidth)<1),'native diff switches replaced the toolbar or hid its buttons');
   await report({check:'native-diff-header-continuous',frames:headerFrames.length,capture:'diff-header-stable'});
   useToolDock.getState().openFile({cwd,sessionId:'qa',path:'readme.txt'});
   await wait(()=>document.querySelector('.workspace-extension-editor')?.hidden===false&&document.querySelector('.workspace-viewer').getAttribute('aria-busy')!=='true','return to native code after diff switches');
   const managerControl=document.querySelector('[aria-label="安装和管理 VS Code 扩展"]');
   managerControl.click();
   await wait(()=>managerControl.getAttribute('aria-pressed')==='true'&&document.querySelector('.workspace-viewer').getAttribute('aria-busy')!=='true','open extensions before file activation');
   const fileOrigin=(await invoke('editor_extensions_inspect',{id})).timeOrigin;
   for(const target of ['tab','code']) {
     if(target==='code') {await qaAction('keyboard-edit');await wait(()=>document.querySelector('.workspace-file-dirty'),'draft exposes code/diff controls');}
     await qaAction('own-detail');
     await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.active==null},'extension detail replaces the active code tab');
     const control=target==='tab'?document.querySelector('.workspace-file-tab [role="tab"]'):[...document.querySelectorAll('.workspace-view-modes button')].find(button=>button.textContent==='代码');
     assert(control,'missing code activation control');control.click();
     await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.active==='readme.txt'&&document.querySelector('.workspace-viewer').getAttribute('aria-busy')!=='true'},'return from extension details using '+target);
     assert((await qaAction('inspect')).text.includes('Edited during extension startup'),'reselecting file lost document text');
     assert((await invoke('editor_extensions_inspect',{id})).timeOrigin===fileOrigin,'reselecting file reloaded the native workbench');
     if(target==='code') {assert((await qaAction('inspect')).text.includes('keyboard undo QA'),'code activation discarded the native draft');await qaAction('undo');await wait(()=>!document.querySelector('.workspace-file-dirty'),'clean draft after code activation');}
   }
   await report({check:'native-file-and-code-buttons-return-from-extension-details'});
   managerControl.click();await wait(()=>managerControl.getAttribute('aria-pressed')==='false'&&document.querySelector('.workspace-viewer').getAttribute('aria-busy')!=='true','close extensions after file activation');
   await qaAction('hover');
   let hoverLayout;
   await wait(async()=>{
     hoverLayout=await invoke('editor_extensions_inspect',{id});
     const hover=hoverLayout.containers.find(node=>String(node.class).split(' ').includes('monaco-hover')&&node.height>0&&node.visibility!=='hidden');
     const editor=hoverLayout.containers.find(node=>String(node.class).includes('part editor'));
     return hover&&editor&&hover.x>=editor.x&&hover.y>=editor.y&&hover.x+hover.width<=editor.x+editor.width+1&&hover.y+hover.height<=editor.y+editor.height+1;
   },'native hover stays inside editor visible bounds');
   await sleep(500);
   hoverLayout=await invoke('editor_extensions_inspect',{id});
   const readableHover=hoverLayout.hovers.find(node=>node.text.includes('编辑器悬浮说明')&&node.height>0&&node.visibility==='visible');
   const heading=readableHover?.children.find(node=>node.tag==='H2');
   assert(heading&&heading.width>0&&heading.height>0&&heading.y>=readableHover.y&&heading.y+heading.height<=readableHover.y+readableHover.height,'native hover text is clipped or blank');
   await report({check:'native-hover-content',text:readableHover.text.slice(0,100),heading});
   await report({check:'native-hover-contained',capture:'native-hover-contained'});
   await invoke('editor_extensions_close',{id});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,undoOnly:true})});return;
 }
 const layoutState=await qaAction('inspect');assert(layoutState.modernUI===false&&layoutState.layoutControl===false,'native chrome changed the embedded editor frame');assert(layoutState.autoSave==='off','embedded editor enabled automatic saving by default');
 assert(layoutState.colorKind===2&&layoutState.colorTheme==='Lumo Dark','native editor ignored the dark client theme: '+JSON.stringify({theme:layoutState.colorTheme,kind:layoutState.colorKind}));
 await report({check:'native-dark-startup-theme',theme:layoutState.colorTheme,kind:layoutState.colorKind,capture:'editor-theme-dark-startup'});
 const themedEditor=document.querySelector('.extension-native-host');
 for(const dark of [false,true]){
   document.documentElement.dataset.theme=dark?'dark':'light';document.documentElement.style.colorScheme=dark?'dark':'light';window.dispatchEvent(new Event('lumo:theme-change'));
   let themeState;await wait(async()=>{themeState=await qaAction('inspect');return themeState.colorKind===(dark?2:1)&&themeState.colorTheme===(dark?'Lumo Dark':'Lumo Light')},'native client theme synchronization');
   assert(document.querySelector('.extension-native-host')===themedEditor,'theme change recreated the editor');
   assert(JSON.stringify(themeState.selection)===JSON.stringify(layoutState.selection)&&Math.abs(themeState.topLine-layoutState.topLine)<=1,'theme change reset editor position');
   await report({check:'native-client-theme-switch',dark,theme:themeState.colorTheme,kind:themeState.colorKind,capture:dark?'editor-theme-dark':'editor-theme-light'});
 }
 await report({check:'embedded-editor-frame-flush',migratedLegacyLayout:${legacyLayout},modernUI:layoutState.modernUI,layoutControl:layoutState.layoutControl,capture:'editor-frame-flush'});
 if (${progressive} && !resuming) {
   const inspected=await qaAction('inspect');
   assert(inspected.text.includes('Edited during extension startup'),'saved startup edits missing from native editor');
   const requested=window.__qaHandoffLocation;
   assert(requested&&inspected.selection.anchor.line+1===requested.anchorLine&&inspected.selection.anchor.character+1===requested.anchorColumn&&inspected.selection.active.line+1===requested.line&&inspected.selection.active.character+1===requested.column,'selection was not transferred: '+JSON.stringify({actual:inspected.selection,requested}));
   assert(Math.abs(inspected.topLine-window.__qaHandoffLocation.topLine)<=1,'scroll position was not transferred: '+inspected.topLine+' requested '+JSON.stringify(window.__qaHandoffLocation));
   await report({check:'handoff-content-selection-scroll',selection:inspected.selection,topLine:inspected.topLine});
 }
 const managerButton=()=>document.querySelector('[aria-label="安装和管理 VS Code 扩展"]');
 const searchButton=()=>document.querySelector('[aria-label="搜索项目内容"]');
 const settled=()=>!document.querySelector('.extension-panel-frame')&&document.querySelector('.workspace-viewer')?.getAttribute('aria-busy')!=='true';
 const nativeNode=document.querySelector('.extension-native-host');
 const refreshStart=window.__qaEditorTrace.length;
 const refreshBefore=await qaAction('inspect');
 const pageBefore=await invoke('editor_extensions_inspect',{id});
 let sampleRefresh=true;const refreshFrames=[];
 const sampleRefreshFrame=()=>{if(!sampleRefresh)return;refreshFrames.push({native:document.querySelector('.extension-native-host')===nativeNode,presented:window.__qaPresented,mirrored:nativeNode.hasAttribute('data-mirrored'),fallback:!!document.querySelector('.workspace-file-editor:not([hidden])')});requestAnimationFrame(sampleRefreshFrame);};requestAnimationFrame(sampleRefreshFrame);
 for(let i=0;i<4;i++){window.dispatchEvent(new CustomEvent('lumo:files-changed',{detail:{cwd}}));await sleep(150);}
 const diskRefresh=await qaAction('disk-refresh');
 assert(diskRefresh.sameDocument&&diskRefresh.selectionPreserved&&diskRefresh.scrollPreserved&&!diskRefresh.dirty,'native disk refresh replaced the editor or moved its state: '+JSON.stringify(diskRefresh));
 window.dispatchEvent(new CustomEvent('lumo:files-changed',{detail:{cwd}}));await sleep(400);sampleRefresh=false;
 const refreshAfter=await qaAction('inspect');const pageAfter=await invoke('editor_extensions_inspect',{id});
 assert(pageBefore.timeOrigin===pageAfter.timeOrigin,'native refresh navigated the page');
 assert(JSON.stringify(refreshBefore.selection)===JSON.stringify(refreshAfter.selection)&&Math.abs(refreshBefore.topLine-refreshAfter.topLine)<=1,'quiet refresh moved selection/scroll');
 assert(refreshFrames.length>10&&refreshFrames.every(frame=>frame.native&&frame.presented&&!frame.mirrored&&!frame.fallback),'quiet refresh replaced live pixels: '+JSON.stringify(refreshFrames.filter(frame=>!frame.native||!frame.presented||frame.mirrored||frame.fallback)));
 assert(window.__qaEditorTrace.slice(refreshStart).every(call=>call.command!=='editor_extensions_snapshot'&&(call.command!=='editor_extensions_layout'||(call.args.visible&&!call.args.mirror&&!call.args.focus))&&(call.command!=='editor_extensions_action'||call.args.action!=='open')),'quiet refresh parked, captured, refocused or reopened the editor');
 await report({check:'native-silent-refresh',frames:refreshFrames.length,...diskRefresh,capture:'native-silent-refresh'});
 const panelBefore=await qaAction('inspect');
 const sharedSidebarWidth=document.querySelector('.workspace-file-sidebar').getBoundingClientRect().width;
 const panelTraceStart=window.__qaEditorTrace.length;const panelFrames=[];let samplePanels=true;
 const samplePanel=()=>{if(!samplePanels)return;panelFrames.push({shown:document.querySelector('.workspace-extension-editor')?.hidden===false,presented:window.__qaPresented===true,mirrored:nativeNode.hasAttribute('data-mirrored'),frame:!!document.querySelector('.extension-panel-frame'),width:nativeNode.getBoundingClientRect().width,header:document.querySelector('.workspace-file-header').getBoundingClientRect().height});requestAnimationFrame(samplePanel);};requestAnimationFrame(samplePanel);
 const initialNativeWidth=nativeNode.getBoundingClientRect().width;
 const probeBefore=await invoke('editor_extensions_inspect',{id});
 const probeStart=probeBefore.paintFrames.at(-1).time;
 await action(id,'install',{path:${JSON.stringify(liveVsix)}});
 await wait(async()=>{const completion=await qaAction('completion');return completion.labels.includes('__LUMO_LIVE_EXTENSION__')},'new extension completion without editor restart');
 const initialCodeGeometry=probeBefore.containers.find(node=>String(node.class).includes('part editor'));
 for(const button of [managerButton,managerButton,searchButton,searchButton,managerButton,searchButton,searchButton]){
   window.__qaHoldPanel=true;window.__qaPanelHeld=false;
   button().click();await wait(()=>window.__qaPanelHeld,'held live native panel switch');
   assert(window.__qaPresented&&!nativeNode.hasAttribute('data-mirrored')&&!document.querySelector('.extension-panel-frame'),'sidebar switch parked or replaced editor pixels');
   const held=(await invoke('editor_extensions_inspect',{id})).containers.find(node=>String(node.class).includes('part editor'));
   assert(Math.abs(held.width-initialCodeGeometry.width)<=1&&Math.abs(held.height-initialCodeGeometry.height)<=1&&Math.abs(held.x-initialCodeGeometry.x)<=1,'sidebar resized the code viewport: '+JSON.stringify({held,initialCodeGeometry}));
   window.__qaHoldPanel=false;window.__qaReleasePanel();await wait(()=>settled(),'settled live panel switch');
 }
 samplePanels=false;
 const probeAfter=await invoke('editor_extensions_inspect',{id});
 const nativeFrames=probeAfter.paintFrames.filter(frame=>frame.time>probeStart);
 assert(nativeFrames.length>10&&nativeFrames.every(frame=>frame.code===nativeFrames[0].code&&frame.lines&&!frame.panelVisible&&Math.abs(frame.width-initialCodeGeometry.width)<=1&&Math.abs(frame.height-initialCodeGeometry.height)<=1&&Math.abs(frame.x-initialCodeGeometry.x)<=1),'native painting changed during panel toggles: '+JSON.stringify(nativeFrames));

 assert(panelFrames.length>5&&panelFrames.every(frame=>frame.shown&&frame.presented&&!frame.mirrored&&!frame.frame&&frame.header===39&&frame.width===initialNativeWidth),'panel switch replaced the live editor: '+JSON.stringify(panelFrames));
 assert(window.__qaEditorTrace.slice(panelTraceStart).every(call=>call.command!=='editor_extensions_snapshot'&&(call.command!=='editor_extensions_layout'||(call.args.visible&&!call.args.mirror&&!call.args.focus))&&(call.command!=='editor_extensions_action'||call.args.action!=='open')),'sidebar switch parked, captured, refocused or reopened the editor');
 const panelAfter=await qaAction('inspect');assert(JSON.stringify(panelBefore.selection)===JSON.stringify(panelAfter.selection)&&Math.abs(panelBefore.topLine-panelAfter.topLine)<=1,'panel toggle reset the editor position');
 await report({check:'native-live-panel-toggles',frames:panelFrames.length,nativePaintFrames:nativeFrames.length,codeWidth:initialCodeGeometry.width,pixelsReplaced:false,documentReopened:false,capture:'panel-toggle-complete'});
 managerButton().click();await wait(()=>settled()&&managerButton().getAttribute('aria-pressed')==='true','sidebar switch setup');
 const liveSwitchStart=window.__qaEditorTrace.length;
 for(const button of [searchButton,managerButton,searchButton,managerButton]){
   button().click();await wait(async()=>{
     const state=(await invoke('editor_extensions_status',{id})).state;
     return button().getAttribute('aria-pressed')==='true'&&settled()&&(button===managerButton?state?.manager:state?.search);
   },'native sidebar switch');
 }
 assert(window.__qaEditorTrace.slice(liveSwitchStart).filter(call=>call.command==='editor_extensions_action'&&['extensions','search'].includes(call.args.action)).length===4,'sidebar switches were coalesced before execution');
 assert(window.__qaEditorTrace.slice(liveSwitchStart).every(call=>call.command!=='editor_extensions_snapshot'&&(call.command!=='editor_extensions_layout'||(call.args.visible&&!call.args.mirror&&!call.args.focus))&&(call.command!=='editor_extensions_action'||call.args.action!=='open')),'sidebar switch replaced or refocused the editor');
 managerButton().click();await wait(()=>settled()&&managerButton().getAttribute('aria-pressed')==='false','sidebar switch teardown');
 await report({check:'native-live-sidebar-switch',switches:4,documentReopened:false});
 managerButton().click();await wait(()=>settled()&&managerButton().getAttribute('aria-pressed')==='true','open sidebar for resize');
 const resizedSidebar=await invoke('editor_extensions_sidebar',{id,width:314});assert(Math.abs(resizedSidebar-314)<=1,'native sidebar did not resize: '+resizedSidebar);
 managerButton().click();await wait(()=>settled()&&managerButton().getAttribute('aria-pressed')==='false','restore resized file list');
 assert(Math.abs(document.querySelector('.workspace-file-sidebar').getBoundingClientRect().width-314)<=1,'native resize was not retained by file list');
 managerButton().click();await wait(()=>settled()&&managerButton().getAttribute('aria-pressed')==='true','reopen resized sidebar');
 assert(Math.abs(await invoke('editor_extensions_sidebar',{id})-314)<=1,'shared sidebar width was not reused');
 managerButton().click();await wait(()=>settled()&&managerButton().getAttribute('aria-pressed')==='false','close resized sidebar');
 await report({check:'native-shared-sidebar-width',initial:sharedSidebarWidth,resized:resizedSidebar,capture:'shared-sidebar-width'});
 const switchFrames=[];let sampleSwitch=true;
 const sampleNavigation=()=>{if(!sampleSwitch)return;switchFrames.push({hidden:document.querySelector('.workspace-extension-editor')?.hidden,fallback:!!document.querySelector('.workspace-file-editor:not([hidden])'),header:document.querySelector('.workspace-file-header').getBoundingClientRect().height});requestAnimationFrame(sampleNavigation);};requestAnimationFrame(sampleNavigation);
 const navigationStarted=performance.now();
 for(const path of ['package.json','src/App.vue','src/main.cpp','src/lib.rs','README.md','package.json','readme.txt']){useToolDock.getState().openFile({cwd,sessionId:'qa',path});await sleep(35);}
 await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.active==='readme.txt'&&document.querySelector('.workspace-viewer').getAttribute('aria-busy')!=='true'},'latest rapid file selection');
 await sleep(300);sampleSwitch=false;
 assert(switchFrames.length>5,'no file switching frames observed');
 assert(switchFrames.every(frame=>frame.hidden===false&&!frame.fallback&&frame.header===39),'file switching blanked the native view: '+JSON.stringify(switchFrames));
 assert(document.querySelector('.extension-native-host')===nativeNode&&hostId()===id,'file switching recreated the native host');
 assert((await qaAction('inspect')).text.includes('Lumo extension host acceptance workspace'),'latest file contents were not restored');
 assert(useToolDock.getState().tabs.find(tab=>tab.id===viewerId).files.find(file=>file.id===useToolDock.getState().tabs.find(tab=>tab.id===viewerId).activeFileId).path==='readme.txt','stale native report replaced the selected file');
 await report({check:'rapid-native-file-switch-no-blank',frames:switchFrames.length,milliseconds:performance.now()-navigationStarted,capture:'rapid-file-switch'});
 useToolDock.getState().openFile({cwd,sessionId:'qa',path:'readme.txt',diff:true});
 await wait(()=>document.querySelector('.workspace-code-shell[data-editor-view=diff]'),'diff preview');
 const diffNode=document.querySelector('.workspace-code');
 managerButton().click();
 await wait(async()=>{const status=await invoke('editor_extensions_status',{id});return status.state?.manager&&document.querySelector('.workspace-extension-editor')?.hidden===false&&settled()},'native extensions from diff');
 assert(document.querySelector('.workspace-code')===diffNode,'management destroyed the fallback diff');
 assert((await qaAction('inspect')).diff===true,'management lost the current diff');
 await report({check:'native-manager-preserves-diff',capture:'manager-diff'});
 managerButton().click();await wait(()=>document.querySelector('.workspace-extension-editor')?.hidden,'return to original diff');
 useToolDock.getState().openFile({cwd,sessionId:'qa',path:'sample.png'});
 await wait(()=>document.querySelector('.artifact-image img'),'image preview');
 const imageNode=document.querySelector('.artifact-image img');
 managerButton().click();await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.manager&&state.state?.active==='sample.png'&&settled()},'native manager retains image');
 assert(hostId()===id,'manager created another extension host');
 await report({check:'native-manager-preserves-image',capture:'manager-image'});
 managerButton().click();await wait(()=>document.querySelector('.artifact-image img')===imageNode&&document.querySelector('.workspace-extension-editor')?.hidden,'return to original image');
 useToolDock.getState().openFile({cwd,sessionId:'qa',path:'readme.txt'});
 await wait(()=>document.querySelector('.workspace-extension-editor')?.hidden===false,'native code');
 searchButton().click();await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.search&&settled()},'native search');
 await qaAction('search');await sleep(1000);
 await report({check:'native-project-search',capture:'search-expanded'});
 await qaAction('collapse');await wait(()=>searchButton().getAttribute('aria-pressed')==='false'&&settled(),'native search collapse');
 managerButton().click();await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.manager&&settled()},'native extension manager');
 const detail=await qaAction('detail');assert(detail.tabs.some(tab=>/volar|vue/i.test(tab)),'native extension detail missing');
 const inspectWebview=async(pattern)=>{
   let result;await wait(async()=>{
     const dom=await invoke('editor_extensions_inspect',{id});
     const frame=dom.frames.find(frame=>frame.element?.class==='webview ready'&&frame.content?.frames.some(inner=>pattern.test(inner.content?.text||'')));
     result=frame&&{bounds:frame.element,text:frame.content.frames.map(inner=>inner.content?.text||'').join('')};
     return result&&result.bounds.width>400&&result.bounds.height>100&&result.bounds.y>=0&&result.bounds.y+result.bounds.height<=dom.body.height+1&&result.bounds.visibility==='visible';
   },'visible native webview content');return result;
 };
 const readme=await inspectWebview(/Vue language support extension/);
 await report({check:'native-extension-details',tabs:detail.tabs,bounds:readme.bounds,characters:readme.text.length,capture:'extension-details'});
 await qaAction('changelog');const changelog=await inspectWebview(/3\\.4\\.1|Changelog|CHANGELOG/i);
 await report({check:'native-extension-changelog',bounds:changelog.bounds,characters:changelog.text.length,capture:'extension-changelog'});
 managerButton().click();await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return !state.state?.manager&&state.state?.active==='readme.txt'&&settled()},'return from extension detail');
 const locale=await qaAction('menu');assert(locale.language==='zh-cn','native locale remains '+locale.language);
 await report({check:'native-Chinese-context-menu',language:locale.language,capture:'context-menu-zh'});
 await qaAction('dismiss');
 assert(!document.querySelector('.editor-tools-panel'),'custom management/search retained');
 window.__qaDrafts=[];window.addEventListener('lumo:compose',event=>window.__qaDrafts.push(event.detail));
 const reference=await qaAction('reference');
 await wait(()=>window.__qaDrafts.length===2,'editor context references');
 assert(window.__qaDrafts.some(draft=>draft.textReferences[0].text.includes(reference.selection)),'live selection missing from draft');
 assert(window.__qaDrafts.some(draft=>draft.textReferences[0].file?.excerpt!==true),'whole file reference missing');
 await report({check:'native-editor-context-reference',count:window.__qaDrafts.length,selection:reference.selection});
 const box=document.querySelector('#viewer');
 for(const width of [320,420,600]){
   box.style.width=width+'px';box.style.right='auto';
   await sleep(300);
   const toolbar=document.querySelector('.workspace-file-header .workspace-viewer-header'), tabs=document.querySelector('.workspace-file-tabs');
   assert(toolbar.getBoundingClientRect().height===39,'narrow toolbar wrapped at '+width);
   assert(tabs.getBoundingClientRect().height===39,'file tabs grew at '+width);
   assert(getComputedStyle(document.querySelector('.workspace-file-header .workspace-toolbar-overflow')).display!=='none','More action hidden');
   await report({check:'narrow-toolbar',width,header:toolbar.getBoundingClientRect().height,capture:'narrow-'+width});
 }
 const tooltipTrigger=document.querySelector('.workspace-file-tab-close');
 const tooltipBounds=tooltipTrigger.getBoundingClientRect();
 tooltipTrigger.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerType:'mouse',clientX:tooltipBounds.x+8,clientY:tooltipBounds.y+8}));
 await wait(()=>document.querySelector('[role=tooltip]'),'native-overlapping tooltip',100);
 await sleep(150);assert(window.__qaPresented&&!nativeNode.hasAttribute('data-mirrored'),'tooltip replaced the live editor');
 await report({check:'native-tooltip-overlay',capture:'tooltip-overlay'});
 tooltipTrigger.dispatchEvent(new PointerEvent('pointerout',{bubbles:true,pointerType:'mouse',relatedTarget:document.body}));
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 await wait(()=>!document.querySelector('[role=tooltip]'),'tooltip dismissed',100);
 const menu=label=>{const button=[...document.querySelectorAll('button')].find(button=>button.getAttribute('aria-label')===label);assert(button,'missing menu '+label);button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}));};
 for(const width of [600,320]){
   box.style.width=width+'px';await sleep(200);
   menu('更多文件操作');
   await wait(()=>document.querySelector('[role=menu]'),'More menu');
   await sleep(150);
   const popup=document.querySelector('[role=menu]').getBoundingClientRect(), native=document.querySelector('.extension-native-host').getBoundingClientRect();
   const intersects=popup.left<native.right&&popup.right>native.left&&popup.top<native.bottom&&popup.bottom>native.top;
   assert(window.__qaPresented&&!nativeNode.hasAttribute('data-mirrored'),'More menu replaced the live editor');
   await report({check:'native-popup-overlay',width,intersects,capture:'more-overlay-'+width});
   document.querySelector('[role=menu]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
   await wait(()=>!document.querySelector('[role=menu]'),'close More');
   await wait(()=>!document.querySelector('.extension-native-host').hasAttribute('data-mirrored'),'restore native surface');
 }
 box.style.width='';box.style.right='24px';await sleep(100);
 document.querySelector('[aria-label="打开项目终端"]').click();
 await wait(()=>document.querySelector('.workspace-inline-terminal:not([hidden])'),'inline terminal');
 const terminalNode=document.querySelector('.workspace-inline-terminal');
 document.querySelector('[aria-label="调整查看器布局"]').click();
 await wait(()=>document.querySelector('.file-layout-customizer'),'visual layout editor');
 await report({check:'visual-layout-preview',capture:'visual-layout'});
 for(const [name,position] of [['文件列表','left'],['终端','right'],['终端','left'],['终端','bottom'],['文件列表','right']]){
   document.querySelector('[aria-label="移动'+name+'"]').click();await sleep(50);
   document.querySelector('[data-layout-target="'+position+'"]').click();await sleep(100);
   assert(hostId()===id,'layout recreated host');assert(document.querySelector('.workspace-inline-terminal')===terminalNode,'layout recreated terminal');
 }
 document.querySelector('[aria-label="完成布局调整"]').click();
 await report({check:'layout-preserves-editor-and-terminal',capture:'terminal-bottom'});
 for(const button of [managerButton,searchButton]){
   button().click();await wait(async()=>{
     const state=(await invoke('editor_extensions_status',{id})).state;
     return button().getAttribute('aria-pressed')==='true'&&settled()&&document.querySelector('.workspace-file-sidebar').hasAttribute('data-native-placeholder')&&(button===managerButton?state?.manager:state?.search);
   },'terminal sidebar boundary');
   const sidebarWidth=await invoke('editor_extensions_sidebar',{id});
   assert(sidebarWidth>=170,'terminal check did not open a native sidebar');
   const terminal=terminalNode.getBoundingClientRect(),host=nativeNode.getBoundingClientRect();
   assert(Math.abs(terminal.right-(host.right-sidebarWidth))<=1,'terminal spans below native sidebar');
   let terminalLayout;
   await wait(async()=>{
     terminalLayout=await invoke('editor_extensions_inspect',{id});
     const sidebar=terminalLayout.containers.find(node=>String(node.class).includes('part sidebar'));
     const editor=terminalLayout.containers.find(node=>String(node.class).includes('part editor'));
     return sidebar&&editor&&Math.abs(host.y+sidebar.y+sidebar.height-terminal.bottom)<=1&&Math.abs(host.y+editor.y+editor.height-terminal.top)<=1&&terminalLayout.native?.terminalPassesThrough&&terminalLayout.native?.sidebarReceivesInput;
   },'full-height native sidebar and terminal native hit testing');
   assert(Math.abs(host.bottom-terminal.bottom)<=1,'native sidebar host stops above terminal');
   const resized=await invoke('editor_extensions_sidebar',{id,width:286});
   assert(Math.abs(resized-286)<=1,'native terminal fixture sidebar did not resize');
   await wait(()=>Math.abs(terminalNode.getBoundingClientRect().right-(nativeNode.getBoundingClientRect().right-resized))<=1,'terminal follows native sidebar resize');
   const handle=terminalNode.querySelector('[aria-label="调整项目终端高度"]');
   const beforeHeight=terminalNode.getBoundingClientRect().height;
   handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
   await wait(async()=>{
     const box=terminalNode.getBoundingClientRect();
     const geometry=await invoke('editor_extensions_inspect',{id});
     const editor=geometry.containers.find(node=>String(node.class).includes('part editor'));
     const sidebar=geometry.containers.find(node=>String(node.class).includes('part sidebar'));
     return Math.abs(box.height-beforeHeight-16)<=1&&Math.abs(host.y+editor.y+editor.height-box.top)<=1&&Math.abs(host.y+sidebar.y+sidebar.height-box.bottom)<=1&&geometry.native?.terminalPassesThrough;
   },'terminal height resize with full-height native sidebar');
   handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
   assert(document.querySelector('.workspace-inline-terminal')===terminalNode,'sidebar switch replaced terminal session');
   await report({check:'terminal-native-sidebar-boundary',sidebar:button===managerButton?'extensions':'search',width:resized,capture:button===managerButton?'terminal-extensions':'terminal-search'});
 }
 searchButton().click();await wait(()=>settled()&&searchButton().getAttribute('aria-pressed')==='false'&&!document.querySelector('.workspace-file-sidebar').hasAttribute('data-native-placeholder'),'restore files beside terminal');
 await report({check:'terminal-below-editor-only',capture:'terminal-native-sidebar'});
 const heightHandle=terminalNode.querySelector('[aria-label="调整项目终端高度"]');
 const previousHeight=terminalNode.getBoundingClientRect().height;
 heightHandle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
 await wait(()=>Math.abs(terminalNode.getBoundingClientRect().height-previousHeight-16)<1,'terminal height resize');
 await wait(()=>window.__qaEditorTrace.some(call=>call.command==='editor_extensions_layout'&&call.done&&call.args.visible&&!call.args.mirror&&Math.abs(call.args.bounds.height-nativeNode.getBoundingClientRect().height)<1),'native editor follows terminal height');
 const shield=document.createElement('div');shield.className='resize-shield';document.body.append(shield);
 await wait(()=>!nativeNode.hasAttribute('data-mirrored')&&window.__qaEditorTrace.findLast(call=>call.command==='editor_extensions_layout')?.args.passthrough,'live native surface passes separator drag through');
 box.style.width='1100px';await sleep(150);box.style.width='';shield.remove();
 await wait(()=>!nativeNode.hasAttribute('data-mirrored'),'native surface restored after separator drag');
 const manager=terminalNode.querySelector('.terminal-manager');
 const baseTerminal=manager.querySelector('.terminal-session').dataset.terminalId;
 await wait(()=>window.__qaTerminals?.has(baseTerminal),'first PTY ready');
 manager.querySelector('[aria-label="左右分栏终端"]').click();
 await wait(()=>manager.querySelectorAll('.terminal-session:not([hidden])').length===2&&window.__qaTerminals.size===2,'split PTYs');
 const splitTerminal=[...manager.querySelectorAll('.terminal-session')].find(node=>node.dataset.terminalId!==baseTerminal).dataset.terminalId;
 for(const [terminal,marker] of [[baseTerminal,'__LUMO_SPLIT_A__'],[splitTerminal,'__LUMO_SPLIT_B__']]){
   await invoke('terminal_write',{id:terminal,data:"printf '"+marker+"\\n'\\n"});
   await wait(()=>{const term=window.__qaTerminals.get(terminal);return term&&Array.from({length:term.buffer.active.length},(_,i)=>term.buffer.active.getLine(i).translateToString()).some(line=>line.trim()===marker)},'independent terminal output');
 }
 const basePane=manager.querySelector('[data-terminal-id="'+baseTerminal+'"]');
 const baseShell=window.__qaTerminals.get(baseTerminal);let outputRow=0;
 for(let i=0;i<baseShell.buffer.active.length;i++)if(baseShell.buffer.active.getLine(i).translateToString().trim()==='__LUMO_SPLIT_A__')outputRow=i;
 baseShell.select(0,outputRow,baseShell.cols);
 const beforeDrafts=window.__qaDrafts.length,terminalBox=basePane.getBoundingClientRect();
 basePane.querySelector('.terminal-pane').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:terminalBox.left+40,clientY:terminalBox.top+40}));
 await wait(()=>document.querySelector('[role=menuitem]')?.textContent.includes('添加到会话'),'terminal reference menu');
 [...document.querySelectorAll('[role=menuitem]')].find(node=>node.textContent.includes('添加到会话')).click();
 await wait(()=>window.__qaDrafts.length===beforeDrafts+1,'terminal output reference');
 assert(window.__qaDrafts.at(-1).textReferences[0].text.includes('__LUMO_SPLIT_A__'),'terminal selection was lost');
 const terminals=await invoke('terminal_list');assert(terminals.some(term=>term.id===baseTerminal)&&terminals.some(term=>term.id===splitTerminal),'split shells do not have independent PTYs');
 await report({check:'native-terminal-splits-resize-reference',terminals:terminals.length,height:terminalNode.getBoundingClientRect().height,capture:'terminal-splits'});
 manager.querySelector('.terminal-session-list [data-terminal-id="'+splitTerminal+'"] button:last-child').click();
 await wait(async()=>{const items=await invoke('terminal_list');return !items.some(term=>term.id===splitTerminal)&&items.some(term=>term.id===baseTerminal)},'split close isolation');
 document.querySelector('[aria-label="收起项目终端"]').click();
 const draft=await qaAction('draft');assert(draft.dirty,'warm fixture did not edit');
 useToolDock.getState().openFile({cwd,sessionId:'qa',path:'readme.txt',diff:true});
 await wait(()=>document.querySelector('.workspace-code-shell[data-editor-view=diff]'),'dirty file diff');
 await sleep(300);
 assert(useToolDock.getState().tabs.find(tab=>tab.id===viewerId).files.find(file=>file.path==='readme.txt').dirty,'diff cleared the native draft indicator');
 useToolDock.getState().openFile({cwd,sessionId:'qa',path:'readme.txt'});
 await wait(()=>document.querySelector('.workspace-extension-editor')?.hidden===false,'return to native draft');
 assert((await qaAction('inspect')).text.includes('warm host draft'),'diff discarded the native draft');
 await report({check:'native-draft-preserved-through-diff'});
 await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return settled()&&state.state?.dirty.includes('readme.txt')},'settled native draft before detach');
 const warmBefore=await invoke('editor_extensions_status',{id});
 window.__qaMount(false);await wait(()=>!hostId(),'viewer detach');await sleep(100);
 const warmStart=performance.now();window.__qaMount(true);
 await wait(()=>hostId()===id&&document.querySelector('[aria-label="安装和管理 VS Code 扩展"]')?.disabled===false,'warm viewer reattach',100);
 const warmDraft=await qaAction('inspect');assert(warmDraft.dirty&&warmDraft.text.includes('warm host draft'),'warm viewer lost unsaved changes: '+JSON.stringify({path:warmDraft.path,dirty:warmDraft.dirty}));
 let warmAfter;await wait(async()=>{warmAfter=await invoke('editor_extensions_status',{id});return warmAfter.state?.dirty.includes('readme.txt')},'warm native draft state');
 assert(warmBefore.serverPid===warmAfter.serverPid,'warm viewer restarted process');
 assert(!document.querySelector('.extension-editor-status'),'warm viewer flashed preparation');
 await report({check:'warm-viewer-reuse',milliseconds:performance.now()-warmStart,serverPid:warmAfter.serverPid,dirty:warmAfter.state.dirty});
 await action(id,'save');await qaAction('empty');await sleep(700);
 await report({check:'embedded-empty-editor',capture:'empty-editor'});
 await action(id,'open',{path:'readme.txt'});
 useToolDock.getState().openFile({cwd,sessionId:'qa',path:'README.md'});
 await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.active==='README.md'},'native Markdown file');
 [...document.querySelectorAll('.workspace-file-header button')].find(button=>button.textContent==='预览').click();
 await wait(()=>document.querySelector('.artifact-markdown'),'Markdown preview from extended editor');
 [...document.querySelectorAll('.workspace-file-header button')].find(button=>button.textContent==='代码').click();
 await wait(()=>document.querySelector('.workspace-extension-editor')?.hidden===false,'return from Markdown preview');
 await report({check:'native-Markdown-preview-retained'});
 await action(id,'save');
 useToolDock.getState().patch(viewerId,{files:[],activeFileId:undefined});
 await wait(()=>document.querySelector('.workspace-extension-editor')?.hidden&&document.body.textContent.includes('选择文件查看'),'empty viewer');
 assert(!document.querySelector('.workspace-file-tab'),'empty viewer has stale file tabs');
 await report({check:'empty-viewer-hides-restored-document',capture:'empty-viewer'});
 searchButton().click();await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.search&&document.querySelector('.workspace-extension-editor')?.hidden===false},'native search from empty');
 await qaAction('open-next');
 await wait(()=>useToolDock.getState().tabs.find(tab=>tab.id===viewerId).files?.some(file=>file.path==='src/App.vue'),'native file has a Lumo tab');
 assert(document.querySelector('.workspace-file-tab [role=tab]')?.textContent.includes('App.vue'),'native file tab not visible');
 await report({check:'native-navigation-creates-file-tab',capture:'native-file-tab'});
 await qaAction('collapse');
 useToolDock.getState().openFile({cwd,sessionId:'qa',path:'readme.txt'});
 await wait(async()=>{const state=await invoke('editor_extensions_status',{id});return state.state?.active==='readme.txt'},'restore code');
 if (${uiOnly}) {await invoke('editor_extensions_close',{id});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,uiOnly:true})});return;}
 await wait(async()=>{const state=await fetch(endpoint+'/state').then(r=>r.json());return state.installed},'Vue C++ Rust installation',6000);
 await invoke('editor_extensions_close',{id});window.__qaMount(false);await sleep(150);window.__qaMount(true);
 await wait(async()=>{id=hostId();if(!id){if(++polls%100===0)await report({check:'missing-host',html:document.querySelector('#viewer')?.innerHTML.slice(0,3000)});return false;}const state=await invoke('editor_extensions_status',{id});return state.state?.phase==='ready'&&state.serverPid!==before.serverPid},'restart with installed extensions',900);
 await wait(async()=>{const state=await fetch(endpoint+'/state').then(r=>r.json());return state.tested},'language and editing checks',3000);
 await report({check:'native-editing-search',capture:'search-results',ticks});
 await wait(()=>document.querySelector('.extension-editor-status[role=alert]'),'hung extension detection',600);
 const sorted=gaps.slice(-1000).sort((a,b)=>a-b);const p95=sorted[Math.floor(sorted.length*.95)];assert(p95<150,'extension hang stalls client '+p95);assert(ticks>500,'client heartbeat stopped');
 await report({check:'hung-host-isolated',clientIntervalP95:p95,ticks,capture:'hung-host'});
 document.querySelector('[aria-label="重启扩展编辑器"]').click();
 await wait(async()=>{const state=await fetch(endpoint+'/state').then(r=>r.json());return state.restored},'recovery',900);
 await wait(async()=>{id=hostId();const state=await invoke('editor_extensions_status',{id});return state.state?.phase==='ready'},'restored bridge ready',300);
 await action(id,'open',{path:'src/App.vue'});
 const after=await invoke('editor_extensions_status',{id});await report({check:'restored',...after,capture:'restored'});
 const extensionVersions=versions(await action(id,'diagnostics'));
 await invoke('editor_extensions_close',{id});
 await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,serverPid:after.serverPid,extensionHostPid:after.state.pid,clientIntervalP95:p95,ticks,extensionVersions})});
 }catch(error){await report({check:'native-failure',message:String(error)+' '+String(error.stack||''),body:document.body.innerText.slice(0,2000),capture:'failed'});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:false,error:String(error)+' '+String(error.stack||'')})});}})();
`;
// The process id is known only after launch; isolation also verifies against the live caller below.
await writeFile(
  output + "/test.tsx",
  source.replace("childPID", "-1").replaceAll("'./apps/", "'" + resolve("apps") + "/"),
);
await build({
  root: output,
  configFile: false,
  base: "./",
  logLevel: "error",
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      react: resolve("node_modules/react"),
      "react-dom": resolve("node_modules/react-dom"),
    },
  },
  plugins: [
    {
      name: "qa-inspect-basic-editor",
      enforce: "pre",
      transform(code, id) {
        if (id.endsWith("/lib/editor-extensions.ts"))
          return code.replace(
            'return call<T>("editor_extensions_action", {',
            'if (action === "open" && args.location) window.__qaHandoffLocation = args.location; return call<T>("editor_extensions_action", {',
          );
        if (id.endsWith("/WorkspaceCodeEditor.tsx"))
          return code.replace(
            "active.current = code;",
            "active.current = code; window.__qaBasicEditor = code;",
          );
        if (id.endsWith("/TerminalPaneImpl.tsx"))
          return code
            .replace(
              "terminal.current = term;",
              "terminal.current = term; (window.__qaTerminals ||= new Map()).set(id,term);",
            )
            .replace("term.dispose();", "window.__qaTerminals.delete(id); term.dispose();");
      },
    },
    {
      name: "qa-delay-editor-status",
      enforce: "pre",
      resolveId(id, importer) {
        if (
          /(?:^|\/)bridge$/.test(id) &&
          (importer?.endsWith("/ExtensionWorkbench.tsx") ||
            importer?.endsWith("/lib/editor-extensions.ts"))
        )
          return "\0qa-editor-bridge";
      },
      load(id) {
        if (id === "\0qa-editor-bridge") {
          const bridge = JSON.stringify(resolve("apps/desktop/src/lib/bridge.ts"));
          return `import{call as nativeCall}from ${bridge};export*from ${bridge};window.__qaEditorTrace=[];export async function call(command,args){const trace={command,args,done:false};window.__qaEditorTrace.push(trace);const result=await nativeCall(command,args);trace.done=true;if(command==='editor_extensions_layout')window.__qaPresented=args.visible&&!args.mirror;if(command==='editor_extensions_action'&&['extensions','search','editor'].includes(args.action)&&window.__qaHoldPanel){window.__qaPanelHeld=true;await new Promise(resolve=>{window.__qaReleasePanel=resolve;});}if(command==='editor_extensions_action'&&args?.action==='open'&&args.args?.location)window.__qaHandoffLocation=args.args.location;if(command==='editor_extensions_status'&&result.state?.phase==='starting'&&!window.__qaDelayedStatus){window.__qaDelayedStatus=true;await new Promise(resolve=>setTimeout(resolve,10000));window.__qaStatusReleased=true;}return result;}`;
        }
      },
    },
    {
      name: "qa-drop-initial-editor-ready",
      enforce: "pre",
      resolveId(id, importer) {
        if (id === "@tauri-apps/api/event" && importer?.endsWith("/ExtensionWorkbench.tsx"))
          return "\0qa-editor-event";
      },
      load(id) {
        if (id === "\0qa-editor-event")
          return `import{listen as realListen}from${JSON.stringify(fileURLToPath(import.meta.resolve("@tauri-apps/api/event")))};export const listen=(name,callback)=>realListen(name,event=>{if(name==='editor-extensions-state'&&event.payload.phase==='ready'&&!window.__qaDroppedReady){window.__qaDroppedReady=true;return;}callback(event);});`;
      },
    },
    {
      name: "qa-store",
      enforce: "pre",
      resolveId(id) {
        if (/(?:^|\/)store$/.test(id)) return "\0qa-store";
      },
      load(id) {
        if (id === "\0qa-store")
          return "export const useHub=s=>s(window.__qaState);useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};";
      },
    },
  ],
  build: {
    outDir: output + "/dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 10000,
  },
});
await mkdir(qaRoot, { recursive: true });
await writeFile(
  qaRoot + "/workspace.json",
  JSON.stringify({
    version: 1,
    agents: [],
    profiles: [],
    roles: [],
    resources: [],
    plugins: [],
    sessions: [],
    workspaces: [],
  }),
);
const config = output + "/tauri.qa.json";
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output + "/dist" },
    bundle: { active: false },
    app: {
      windows: [
        {
          label: "main",
          title: "Lumo VS Code Extensions QA",
          url: "index.html?qa=" + identifier,
          width: 1440,
          height: 980,
          titleBarStyle: "Overlay",
          hiddenTitle: true,
        },
      ],
    },
  }),
);
try {
  await new Promise((resolveBuild, reject) => {
    const build = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      {
        cwd: resolve("apps/desktop"),
        stdio: "inherit",
        env: {
          ...process.env,
          CARGO_PROFILE_DEV_DEBUG: "0",
          CARGO_INCREMENTAL: "0",
        },
      },
    );
    build.on("error", reject);
    build.on("exit", (code) =>
      code === 0 ? resolveBuild() : reject(Error("Native build failed " + code)),
    );
  });
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), output + "/lumo-qa");
  const launch = () =>
    spawn(output + "/lumo-qa", [], {
      stdio: "inherit",
      env: {
        ...process.env,
        LUMO_EDITOR_RUNTIME: cachedInstall ? undefined : runtime,
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
        PORT: "4545",
        CODE_SERVER_HOST: "127.0.0.2",
        CODE_SERVER_COOKIE_SUFFIX: "parent-cookie-must-be-ignored",
        HASHED_PASSWORD: "parent-password-must-be-ignored",
      },
    });
  child = launch();
  const result = await Promise.race([
    done,
    new Promise(
      (resolve) =>
        (timeout = setTimeout(
          () =>
            resolve({
              passed: false,
              error: "native extension acceptance timeout",
            }),
          900000,
        )),
    ),
  ]);
  const firstMainPid = child.pid;
  let relaunched;
  if (result.passed && !startupOnly && !missingBridge && !uiOnly) {
    clearTimeout(timeout);
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await ended;
    relaunch = true;
    done = new Promise((resolve) => (finish = resolve));
    child = launch();
    relaunched = await Promise.race([
      done,
      new Promise(
        (resolve) =>
          (timeout = setTimeout(
            () => resolve({ passed: false, error: "app relaunch timeout" }),
            120000,
          )),
      ),
    ]);
    assert.equal(relaunched.passed, true, JSON.stringify(relaunched));
    assert.deepEqual(
      relaunched.extensionVersions,
      result.extensionVersions,
      "relaunch must preserve exact installed extension versions",
    );
  }
  const isolation = progress.find((row) => row.check === "native-process-isolation");
  if (isolation) {
    assert.notEqual(isolation.serverPid, child.pid);
    assert.notEqual(isolation.state.pid, child.pid);
  }
  await writeFile(
    output + "/result.json",
    JSON.stringify(
      {
        ...result,
        mainPid: firstMainPid,
        relaunchedMainPid: relaunched ? child.pid : undefined,
        relaunched,
        progress,
      },
      null,
      2,
    ),
  );
  assert.equal(result.passed, true, JSON.stringify(result));
  console.log(
    missingBridge
      ? "PASS native startup timeout, retained error, retry and cancellation with cached runtime"
      : startupOnly
        ? "PASS native cached startup and missed-ready recovery in the selected workspace"
        : uiOnly
          ? "PASS native editor UI, rapid file navigation, preview/draft preservation, search/extensions and layout"
          : "PASS native VS Code extensions, Vue intelligence, editing/search, extension-host hang isolation and recovery",
  );
} finally {
  if (clipboardBefore !== undefined) await writeClipboard(clipboardBefore);
  clearTimeout(timeout);
  if (child && child.exitCode === null) {
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await ended;
  }
  for (const entry of await readdir(qaRoot + "/editor-extensions/extensions", {
    withFileTypes: true,
  }).catch(() => [])) {
    if (entry.isDirectory() && official(entry.name))
      await cp(
        qaRoot + "/editor-extensions/extensions/" + entry.name,
        cachedExtensions + "/" + entry.name,
        { recursive: true },
      );
  }
  // Keep failed fixtures for diagnosis. The optional real-workspace case only opens a file.
  if (process.env.LUMO_KEEP_EDITOR_QA !== "1") await rm(qaRoot, { recursive: true, force: true });
  server.close();
}
