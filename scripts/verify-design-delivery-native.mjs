import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
const install = process.argv.includes("--install");
const installDirectory = resolve(process.env.LUMO_QA_INSTALL_PLUGIN || "plugins/figma");
const installManifest = JSON.parse(
  await readFile(resolve(installDirectory, "lumo.plugin.json"), "utf8"),
);
const fixture = process.env.LUMO_QA_DESIGN_FIXTURE
  ? JSON.parse(await readFile(process.env.LUMO_QA_DESIGN_FIXTURE, "utf8"))
  : undefined;
const fixtureBytes = fixture ? Buffer.byteLength(JSON.stringify(fixture)) : 0;
const transcriptBytes = Number(process.env.LUMO_QA_TRANSCRIPT_BYTES || 0);
const output = resolve(
  process.env.LUMO_QA_OUTPUT_DIRECTORY ||
    (install ? "work/design-delivery-installed" : "work/design-delivery-native"),
);
await mkdir(output, { recursive: true });
let finish;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const c of req) body += c;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(body));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const frameQA = String.raw`
;(async()=>{try{
 const wait=async(fn)=>{for(let i=0;i<250;i++){if(fn())return;await new Promise(r=>setTimeout(r,80));}throw Error('Design delivery UI timeout: '+document.body.innerText.slice(-1200));};
 await wait(()=>document.body.innerText.includes('已打开 delivery.design'));
 if(!document.querySelector('[aria-label="在文件夹中显示"] svg'))throw Error('Missing delivery reveal icon');
 const projects=await lumo.invoke('design.list');if(projects.length!==1)throw Error('Existing exported project duplicated');
 if(document.querySelector('.design-studio')?.dataset.projectId!==projects[0].id)throw Error('Opened management console rather than target project');
 if(projects[0].pageCount>1 && !document.querySelector('[data-node-id]'))throw Error('Real document nodes were not rendered');
 const canvas=document.querySelector('.design-canvas');
 const svg=canvas.querySelector('.scene-svg');
 await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
 const camera=()=>svg.firstElementChild.getAttribute('transform').match(/translate\(([^ ]+) ([^)]+)\) scale\(([^)]+)\)/).slice(1).map(Number);
 const original=camera(),count=document.querySelectorAll('[data-node-id]').length,rect=canvas.getBoundingClientRect();
 const x=Math.floor(rect.left+rect.width*.5),y=Math.floor(rect.top+rect.height*.5);
 const close=(a,b)=>{if(Math.abs(a-b)>.00001)throw Error('Camera gesture mismatch '+a+' / '+b);};
 for(let i=0;i<100;i++)if(svg.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:x,clientY:y,deltaY:-.25,ctrlKey:true})))throw Error('Wheel listener failed to prevent browser zoom');
 await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
 const zoomed=camera();close(zoomed[2],original[2]*Math.exp(.25));
 close((x-rect.left-zoomed[0])/zoomed[2],(x-rect.left-original[0])/original[2]);
 close((y-rect.top-zoomed[1])/zoomed[2],(y-rect.top-original[1])/original[2]);
 for(let i=0;i<100;i++)svg.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:x,clientY:y,deltaX:.5,deltaY:.25}));
 await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
 const panned=camera();close(panned[0],zoomed[0]-50);close(panned[1],zoomed[1]-25);
 const gesture=(type,scale,cx=x,cy=y)=>svg.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),{scale,clientX:cx,clientY:cy}));
 gesture('gesturestart',1);svg.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:x,clientY:y,deltaY:-50,ctrlKey:true}));gesture('gesturechange',1.25,x+10,y+5);gesture('gestureend',1.25);
 await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
 close(camera()[2],panned[2]*1.25);
 if(document.querySelectorAll('[data-node-id]').length!==count)throw Error('Design nodes disappeared after gestures');

 canvas.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:280,clientY:180}));
 await wait(()=>document.querySelector('.delivery-context-menu [role=menuitem]'));
 document.querySelector('.delivery-context-menu [role=menuitem]').click();
 await wait(()=>document.body.innerText.includes('已添加到会话'));
 await lumo.invoke('artifact.reveal');
 await lumo.invoke('qa.result',{deliveryQA:{passed:true,projectId:projects[0].id,pageCount:projects[0].pageCount,renderedNodes:document.querySelectorAll('[data-node-id]').length,checks:['actual native WebKit Design delivery opened','exported native project reopened without duplication','delivery FolderOpen icon and native Finder reveal','design canvas context menu attached original file to the draft','100 tiny wheel deltas accumulate with a fixed zoom anchor','native WebKit pinch and pan keep all design nodes rendered','overlapping gesture and wheel input does not double zoom']}});
}catch(e){await lumo.invoke('qa.result',{deliveryQA:{passed:false,error:String(e.message||e)+' '+String(e.stack||'')}});}})();`;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{PluginHost}from'./components/PluginHost';import{PluginDispatcher}from'./lib/plugins/dispatcher';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{openArtifact}from'./lib/file-preview';import{RevealFileButton}from'./components/RevealFileButton';import{call}from'./lib/bridge';import'./theme.less';import'./styles.less';
(async()=>{const report=body=>fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify(body)});try{
 const plugin=await call('install_plugin',{directory:${JSON.stringify(installDirectory)}});plugin.enabled=true;
 if(${install}){let saved=false;for(let i=0;i<20;i++){const previous=await call('load_state');if(!previous)throw Error('Missing actual workspace');try{await call('save_state',{snapshot:{...previous,plugins:[...(previous.plugins||[]).filter(p=>p.id!==plugin.id),plugin]}});saved=true;break;}catch(e){if(!String(e).includes('投影落后'))throw e;await new Promise(r=>setTimeout(r,100));}}if(!saved)throw Error('Workspace is changing continuously; plugin files prepared but metadata activation postponed');const maintenance=await call('maintain_storage');await report({passed:true,checks:['native install_plugin and existing workspace preserved','unified storage retention executed'],version:plugin.manifest.version,maintenance});return;}
 const session={id:'delivery-qa',name:'Delivery QA',workspaceId:'qa',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',created:Date.now()};
 useHub.setState({...initial,plugins:[plugin],workspaces:[{id:'qa',name:'QA',path:${JSON.stringify(output)}}],sessions:[session],activeSession:session.id,notify:()=>{}});
 if(${transcriptBytes}>0)useHub.setState({sessions:[session,{...session,id:'large-history',messages:[{id:'large-message',role:'assistant',name:'QA',time:1,status:'completed',blocks:[{id:'large-text',type:'text',text:'x'.repeat(${transcriptBytes})}]}]}]});
 await useHub.getState().save();
 const doc=await call('plugin_design',{pluginId:plugin.id,action:'create',args:{projectId:crypto.randomUUID(),commandId:crypto.randomUUID(),name:'原生交付验证',document:${JSON.stringify(fixture)}}});
 await call('write_workspace_file',{cwd:${JSON.stringify(output)},path:'delivery.design',content:JSON.stringify(doc)});
 await call('write_workspace_file',{cwd:${JSON.stringify(output)},path:'brief.md',content:'# 文件预览定位验证'});
 let panelSaveCount=0;const originalSave=useHub.getState().save;useHub.setState({save:async()=>{panelSaveCount++;await originalSave();}});
 const started=performance.now();openArtifact('delivery.design');
 if(useHub.getState().pluginId!==plugin.id)throw Error('Artifact did not route to plugin');
 let draftReference;window.addEventListener('lumo:compose',e=>{draftReference=e.detail?.textReferences?.[0];});
 let delivery=null;
 const invoke=PluginDispatcher.prototype.invoke;
 PluginDispatcher.prototype.invoke=async function(method,args){
   if(method!=='qa.result')return invoke.call(this,method,args);
   if(args.deliveryQA) delivery={...args.deliveryQA,clickToCanvasMs:Math.round(performance.now()-started),fixtureBytes:${fixtureBytes},transcriptBytes:${transcriptBytes},panelSaveCount};
   if(delivery){
     if(delivery.passed&&!(draftReference?.file?.name==='delivery.design'&&draftReference?.attachment?.size>0&&draftReference.sessionId===session.id))await report({passed:false,error:'Design draft is missing the original attachment'});
     else await report(delivery);
   }
   return null;
 };
 const testedPlugin={...plugin,assetsDeferred:false,script:plugin.script+${JSON.stringify(frameQA)}};
 createRoot(document.getElementById('root')).render(<main style={{height:'100%',position:'relative'}}><div style={{position:'absolute',right:0,zIndex:99}}><RevealFileButton cwd={${JSON.stringify(output)}} path="brief.md"/></div><PluginHost plugin={testedPlugin}/></main>);
}catch(e){await report({passed:false,error:String(e.message||e)+' '+String(e.stack||'')});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "design-delivery-native-entry",
        enforce: "pre",
        transform(_, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = resolve(output, "tauri.qa.json");
  const identifier = install
    ? "studio.lumo.desktop"
    : "studio.lumo.qa.design-delivery-" + Date.now();
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [{ label: "main", title: "Design delivery native QA", width: 1200, height: 850 }],
      },
    }),
  );
  await new Promise((r, j) => {
    const p = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    p.on("error", j);
    p.on("exit", (c) => (c === 0 ? r() : j(Error("build " + c))));
  });
  await copyFile(
    resolve("apps/desktop/src-tauri/target/debug/lumo"),
    resolve(output, "native-lumo"),
  );
  native = spawn(resolve(output, "native-lumo"), [], { stdio: "inherit" });
  let timer;
  const result = await Promise.race([
    done,
    new Promise(
      (_, j) => (timer = setTimeout(() => j(Error("Native delivery QA timeout")), 60000)),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify({ ...result, identifier, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(result.passed, true, JSON.stringify(result));
  if (install) {
    const state = JSON.parse(await readFile(resolve(homedir(), ".lumo/workspace.json")));
    const p = state.plugins.find((p) => p.id === installManifest.id);
    assert.equal(p.manifest.version, installManifest.version);
    for (const [key, f] of [
      ["panel", "panel.html"],
      ["entry", "index.js"],
    ])
      assert.equal(
        await readFile(resolve(p.path, p.manifest[key]), "utf8"),
        await readFile(resolve(installDirectory, f), "utf8"),
      );
  }
  console.log("PASS", result);
} finally {
  native?.kill();
  server.close();
}
