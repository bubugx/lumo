import { build } from 'vite';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

// Real App/components and parsers; native filesystem/Agent boundaries use fixtures.
const output=resolve('work/deploy/workbench-ui');
const manifest=JSON.parse(await readFile('plugins/knowledge-studio/lumo.plugin.json','utf8'));
const assets={
  'report.pdf':(await readFile('apps/desktop/src-tauri/tests/fixtures/knowledge/documents/codes.pdf')).toString('base64'),
  'document.docx':(await readFile('apps/desktop/src-tauri/tests/fixtures/knowledge/documents/service.docx')).toString('base64'),
  'slides.pptx':(await readFile('apps/desktop/tests/fixtures/preview.pptx')).toString('base64'),
};
const files={'example.ts':'export const answer: number = 42;\n','README.md':'# Artifact preview\n\nThis document is rendered locally.\n','page.html':'<h1>Local HTML preview</h1>'};
const snapshot={version:1,agentStateVersion:1,agents:[],roles:[],profiles:[],resources:[],sessions:[{id:'qa',name:'验收会话',mode:'single',agentId:'codex',workspaceId:'project',created:1,permissionMode:'auto',nativeIds:{},roleIds:[],messages:[],status:'thinking'}],plugins:[{id:manifest.id,enabled:true,manifest:{...manifest,version:'0.1.2',contributes:{...manifest.contributes,tool:{id:'legacy',label:'知识空间'}}},panelHtml:'<h1>knowledge</h1>',script:''}],workspaces:[{id:'project',name:'QA',path:'/qa'}],activeSession:'qa',activeWorkspace:'project',tool:'files',toolWidth:800,page:'workbench'};
await build({ root:resolve('apps/desktop'), configFile:resolve('apps/desktop/vite.config.ts'), build:{outDir:output,emptyOutDir:true}, plugins:[{
 name:'fixture-native-boundaries',enforce:'pre',
 resolveId(source,importer){if(/(?:^|\/)bridge$/.test(source)&&importer?.includes('/apps/desktop/src/'))return '\0qa-bridge';},
 load(id){if(id!=='\0qa-bridge')return;return `
 export const formatTime=value=>new Date(value).toLocaleTimeString();export const desktop=false;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;
 const snapshot=${JSON.stringify(snapshot)},files=${JSON.stringify(files)},assets=${JSON.stringify(assets)},manifest=${JSON.stringify(manifest)};
 export async function call(command,args={}){
   if(command==='load_state')return structuredClone(snapshot);
   if(command==='save_state')return;
   if(command==='detect_agents')return args.agents.map(a=>({...a,installed:true}));
   if(command==='scan_resources')return [];
   if(command==='list_workspace_files')return args.path?[]:[...Object.keys(files),...Object.keys(assets)].map(name=>({name,path:name,directory:false}));
   if(command==='file_preview_access')return {editable:true};if(['read_workspace_file','read_preview_file'].includes(command)){if(!(args.path in files))throw Error('not a text file');return files[args.path];}
   if(command==='write_workspace_file'){files[args.path]=args.content;window.__qaSaved=args;return;}
   if(command==='git_changes')return {repository:true,branch:'main',files:[{path:'example.ts',status:'M'}]};
   if(command==='git_file_original')return args.path==='example.ts'?'export const answer: number = 1;\\n':'';
   if(['read_workspace_asset','read_preview_asset'].includes(command))return {data:assets[args.path]};
   if(command==='marketplace_catalog'){await new Promise(r=>setTimeout(r,600));if(window.__qaCatalogFail)throw Error('network unavailable');return {plugins:[{id:manifest.id,version:manifest.version,manifest,official:true,author:'Lumo',packageName:'@lumo-app/knowledge-studio'}]};}
   if(command==='marketplace_install')return {id:manifest.id,manifest,enabled:false,panelHtml:'<h1>knowledge</h1>',script:''};
   return null;
 }
 `;},
 transform(code,id){if(id===resolve('apps/desktop/src/main.tsx'))return code+`\nimport {useHub as qaHub} from './lib/store';import {themeColors as qaColors} from './lib/theme';import {useClientUpdates as qaUpdates} from './lib/client-updates';window.__qa={hub:qaHub,colors:qaColors,updates:qaUpdates};`;}
}]});
const server=createServer(async(req,res)=>{
 try {let file=resolve(output,'.'+new URL(req.url,'http://localhost').pathname);if(file!==output&&!file.startsWith(output+'/'))throw Error();if(file===output)file=resolve(output,'index.html');res.setHeader('Content-Type',({'.js':'text/javascript','.mjs':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png'})[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch{res.writeHead(404);res.end();}
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
let qaPage;
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
 const context=await browser.newContext({viewport:{width:1600,height:1000},colorScheme:'light'});
 await context.addInitScript(()=>{if(window===window.top)localStorage.setItem('lumo.onboarding.v1','complete')});
 const page=await context.newPage();qaPage=page;page.setDefaultTimeout(15000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(`http://127.0.0.1:${server.address().port}`);
 await page.waitForFunction(()=>window.__qa?.hub.getState().ready);
 // A fresh right dock now defaults to the browser. Open the file viewer through
 // its visible tool choice, instead of assuming a stale initial files tab.
 await page.getByRole('button',{name:'文件与变更',exact:true}).first().click();
 await page.locator('.file-workbench').waitFor();
 await page.locator('.wordmark').dblclick();
 assert.equal(await page.evaluate(()=>window.getSelection()?.toString()),'');
 await page.locator('.sidebar').evaluate(el=>{ const r=el.getBoundingClientRect(); window.__qaSidebar=r.toJSON(); });
 const side=await page.locator('.sidebar').boundingBox();
 await page.mouse.move(side.x+15,side.y+95);await page.mouse.down();await page.mouse.move(side.x+side.width-15,side.y+400,{steps:12});await page.mouse.up();
 assert.equal(await page.evaluate(()=>window.getSelection()?.toString()),'');
 console.log('PASS sidebar labels reject double-click and drag selection');
 assert.equal(await page.locator('.tool-tabs').getByText('知识空间',{exact:true}).count(),0);
 assert.equal(await page.locator('.tool-tabs').getByText('变更',{exact:true}).count(),0);
 await page.locator('.tool-pane:not([hidden]) .workspace-file-row').filter({hasText:'example.ts'}).click();await page.locator('.cm-line').filter({hasText:'export const answer'}).waitFor();
 const viewer=await page.locator('.workspace-viewer').boundingBox(),tree=await page.locator('.workspace-file-sidebar').boundingBox();assert.ok(viewer.x<tree.x);
 await page.getByRole('button',{name:'差异',exact:true}).click();await page.locator('.cm-deletedChunk').waitFor();
 await page.getByRole('button',{name:'代码',exact:true}).click();const editor=page.getByRole('textbox',{name:'文件代码'});await editor.click();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.insertText('export const answer = 99;');await page.getByRole('button',{name:'保存文件',exact:true}).click();assert.ok((await page.evaluate(()=>window.__qaSaved.content)).includes('99'));
 console.log('PASS unified file layout, CodeMirror highlighting, diff and explicit save');
 await page.locator('.tool-pane:not([hidden]) .workspace-file-row').filter({hasText:'README.md'}).click();await page.getByRole('heading',{name:'Artifact preview',exact:true}).waitFor();await page.getByRole('heading',{name:'Artifact preview',exact:true}).dblclick();assert.ok((await page.evaluate(()=>window.getSelection()?.toString())).length>0);await page.evaluate(()=>window.getSelection()?.removeAllRanges());
 await page.locator('.tool-pane:not([hidden]) .workspace-file-row').filter({hasText:'report.pdf'}).click();await page.locator('.pdf-page canvas').waitFor();await page.waitForFunction(()=>document.querySelector('.pdf-page canvas')?.height>0);
 await page.locator('.tool-pane:not([hidden]) .workspace-file-row').filter({hasText:'document.docx'}).click();await page.locator('section.docx').waitFor();
 await page.locator('.tool-pane:not([hidden]) .workspace-file-row').filter({hasText:'slides.pptx'}).click();await page.getByText('Lumo artifact preview',{exact:true}).waitFor();
 await page.locator('.tool-pane:not([hidden]) .workspace-file-row').filter({hasText:'page.html'}).click();await page.frameLocator('iframe.artifact-html').getByRole('heading',{name:'Local HTML preview'}).waitFor();
 console.log('PASS local Markdown, PDF, DOCX, PPTX and sandboxed HTML previews');
 await page.locator('.tool-pane:not([hidden]) .workspace-file-row').filter({hasText:'example.ts'}).click();await page.emulateMedia({colorScheme:'dark'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');await page.locator('.tool-pane:not([hidden]) .cm-editor').waitFor();
 await page.getByRole('button',{name:'新建标签页',exact:true}).click();assert.equal(await page.getByRole('textbox',{name:'浏览器地址'}).inputValue(),'');
 await page.getByRole('button',{name:'终端',exact:true}).click();await page.locator('.xterm-rows').waitFor();
 const dark=await page.evaluate(()=>window.__qa.colors());assert.notEqual(dark.background,dark.foreground);assert.equal(dark.background,'rgb(25, 26, 29)');
 await mkdir(resolve('work/deploy/screenshots'),{recursive:true});await page.screenshot({path:resolve('work/deploy/screenshots/terminal-dark.png')});
 await page.emulateMedia({colorScheme:'light'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');const light=await page.evaluate(()=>window.__qa.colors());assert.equal(light.background,'rgb(248, 248, 248)');
 await page.screenshot({path:resolve('work/deploy/screenshots/terminal-light.png')});
 console.log('PASS system appearance changes update code and terminal colors with distinct foreground/background');
 await page.getByRole('button',{name:'权限审批：自动审批',exact:true}).click();await page.getByRole('button',{name:/完全访问.*允许 Agent/}).click();await page.getByRole('button',{name:'权限审批：完全访问',exact:true}).waitFor();
 console.log('PASS permission picker remains usable while an Agent is running');
 await page.evaluate(()=>{const h=window.__qa.hub;const t=h.getState().sessions[0];h.setState({send:async(...args)=>{window.__qaRetried=args;}});h.getState().update({sessions:[{...t,status:'error',messages:[{id:'failed-user',role:'user',status:'error',name:'你',time:Date.now(),blocks:[{id:'body',type:'text',text:'失败消息原文'}],attachments:[{id:'attachment',name:'original.txt',path:'/qa/original.txt',size:20,mime:'text/plain'}]}]}]});navigator.clipboard.writeText=async text=>{window.__qaCopied=text;};});
 const user=page.locator('#message-failed-user');await user.locator('.markdown').dblclick();assert.ok((await page.evaluate(()=>window.getSelection()?.toString())).length>0);await page.evaluate(()=>window.getSelection()?.removeAllRanges());await user.getByRole('button',{name:'复制消息',exact:true}).click();assert.equal(await page.evaluate(()=>window.__qaCopied),'失败消息原文');assert.ok(await user.locator('.user-message-actions time').innerText());
 await user.getByRole('button',{name:'编辑',exact:true}).click();await page.locator('.tiptap').filter({hasText:'失败消息原文'}).waitFor();await page.locator('.composer-attachments [title="original.txt"]').waitFor();
 await user.getByRole('button',{name:'重试',exact:true}).click();await page.waitForFunction(()=>!!window.__qaRetried);assert.equal((await page.evaluate(()=>window.__qaRetried))[0],'失败消息原文');assert.equal((await page.evaluate(()=>window.__qaRetried))[1][0].name,'original.txt');
 await page.evaluate(()=>{const h=window.__qa.hub;h.getState().update({sessions:h.getState().sessions.map(t=>({...t,status:'thinking'}))});});assert.equal(await user.getByRole('button',{name:'重试',exact:true}).isDisabled(),true);
 const title=page.locator('.header-title');await title.dblclick();assert.equal(await title.evaluate(el=>getComputedStyle(el).textDecorationLine),'none');
 await page.screenshot({path:resolve('work/deploy/screenshots/message-actions-desktop.png')});console.log('PASS user timestamp/copy, failed-turn edit with attachments, direct retry, busy guard and title double click');
 await page.evaluate(()=>{const h=window.__qa.hub;h.getState().update({roles:[{id:'architect',name:'架构师',avatar:'preset:shield'}],sessions:h.getState().sessions.map(t=>({...t,mode:'team',status:'completed',teamRun:{id:'qa-team',userMessageId:'failed-user',status:'complete',coordinatorId:'architect',tasks:[{id:'qa-task',title:'处理当前指派',instruction:'task',roleId:'architect',status:'completed',dependsOn:[],paths:[],access:'read',phase:'work',messageId:'failed-user'}]}}))});});
 const team=page.locator('.team-workflow.complete');await team.getByRole('status').waitFor();assert.match(await team.getByRole('status').innerText(),/团队协作/);assert.match(await team.locator('.team-progress-count').innerText(),/1\s*\/\s*1/);assert.equal(await team.getByRole('button').count(),0);await page.screenshot({path:resolve('work/deploy/screenshots/team-status.png')});console.log('PASS completed team status and task count remain available without a visualization plugin');

 // An empty conversation sits at the bottom, with a single joined context/input frame.
 await page.evaluate(()=>{const h=window.__qa.hub;h.getState().update({tool:null,sessions:h.getState().sessions.map(t=>({...t,mode:'single',status:'idle',messages:[],teamRun:undefined}))});});
 await page.getByRole('button',{name:'在 QA 中新建会话',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.__qa.hub.getState().sessions.find(t=>t.id===window.__qa.hub.getState().activeSession).workspaceId),'project');
 const composer=await page.locator('.composer').boundingBox(),conversation=await page.locator('.conversation').boundingBox(),bar=await page.locator('.context-bar').boundingBox();
 assert.ok(conversation.y+conversation.height-composer.y-composer.height<55,'empty composer stays near bottom');assert.ok(Math.abs(bar.x-composer.x)<1&&Math.abs(bar.width-composer.width)<1&&Math.abs(bar.y+bar.height-composer.y)<1,'context/editor share one seam');
 const actions=Array.from({length:10},(_,i)=>({id:`cmd-${i}`,type:'tool',text:JSON.stringify({type:'commandExecution',command:`echo ${i}`,status:'completed'})}));
 await page.evaluate(actions=>{const h=window.__qa.hub;h.getState().update({sessions:h.getState().sessions.map(t=>t.id===h.getState().activeSession?{...t,status:'thinking',messages:[{id:'timeline',role:'assistant',name:'Codex',time:Date.now(),status:'thinking',blocks:[{id:'before',type:'text',text:'保留第一段进展'},...actions,{id:'after',type:'text',text:'保留第二段进展'}]}]}:t)});},actions);
 await page.getByText('保留第一段进展',{exact:true}).waitFor();await page.getByText('保留第二段进展',{exact:true}).waitFor();assert.equal(await page.locator('#message-timeline .execution-item').count(),0);await page.locator('#message-timeline .process-toggle').click();assert.equal(await page.locator('#message-timeline .execution-item').count(),10);
 const toggle=page.getByRole('button',{name:'执行概览浮窗',exact:true});if(!await page.locator('.execution-float').isVisible())await toggle.click();await page.locator('.execution-float').waitFor();await toggle.click();await page.locator('.execution-float').waitFor({state:'hidden'});await toggle.click();await page.locator('.execution-float').waitFor();
 await page.evaluate(()=>{const h=window.__qa.hub;h.getState().update({sessions:h.getState().sessions.map(t=>({...t,status:'completed',messages:t.messages.map(m=>({...m,status:'completed'}))}))});});
 await page.getByText('保留第一段进展',{exact:true}).waitFor();await page.getByText('保留第二段进展',{exact:true}).waitFor();
 console.log('PASS bottom composer, joined context frame, project new chat, persistent chronological commentary and activity float toggle');
 await page.evaluate(()=>{const h=window.__qa.hub;h.getState().update({sessions:h.getState().sessions.map(s=>({...s,messages:[],status:'idle'})),tool:''});});
 for(const height of [1000,760]){await page.setViewportSize({width:1600,height});const scroll=await page.locator('.conversation-scroll').boundingBox(),welcome=await page.locator('.welcome').boundingBox(),composer=await page.locator('.composer-area').boundingBox();assert.ok(Math.abs(welcome.y+welcome.height/2-scroll.y-scroll.height/2)<2,JSON.stringify({height,welcome,scroll}));assert.ok(composer.y+composer.height>=height-30);await page.screenshot({path:`work/deploy/screenshots/welcome-centered-${height}.png`});}
 await page.setViewportSize({width:1600,height:1000});console.log('PASS welcome mascot and quick starts centered above the bottom composer at tall and short window heights');

 await page.evaluate(()=>window.__qa.hub.getState().update({page:'tools'}));await page.locator('.settings-tabs').getByRole('button',{name:'插件',exact:true}).click();await page.getByRole('tab',{name:'插件市场',exact:true}).click();await page.getByRole('status').filter({hasText:'正在加载插件'}).waitFor();await page.locator('.marketplace-grid article').waitFor();
 await page.getByRole('button',{name:'更新',exact:true}).click();await page.getByRole('button',{name:'确认下载',exact:true}).click();await page.getByRole('button',{name:'完成',exact:true}).click();await page.getByRole('button',{name:'已安装',exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.__qa.hub.getState().plugins[0].enabled),true);
 console.log('PASS marketplace auto-load, loading state, update detection and enabled-state preservation');
 await page.getByRole('tab',{name:/已安装/}).click();await page.evaluate(()=>window.__qaCatalogFail=true);
 await page.getByRole('tab',{name:'插件市场',exact:true}).click();await page.getByText('插件列表加载失败',{exact:true}).waitFor();
 await page.evaluate(()=>window.__qaCatalogFail=false);await page.getByRole('button',{name:'重试',exact:true}).click();await page.locator('.marketplace-grid article').waitFor();
 console.log('PASS marketplace request failure displays retry and successfully recovers');
 await page.evaluate(()=>window.__qa.updates.setState({opened:false,status:{phase:'available',currentVersion:'0.1.2',version:'0.1.3',downloaded:0,notes:'更新验收'}}));
 const updateButton=page.getByRole('button',{name:'下载更新 v0.1.3',exact:true});await updateButton.waitFor();assert.ok((await updateButton.boundingBox()).y>500);await updateButton.click();await page.getByRole('dialog',{name:'Lumo v0.1.3'}).waitFor();
 await page.getByRole('button',{name:'稍后',exact:true}).click();await updateButton.waitFor();
 await page.screenshot({path:resolve('work/deploy/screenshots/sidebar-update-light.png')});
 await page.emulateMedia({colorScheme:'dark'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');await page.screenshot({path:resolve('work/deploy/screenshots/sidebar-update-dark.png')});
 await page.evaluate(()=>window.__qa.updates.setState({status:{phase:'ready',currentVersion:'0.1.2',version:'0.1.3',downloaded:100,total:100}}));await page.getByRole('button',{name:'安装更新 v0.1.3',exact:true}).click();await page.getByRole('button',{name:'安装并重启',exact:true}).waitFor();await page.getByRole('button',{name:'稍后',exact:true}).click();
 await page.evaluate(()=>window.__qa.updates.setState({status:{phase:'latest',currentVersion:'0.1.3',downloaded:0}}));assert.equal(await page.locator('.client-update-entry').count(),0);
 console.log('PASS prominent bottom-left update entry, direct modal, deferred reminder and ready/latest states in light/dark themes');
 assert.deepEqual(errors,[]);await writeFile(resolve('work/deploy/workbench-ui-result.json'),JSON.stringify({passed:true,checkedAt:new Date().toISOString(),errors},null,2));
} catch(error) { if(qaPage){console.error((await qaPage.locator('body').innerText()).slice(-3500));await qaPage.screenshot({path:resolve('work/deploy/screenshots/workbench-failure.png')});}throw error;} finally {await browser.close();await new Promise(done=>server.close(done));}
