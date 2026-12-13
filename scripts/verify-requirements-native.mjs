import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "./lib/build-frontend.mjs";
import assert from "node:assert/strict";
const output = resolve("work/deploy/requirements-native");
await mkdir(output, { recursive: true });
let finish;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let s = "";
  for await (const c of req) s += c;
  if (req.url === "/v1/chat/completions") {
    const body = JSON.parse(s);
    assert.equal(body.stream, true);
    res.setHeader("Content-Type", "text/event-stream");
    res.write(
      "data: " +
        JSON.stringify({
          choices: [{ index: 0, delta: { content: "你好😀" }, finish_reason: null }],
        }) +
        "\n\n",
    );
    await new Promise((r) => setTimeout(r, 800));
    if (!res.destroyed) {
      res.end(
        "data: " +
          JSON.stringify({
            choices: [{ index: 0, delta: { content: "，流式建议" }, finish_reason: null }],
          }) +
          "\n\n" +
          "data: " +
          JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) +
          "\n\n",
      );
    }
    return;
  }
  if (req.url === "/result") finish(JSON.parse(s));
  else console.log(s);
  res.end("ok");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const frameQA = String.raw`
;(async()=>{const checks=[];try{const wait=async(test)=>{for(let i=0;i<160;i++){if(test())return;await new Promise(r=>setTimeout(r,100));}throw Error('UI did not update: '+JSON.stringify({active:document.activeElement?.outerHTML.slice(0,160),selection:document.querySelector('.lde-canvas .tiptap')?.editor?.state.selection.toJSON(),popover:document.querySelector('.lde-ai-popover')?.innerText,quick:document.querySelector('.lde-quick-content')?.value}));};
const call=(name,args)=>window.lumo.invoke(name,args);
await call('storage.set',{key:'draft',value:{text:'中文😀'}});if((await call('storage.get',{key:'draft'})).text!=='中文😀')throw Error('storage roundtrip');
await call('storage.batch',{operations:[{type:'set',collection:'notes',key:'a',value:{body:'复核通过'}},{type:'set',collection:'notes',key:'b',value:2}]});const list=await call('storage.list',{collection:'notes',includeValues:true});if(list.total!==2)throw Error('collection list');await call('storage.delete',{collection:'notes',key:'b'});if((await call('storage.stats')).records!==2)throw Error('storage stats');checks.push('actual WebKit bridge: shared records, collections, list, batch, delete, stats');
let d=await call('requirements.create',{title:'原生客户端需求验收',text:'目标：😀完整交付。',commandId:crypto.randomUUID()});
d=await call('requirements.comment',{id:d.id,expectedRevision:d.revision,documentRevision:d.documentRevision,anchor:{from:3,to:9,quote:'😀完整交付'},body:'请核对中文与 emoji 的真实选区',kind:'review',commandId:crypto.randomUUID()});
d=await call('requirements.status',{id:d.id,expectedRevision:d.revision,status:'ready',note:'原生验收与讨论已准备',commandId:crypto.randomUUID()});
await wait(()=>document.querySelector('h1')?.textContent==='原生客户端需求验收'&&document.querySelector('.thread')?.textContent.includes('请核对中文'));
if(!document.querySelector('.comment-highlight'))throw Error('comment decoration missing');checks.push('actual plugin UI: persisted requirement, anchored comment, status and bound conversation');
const available=await call('requirements.targets');if(available.sessions.length!==2||available.projects.length!==1)throw Error('association targets missing');
d=await call('requirements.bind',{id:d.id,expectedRevision:d.revision,commandId:crypto.randomUUID(),sessionIds:['qa','qa-b'],projectIds:['qa-p']});
if(d.associations.sessionIds.length!==2||d.associations.projectIds[0]!=='qa-p')throw Error('multiple associations not persisted');
await wait(()=>document.querySelector('.header-binding')?.textContent.includes('3')); 
const free=await call('requirements.create',{title:'独立管理台需求',sessionIds:[],projectIds:[],commandId:crypto.randomUUID()});if(free.associations.sessionIds.length)throw Error('explicit empty associations ignored');
if((await call('requirements.bound')).requirement.id!==d.id)throw Error('independent creation changed current binding');
checks.push('actual WebKit bridge: selectable targets, multiple sessions/project links, independent creation preserves default');
document.querySelector('[aria-label="返回需求列表"]')?.click();
await wait(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.includes('原生客户端需求验收')));
[...document.querySelectorAll('button')].find(b=>b.textContent.includes('原生客户端需求验收')).click();
await wait(()=>document.querySelector('h1')?.textContent==='原生客户端需求验收');
const context=await call('editor.context');if(!Array.isArray(context.roles)||!Array.isArray(context.profiles))throw Error('editor context missing');
const asset=await call('editor.asset',{action:'put',name:'原生像素.png',mime:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII='});
d=await call('requirements.edit',{id:d.id,expectedRevision:d.revision,commandId:crypto.randomUUID(),document:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'请关注图片与验收标准 '},{type:'roleMention',attrs:{id:'product',label:'产品经理'}}]},{type:'media',attrs:{assetId:asset.id,mime:'image/png',name:'原生像素.png'}},{type:'callout',content:[{type:'paragraph',content:[{type:'text',text:'原生富文本预览'}]}]}]},tags:['原生验收'],plannedStart:1794614400000,plannedEnd:1795219200000});
await wait(()=>document.querySelector('.lde-canvas img'));document.querySelector('.lde-canvas img').scrollIntoView({block:'center'});await wait(()=>[...document.querySelectorAll('.lde-canvas img')].some(i=>i.complete&&i.naturalWidth===1));
if(d.mentions[0].roleId!=='product'||!d.mentions[0].context.includes('验收标准'))throw Error('role context missing');
if((await call('editor.asset',{action:'read',id:asset.id})).mime!=='image/png')throw Error('native asset missing');
checks.push('actual native WebKit: shared editor, blob image decode under CSP, role mentions/context, rich JSON, schedules and shared SQLite assets');
let complete=false,firstBeforeComplete=false,chunks=[];const requestId=crypto.randomUUID();const off=window.lumo.on('editor.assist.delta',e=>{if(e.requestId!==requestId)return;chunks.push(e.delta);if(!complete)firstBeforeComplete=true;});
const suggestion=await call('editor.assist',{requestId,profileId:'native-stream',text:'原生文档',prompt:'润色'});complete=true;off();if(!firstBeforeComplete||chunks.join('')!==suggestion.text||chunks.length<2)throw Error('native stream did not arrive incrementally');
const cancelId=crypto.randomUUID();let cancelled=false;const offCancel=window.lumo.on('editor.assist.delta',e=>{if(e.requestId===cancelId)void call('editor.cancel',{requestId:cancelId});});try{await call('editor.assist',{requestId:cancelId,profileId:'native-stream',text:'原生文档',prompt:'取消验收'});}catch(e){cancelled=String(e).includes('已停止');}offCancel();if(!cancelled)throw Error('native cancellation failed');
const emptyGroup=await call('requirements.group',{operation:'create',name:'原生空分组',commandId:crypto.randomUUID()});if(!emptyGroup.groups.find(g=>g.name==='原生空分组'))throw Error('native group not saved');
checks.push('actual native WebKit IPC channel: Chinese streamed chunks before completion, cancellation stops request, custom group persistence');
// Exercise the visible popover too: sample the field on insertion, focus and
// every paint, including its disabled -> editable transition after streaming.
const findButton=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
findButton('编辑').click();await wait(()=>document.querySelector('.lde-canvas .tiptap[contenteditable="true"]'));
for(const selector of ['.title-input','.lde-canvas .tiptap']){const element=document.querySelector(selector);element.focus();const s=getComputedStyle(element);if(s.borderWidth!=='0px'||s.outlineStyle!=='none'||s.boxShadow!=='none')throw Error('native editor frame: '+selector+' '+s.cssText);}
const titleX=document.querySelector('.title-input').getBoundingClientRect().x,bodyX=document.querySelector('.lde-toolbar').getBoundingClientRect().x;if(Math.abs(titleX-bodyX)>1)throw Error('native title/editor outer edge alignment');
checks.push('actual native WebKit: focused title and document remain borderless; title aligns with editor outer left edge');
const frames=[];let sampling=true;const sample=phase=>{const f=document.querySelector('.lde-quick-content');if(!f)return;const s=getComputedStyle(f);frames.push({phase,disabled:f.disabled,focused:f===document.activeElement,outline:s.outlineStyle,width:s.outlineWidth,appearance:s.webkitAppearance,radius:s.borderRadius,shadow:s.boxShadow});};
const observer=new MutationObserver(()=>sample('mutation'));observer.observe(document.body,{subtree:true,childList:true,attributes:true});const frame=()=>{if(!sampling)return;sample('paint');requestAnimationFrame(frame);};requestAnimationFrame(frame);
for(const action of ['润色','续写']){const prose=document.querySelector('.lde-canvas .tiptap');if(!prose.editor)throw Error('native Tiptap editor missing');prose.focus();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));prose.editor.chain().focus().setTextSelection({from:1,to:6}).run();await wait(()=>[...document.querySelectorAll('.lde-selection-tools button')].some(b=>b.textContent.trim()===action));[...document.querySelectorAll('.lde-selection-tools button')].find(b=>b.textContent.trim()===action).click();
await wait(()=>{const f=document.querySelector('.lde-quick-content');return f?.disabled&&f.value==='你好😀';});
if(document.querySelector('.lde-ai-popover .lde-ai-stream-status'))throw Error('quick assist redundant status row');if(!document.querySelector('.lde-ai-popover footer button[aria-busy=true]'))throw Error('quick assist loading missing from button');
await wait(()=>{const f=document.querySelector('.lde-quick-content');return f&&!f.disabled&&f.value==='你好😀，流式建议';});
const field=document.querySelector('.lde-quick-content');field.focus();sample('focus');if(getComputedStyle(document.querySelector('.lde-ai-popover')).boxShadow!=='none')throw Error('popover shadow returned');document.querySelector('.lde-ai-popover [aria-label="关闭 AI 辅助"]').click();}
sampling=false;observer.disconnect();if(frames.length<10||!frames.some(f=>f.disabled))throw Error('focus frames missing');for(const f of frames){if((f.outline!=='none'&&f.width!=='0px')||f.appearance!=='none'||f.radius!=='8px')throw Error('native field focus flash: '+JSON.stringify(f));}
checks.push('actual native WebKit visible polish/continue: streamed text while busy, final editable text, no shadow or native outline from first insertion through generation completion ('+frames.length+' samples)');
findButton('阅读').click();await wait(()=>document.querySelector('.lde-canvas .tiptap[contenteditable="false"]'));
const readProse=document.querySelector('.lde-canvas .tiptap');readProse.scrollIntoView({block:'center'});readProse.focus();
await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
readProse.editor.commands.setTextSelection({from:1,to:readProse.editor.state.doc.firstChild.nodeSize-1});
await wait(()=>findButton('评论选中文字'));
const selectedRect=readProse.editor.view.coordsAtPos(readProse.editor.state.selection.from);
findButton('评论选中文字').click();await wait(()=>document.querySelector('#inline-comment-body'));
const localForm=document.querySelector('.selection-action.is-compose'),localBox=localForm.getBoundingClientRect();
if(localBox.top-selectedRect.bottom>100||localBox.bottom<selectedRect.top)throw Error('native inline comment detached from selection');
if(document.querySelector('.side .comment-compose'))throw Error('duplicate sidebar composer');
const field=document.querySelector('#inline-comment-body');field.editor.commands.insertContent('原生就地评论验收');
await wait(()=>!localForm.querySelector('button[type="submit"]').disabled);localForm.querySelector('button[type="submit"]').click();
await wait(()=>!document.querySelector('#inline-comment-body')&&document.querySelector('.thread')?.parentElement.textContent.includes('原生就地评论验收'));
const persisted=await call('requirements.get',{id:d.id});const localComment=persisted.comments.find(c=>c.body==='原生就地评论验收');if(!localComment?.anchor?.quote.includes('@产品经理'))throw Error('native inline original role quote missing');
const decorations=[...document.querySelectorAll('.comment-highlight')];if(!decorations.some(e=>e.classList.contains('lde-role')))throw Error('native role decoration missing');
for(const el of decorations){const s=getComputedStyle(el);if(s.borderBottomWidth!=='0px'||s.textDecorationLine!=='underline'||s.textUnderlineOffset!=='4px'||s.textDecorationThickness!=='2px')throw Error('native comment underline baseline style: '+el.outerHTML);}
checks.push('actual native WebKit: comment composer at selection, original role quote persisted, underline on text and role uses the same baseline offset');
parent.postMessage({requirementsQA:{passed:true,checks,documentId:d.id,revision:d.revision}},'*');
}catch(e){parent.postMessage({requirementsQA:{passed:false,checks,error:String(e)+"\n"+String(e.stack||""),visible:document.querySelector('#root')?.innerText.slice(-2500),images:[...document.images].map(i=>({src:i.src,complete:i.complete,width:i.naturalWidth}))}},'*');}})();`;
await writeFile(
  resolve(output, "index.html"),
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="__TAURI_SCRIPT_NONCE__"><meta name="lumo-plugin-style-nonce" content="__TAURI_STYLE_NONCE__"><link rel="stylesheet" href="test.css"><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from'react';import{createRoot}from'react-dom/client';import{getCurrentWindow}from'@tauri-apps/api/window';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';(async()=>{try{window.addEventListener('focus',()=>window.document.querySelector('iframe')?.focus());await getCurrentWindow().setFocus();const invoke=window.__TAURI_INTERNALS__.invoke;const p=await invoke('install_plugin',{directory:${JSON.stringify(resolve("plugins/requirements"))}});p.enabled=true;await invoke('save_model_key',{profileId:'native-stream',key:'fixture-only-key'});window.__qaState={...initial,profiles:[{id:'native-stream',name:'原生流式验收',protocol:'openai',baseUrl:${JSON.stringify(endpoint + "/v1")},model:'qa'}],notify:()=>{},plugins:[p],workspaces:[{id:'qa-p',name:'原生验收项目',path:'/qa/native'}],sessions:['qa','qa-b'].map(id=>({id,name:'原生无 Git 会话 '+id,workspaceId:'qa-p',agentId:'codex',messages:[],status:'idle',created:Date.now()})),activeSession:'qa',page:'workbench'};window.__qaState.save=async()=>invoke('save_state',{snapshot:window.__qaState});await window.__qaState.save();window.addEventListener('message',async e=>{if(e.data?.requirementsQA)await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify(e.data.requirementsQA)});});createRoot(document.getElementById('root')).render(<PluginHost plugin={{...p,script:p.script+${JSON.stringify(frameQA)}}}/>);}catch(e){await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify({passed:false,error:String(e.stack)})});}})();`,
  },
  bundle: true,
  format: "iife",
  outfile: resolve(output, "test.js"),
  plugins: [
    {
      name: "qa-store",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: "store", namespace: "qa" }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=s=>s(window.__qaState);useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};",
          loader: "js",
        }));
      },
    },
  ],
});
const config = resolve(output, "tauri.qa.json");
const identifier = "studio.lumo.qa.requirements-" + Date.now();
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false, createUpdaterArtifacts: false },
    app: { windows: [{ label: "main", title: "需求空间原生验收", width: 1440, height: 940 }] },
  }),
);
let native;
const run = (args, cwd = process.cwd()) =>
  new Promise((r, j) => {
    const p = spawn(process.execPath, args, { cwd, stdio: "inherit" });
    p.on("exit", (c) => (c === 0 ? r() : j(Error("native build " + c))));
    p.on("error", j);
  });
try {
  await run(
    [
      resolve("node_modules/@tauri-apps/cli/tauri.js"),
      "build",
      "--debug",
      "--no-bundle",
      "--config",
      config,
    ],
    resolve("apps/desktop"),
  );
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let timer;
  const report = await Promise.race([
    done,
    new Promise((_, j) => {
      timer = setTimeout(() => j(Error("native plugin QA timeout")), 90000);
    }),
  ]).finally(() => clearTimeout(timer));
  assert.equal(report.passed, true, JSON.stringify(report));
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify({ ...report, identifier }, null, 2),
  );
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
}
