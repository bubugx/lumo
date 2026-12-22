// Real WebKit plugin mirror with isolated synthetic data; no user documents are touched.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, rm, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
const exec = promisify(execFile),
  output = resolve(process.env.LUMO_QA_OUTPUT || "work/interaction-fixes-20261116/native");
await mkdir(output, { recursive: true });
const identifier = "studio.lumo.qa.mirror-" + Date.now();
const qaRoot = resolve(homedir(), ".lumo/instances", identifier);
let finish, child, timeout, browserViewport;
const done = new Promise((r) => (finish = r)),
  progress = [],
  captureErrors = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method === "GET") {
      if (req.url === "/viewport.json") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(browserViewport || {}));
        return;
      }
      const name = req.url === "/browser" ? "index.html" : req.url.slice(1);
      if (!["index.html", "site.css", "app.js", "module.js", "metrics.json"].includes(name)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader(
        "content-type",
        name.endsWith(".css")
          ? "text/css"
          : name.endsWith(".js")
            ? "text/javascript"
            : name.endsWith(".json")
              ? "application/json"
              : "text/html",
      );
      res.end(await readFile(output + "/site/" + name, "utf8"));
      return;
    }
    const row = JSON.parse(raw);
    if (row.check === "browser-viewport") browserViewport = row;
    if (req.url === "/done") finish(row);
    else {
      progress.push(row);
      console.log(JSON.stringify(row));
      if (row.capture) {
        try {
          const { stdout } = await exec("swift", [output + "/window-id.swift", String(child.pid)]);
          assert(stdout.trim(), "Native window is unavailable for capture");
          await exec("screencapture", [
            "-x",
            "-l" + stdout.trim(),
            output + "/" + row.capture + ".png",
          ]);
        } catch (error) {
          captureErrors.push({ capture: row.capture, error: String(error) });
          console.warn("Capture unavailable: " + row.capture);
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
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
await writeFile(
  output + "/window-id.swift",
  `import CoreGraphics
import Foundation
let pid=Int(CommandLine.arguments[1])!
let rows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as! [[String:Any]]
if let row=rows.first(where:{($0[kCGWindowOwnerPID as String] as? Int)==pid && ($0[kCGWindowLayer as String] as? Int)==0}) {print(row[kCGWindowNumber as String]!)}
`,
);
const fixture = output + "/site";
await mkdir(fixture, { recursive: true });
await mkdir(output + "/public/mascot", { recursive: true });
await copyFile(resolve("apps/desktop/public/mascot/lumo.png"), output + "/public/mascot/lumo.png");
for (const name of [
  "example.ts",
  ".prettierignore",
  "README.md",
  "report.pdf",
  "document.docx",
  "slides.pptx",
])
  await writeFile(fixture + "/" + name, "QA icon fixture");
const previewImage = new PNG({ width: 1200, height: 800 });
for (let index = 0; index < previewImage.data.length; index += 4) {
  previewImage.data.set([205, 232, 221, 255], index);
}
const originalImage = PNG.sync.write(previewImage);
await writeFile(fixture + "/pinch-preview.png", originalImage);
await writeFile(
  fixture + "/large-preview.md",
  "# Native paged preview\n" +
    "File preview reads the next chunk through the native transport.\n".repeat(100000),
);
await writeFile(
  fixture + "/site.css",
  "body{margin:0;background:#d5eee4;color:rgb(12,34,56)}h1{padding:24px}.grid{display:grid;grid-template-columns:repeat(3,1fr)}.probe{width:100px;font-size:16px} @media(max-width:500px){body{background:red}.grid{grid-template-columns:1fr}}",
);
await writeFile(fixture + "/metrics.json", '{"ok":true}');
await writeFile(fixture + "/module.js", "export const label='HTML样式和脚本正常'");
await writeFile(
  fixture + "/app.js",
  "import{label}from './module.js';const metrics=await fetch('./metrics.json').then(r=>r.json());localStorage.getItem('preview-theme');document.querySelector('h1').textContent='HTML样式和脚本正常';parent.postMessage({qa:'html',color:getComputedStyle(document.body).color,width:innerWidth,height:innerHeight},'*');" +
    `const report=()=>fetch(${JSON.stringify(endpoint + "/progress")},{method:'POST',body:JSON.stringify({check:'browser-viewport',width:innerWidth,columns:getComputedStyle(document.querySelector('.grid')).gridTemplateColumns.split(' ').length,probe:document.querySelector('.probe').getBoundingClientRect().width,font:getComputedStyle(document.querySelector('.probe')).fontSize})});addEventListener('resize',report);report();`,
);
await writeFile(
  fixture + "/index.html",
  `<meta charset="utf-8"><link rel="stylesheet" href="site.css"><h1>正在加载脚本</h1><div class="grid"><div class="probe">固定字号</div><div>第二列</div><div>第三列</div></div><script type="module" src="app.js"></script>`,
);
await writeFile(
  output + "/index.html",
  '<meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}#file{position:absolute;left:30px;top:100px;width:1100px;height:650px}</style><div id="root"></div><script type="module" src="/test.tsx"></script>',
);
const source = `
import{CliManager}from'./apps/desktop/src/components/CliManager';import'./packages/ui/style.less';import{portableHTML}from'./apps/desktop/src/lib/portable-html';import React,{useState}from'react';import{createRoot}from'react-dom/client';import{FileWorkbench}from'./apps/desktop/src/components/FileWorkbench';import{StartupScreen}from'./apps/desktop/src/components/StartupScreen';import{ImagePreviewDialog}from'./apps/desktop/src/components/ImagePreviewDialog';import'./apps/desktop/src/startup.less';import{Browser}from'./apps/desktop/src/components/Browser';import{ToolSurface}from'./apps/desktop/src/components/ToolSurface';import{initial}from'./apps/desktop/src/lib/hub-defaults';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const invoke=window.__TAURI_INTERNALS__.invoke,endpoint=${JSON.stringify(endpoint)};
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),assert=(ok,message)=>{if(!ok)throw Error(message)};
const report=row=>fetch(endpoint+'/progress',{method:'POST',body:JSON.stringify(row)});
const wait=async(fn,label)=>{for(let i=0;i<200;i++){if(fn())return;await sleep(40);}throw Error('Timeout '+label)};
let html;
const openingThumbnail='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="120"><rect width="40" height="120" fill="#bddacf"/></svg>');
const openingOriginal='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="2400"><rect width="800" height="2400" fill="#bddacf"/></svg>');
const openingSmall='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="#bddacf"/></svg>');
function OpeningImage(){const[ready,setReady]=useState(false);React.useEffect(()=>{const timer=setTimeout(()=>setReady(true),350);return()=>clearTimeout(timer)},[]);return <><img src={ready?openingOriginal:openingThumbnail} data-thumbnail={!ready||undefined}/>{!ready&&<p role="status">正在加载图片…</p>}</>}
window.addEventListener('message',e=>{if(e.data?.qa==='html'){html=e.data;report({check:'html-script',...html})}});
window.addEventListener('error',e=>report({check:'webview-error',error:e.message}));window.addEventListener('unhandledrejection',e=>report({check:'rejection',error:String(e.reason)}));
(async()=>{try{
await invoke('plugin:window|set_focus',{label:'main'});const portable=await portableHTML(${JSON.stringify(fixture)},'index.html',await invoke('read_workspace_file',{cwd:${JSON.stringify(fixture)},path:'index.html'}));const doc=new DOMParser().parseFromString(new TextDecoder().decode(Uint8Array.from(atob(portable.data),c=>c.charCodeAt(0))),'text/html');assert(doc.querySelector('link').getAttribute('href').startsWith('data:text/css;base64,'),'CSS not embedded');const script=atob(doc.querySelector('script').getAttribute('src').split(',')[1]);assert(script.includes('data:text/javascript;base64,')&&script.includes('data:application/json;base64,'),'module/fetch dependencies not embedded');await report({check:'portable-html',bytes:portable.bytes});window.__qaState={...initial,detections:[],plugins:[],sessions:[],workspaces:[],notify:message=>report({check:'notice',message}),save:async()=>{},update:()=>{}};
let mode,mirror,cold,resize,openFile,start;function App(){const[boot,setBoot]=useState(true),[m,setM]=useState(false),[browser,setB]=useState(false),[size,setSize]=useState({width:960,height:610}),[key,setKey]=useState(0),[path,setPath]=useState('index.html');openFile=setPath;start=()=>setBoot(false);mode=setB;mirror=setM;resize=setSize;cold=()=>{setM(true);setKey(k=>k+1)};return boot?<StartupScreen error='' onRetry={()=>{}}/>:browser?<div className={m?'tool-mirror-card':''} style={m?{position:'absolute',right:24,top:280,width:292,height:220}:{position:'absolute',left:30,top:100,width:size.width,height:size.height}}><ToolSurface mirrored={m} surfaceSize={size}><Browser key={key} visible tab={{id:'qa-browser',kind:'browser',sessionId:'qa',url:endpoint+'/browser',revision:1}} mirror={m} surfaceSize={size}/></ToolSurface></div>:<div id="file"><FileWorkbench cwd=${JSON.stringify(fixture)} tab={{id:'qa-file',kind:'files',sessionId:'qa',files:[{id:path,path}],activeFileId:path,revision:1}}/></div>};createRoot(document.getElementById('root')).render(<App/>);
const dialogHost=document.createElement('div');document.body.append(dialogHost);const dialogRoot=createRoot(dialogHost,{onUncaughtError:(error)=>report({check:'react-error',error:String(error),stack:error.stack})});
for(let round=0;round<3;round++){
 const frames=[];let sampling=true;const sample=()=>{if(!sampling)return;const dialog=document.querySelector('.cli-manager');if(dialog){const r=dialog.getBoundingClientRect();frames.push({center:r.top+r.height/2,height:r.height,width:r.width});}requestAnimationFrame(sample);};requestAnimationFrame(sample);
 dialogRoot.render(<CliManager onClose={()=>{}}/>);await wait(()=>document.querySelector('.cli-inventory-tabs'),'native Agent catalog');await sleep(250);sampling=false;
 assert(frames.length>5&&frames.every(f=>Math.abs(f.center-innerHeight/2)<2),'Agent manager moved off center while loading');
 await report({check:'native-agent-modal-center',round,frames,capture:round===0?'agent-manager-centered':undefined});dialogRoot.render(null);await sleep(180);
}
dialogRoot.unmount();dialogHost.remove();
await wait(()=>document.querySelector('.startup-mark')?.naturalWidth>0,'native Lumo startup mascot');await report({check:'native-startup-mascot',capture:'startup-mascot',src:document.querySelector('.startup-mark').getAttribute('src')});start();
await wait(()=>[...document.querySelectorAll('.workspace-view-modes button')].some(button=>button.textContent.trim()==='预览'),'file preview control');[...document.querySelectorAll('.workspace-view-modes button')].find(button=>button.textContent.trim()==='预览').click();
await wait(()=>document.querySelector('.artifact-html'),'iframe mounted');await sleep(1800);const frame=document.querySelector('.artifact-html');await report({check:'html-preview',capture:'html-preview',src:frame.src,rect:JSON.stringify(frame.getBoundingClientRect()),html});assert(html?.color==='rgb(12, 34, 56)','HTML local CSS/script did not load');assert(html.height>400,'HTML frame collapsed');

const openingHost=document.createElement('div');document.body.append(openingHost);const openingRoot=createRoot(openingHost);
const warmed=new Image();warmed.src=openingSmall;await warmed.decode();
for(const name of ['delayed','cached','cached-again']){
  openingRoot.render(<ImagePreviewDialog key={name} name="打开首帧验收" trigger={<button id={"opening-qa-"+name}>打开首帧验收</button>}>{name==='delayed'?<OpeningImage/>:<img src={openingSmall}/>}</ImagePreviewDialog>);
  await wait(()=>document.querySelector('#opening-qa-'+name),'image opening trigger');
  let sampling=true;const frames=[];
  const sample=()=>{
    if(!sampling)return;
    const view=document.querySelector('.image-viewer-viewport');
    for(const image of document.querySelectorAll('.image-viewer-frame > img')){
      const box=image.getBoundingClientRect(),style=getComputedStyle(image);
      if(image.naturalWidth&&box.width&&box.height&&style.visibility==='visible'&&style.display!=='none'){
        const fit=Math.min(view.clientWidth/image.naturalWidth,view.clientHeight/image.naturalHeight);
        frames.push({time:performance.now(),thumbnail:image.hasAttribute('data-thumbnail'),width:box.width,height:box.height,expectedWidth:image.naturalWidth*fit,expectedHeight:image.naturalHeight*fit});
      }
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);document.querySelector('#opening-qa-'+name).click();
  await wait(()=>document.querySelector('.image-viewer-frame > img:not([data-thumbnail])')?.naturalWidth>0,'opening original');await sleep(180);sampling=false;
  const bad=frames.filter(frame=>frame.thumbnail||Math.abs(frame.width-frame.expectedWidth)>1||Math.abs(frame.height-frame.expectedHeight)>1);
  await report({check:'native-image-opening',name,visibleFrames:frames.length,badFrames:bad,frames,capture:name==='delayed'?'image-opening-fitted':undefined});
  assert(frames.length>2&&!bad.length,'initial image paints at the wrong size: '+name);
  document.querySelector('[aria-label="关闭图片预览"]').click();await wait(()=>!document.querySelector('.image-viewer'),'close first-paint check');
}
openingRoot.unmount();openingHost.remove();

openFile('pinch-preview.png');
await wait(()=>document.querySelector('.artifact-image-stage img')?.naturalWidth===1200,'native PNG preview');
assert(!document.body.textContent.includes('workspaceOnly'),'native preview rejected workspaceOnly');
document.querySelector('.artifact-image-actions button').click();
await wait(()=>document.querySelector('.image-viewer-frame')?.clientWidth>100,'full image loaded');
for(const [path,kind] of Object.entries({'example.ts':'typescript','.prettierignore':'config','README.md':'readme','report.pdf':'pdf','document.docx':'document','slides.pptx':'slides','pinch-preview.png':'image'})){
  assert(document.querySelector('.workspace-file-row[title="'+path+'"] .workspace-file-icon')?.dataset.fileKind===kind,'native file icon mismatch: '+path);
}
assert(document.querySelector('.workspace-file-tab [role="tab"][title="pinch-preview.png"] .workspace-file-icon')?.dataset.fileKind==='image','native tab icon mismatch');
await report({check:'native-file-type-icons',matched:7,tabMatches:true});
const view=document.querySelector('.image-viewer-viewport'),box=()=>document.querySelector('.image-viewer-frame').getBoundingClientRect();
const fit=box(),point={x:fit.left+fit.width*.6,y:fit.top+fit.height*.45};
const wheel=new WheelEvent('wheel',{ctrlKey:true,deltaY:-Math.log(2)*100,clientX:point.x,clientY:point.y,bubbles:true,cancelable:true});
view.dispatchEvent(wheel);assert(wheel.defaultPrevented,'pinch must prevent browser page zoom');
await wait(()=>Math.abs(box().width-fit.width*2)<2,'Ctrl wheel zoom');
assert(Math.abs(box().left+box().width*.6-point.x)<2&&Math.abs(box().top+box().height*.45-point.y)<2,'pinch anchor moved');
for(const [name,scale] of [['gesturestart',1],['gesturechange',1.5],['gestureend',1.5]]){
  const event=new Event(name,{bubbles:true,cancelable:true});Object.assign(event,{scale,clientX:point.x,clientY:point.y});view.dispatchEvent(event);assert(event.defaultPrevented,'WebKit gesture not consumed');
}
await wait(()=>Math.abs(box().width-fit.width*3)<2,'WebKit gesture zoom');
await report({check:'native-pinch-event-path',capture:'image-zoomed',scale:3,originalWidth:1200,anchorPreserved:true,physicalGesture:false});
view.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-10000,bubbles:true,cancelable:true}));
await wait(()=>Math.abs(box().width-fit.width*4)<2,'maximum zoom clamp');
view.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:10000,bubbles:true,cancelable:true}));
await wait(()=>Math.abs(box().width-fit.width*.25)<2,'minimum zoom clamp');
document.querySelector('.image-viewer-fit').click();await wait(()=>Math.abs(box().width-fit.width)<2,'reset zoom');
view.dispatchEvent(new WheelEvent('wheel',{deltaY:80,bubbles:true,cancelable:true}));await sleep(60);assert(Math.abs(box().width-fit.width)<2,'normal scrolling zoomed');
const clickLabel=label=>{const button=document.querySelector('[aria-label="'+label+'"]');assert(button,'missing button '+label);button.click()};
clickLabel('添加评论');
await wait(()=>document.querySelector('[aria-label="添加评论"]')?.getAttribute('aria-pressed')==='true','comment tool selected');
const pinPoint=box();document.querySelector('.image-viewer-frame').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:pinPoint.left+pinPoint.width*.4,clientY:pinPoint.top+pinPoint.height*.4}));
await wait(()=>document.querySelector('[aria-label="图片评论"]'),'native comment editor');
const setComment=async text=>{const field=document.querySelector('[aria-label="图片评论"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,text);field.dispatchEvent(new Event('input',{bubbles:true}));await sleep(0);};
await setComment('原生评论');await wait(()=>!document.querySelector('.image-comment-save').disabled,'comment draft accepted');document.querySelector('.image-comment-save').click();
await wait(()=>document.querySelectorAll('.image-viewer-pin[data-comment-number]').length===1&&!document.querySelector('.image-comment-editor'),'comment saved');
assert(document.querySelector('.image-viewer-comment-count').textContent==='1 条评论','comment count missing');
assert(!document.querySelector('.image-viewer-options'),'comment list panel remains visible');
clickLabel('编辑评论 1');await wait(()=>document.querySelector('[aria-label="图片评论"]')?.value==='原生评论','reopen comment');
await setComment('修改后的原生评论');document.querySelector('.image-comment-save').click();await wait(()=>!document.querySelector('.image-comment-editor'),'comment update saved');
assert(document.querySelectorAll('.image-viewer-pin[data-comment-number]').length===1,'editing duplicated comment');
clickLabel('编辑评论 1');await wait(()=>document.querySelector('[aria-label="图片评论"]')?.value==='修改后的原生评论','native comment text updated');
clickLabel('删除评论');await wait(()=>!document.querySelector('.image-viewer-pin[data-comment-number]'),'native comment deleted');
clickLabel('撤销');await wait(()=>document.querySelector('.image-viewer-pin[data-comment-number]'),'undo restores comment');
clickLabel('编辑评论 1');await wait(()=>document.querySelector('[aria-label="图片评论"]')?.value==='修改后的原生评论','undo preserves updated text');
document.querySelector('.image-comment-cancel').click();await wait(()=>!document.querySelector('.image-comment-editor'),'cancel comment editor');
await report({check:'native-image-comments',count:1,edit:true,delete:true,undo:true,capture:'image-comment-count'});
clickLabel('调整大小');await wait(()=>document.querySelectorAll('.image-viewer-options input[type="number"]').length===2,'resize inputs');
const dimensions=[...document.querySelectorAll('.image-viewer-options input[type="number"]')].map(input=>Number(input.value));
assert(dimensions[0]===1200&&dimensions[1]===800,'view zoom changed bitmap dimensions');
clickLabel('关闭图片预览');await wait(()=>!document.querySelector('.image-viewer'),'close image');
await report({check:'native-preview',capture:'image-preview',dimensions,workspaceOnlyValidated:true});
for(const side of ['top','right','bottom','left']){
  document.querySelector('.artifact-image-actions button').click();
  await wait(()=>document.querySelector('.image-viewer-frame')?.clientWidth>100,'reopen preview for '+side);
  const viewport=document.querySelector('.image-viewer-viewport'),originalWidth=box().width;
  viewport.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:Math.log(2)*100,bubbles:true,cancelable:true}));
  await wait(()=>Math.abs(box().width-originalWidth*.5)<2,'shrink image for '+side);
  document.querySelector('.image-viewer-frame img').click();assert(document.querySelector('.image-viewer'),'image click closed preview');
  const image=box(),area=viewport.getBoundingClientRect(),x=(image.left+image.right)/2,y=(image.top+image.bottom)/2;
  const points={top:[x,(area.top+image.top)/2],right:[(image.right+area.right)/2,y],bottom:[x,(image.bottom+area.bottom)/2],left:[(area.left+image.left)/2,y]};
  const [clientX,clientY]=points[side],target=document.elementFromPoint(clientX,clientY);
  assert(target&&viewport.contains(target)&&!target.closest('.image-viewer-frame'),'blank area hit test failed for '+side);
  target.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX,clientY}));
  await wait(()=>!document.querySelector('.image-viewer'),'close from '+side+' blank area');
}
await report({check:'native-image-background-dismiss',sides:['top','right','bottom','left'],imageClickPreserved:true});
openFile('large-preview.md');await wait(()=>document.querySelector('.paged-file-preview pre')?.textContent.startsWith('# Native paged preview'),'native paged text');
const next=document.querySelector('.paged-file-preview header button:last-child');assert(!next.disabled,'next chunk missing');next.click();
await wait(()=>document.querySelector('.paged-file-preview header span')?.textContent.startsWith('第 2 段'),'next chunk');
await wait(()=>document.querySelector('.paged-file-preview pre')?.textContent.length>100,'next chunk content');
document.querySelector('.paged-file-preview header button').click();await wait(()=>document.querySelector('.paged-file-preview pre')?.textContent.startsWith('# Native paged preview'),'previous chunk');
assert(!document.querySelector('.paged-file-preview [role="alert"]'),'paged preview raised error');
await report({check:'native-paged-preview',capture:'large-preview',nextAndPrevious:true});

mode(true);await sleep(1500);
const dragShield=document.createElement('div');dragShield.className='resize-shield';document.body.append(dragShield);
for(const width of [760,420,680]){
 resize({width,height:610});let metrics;for(let i=0;i<100;i++){metrics=await(await fetch(endpoint+'/viewport.json')).json();if(Math.abs(metrics.width-width)<3)break;await sleep(40);}
 assert(Math.abs(metrics.width-width)<3,'native browser viewport did not resize during drag');assert(metrics.columns===(width<500?1:3),'responsive layout did not reflow');assert(metrics.probe===100&&metrics.font==='16px','browser content was scaled');assert(!document.querySelector('.browser-pixel-mirror'),'drag uses a stretched screenshot');
 await report({check:'native-browser-live-resize',metrics,capture:'live-resize-'+width});
}
dragShield.remove();resize({width:960,height:610});await sleep(300);mirror(true);await wait(()=>document.querySelector('.browser-pixel-mirror')?.naturalWidth>500,'browser pixel mirror');let img=document.querySelector('.browser-pixel-mirror');const width=img.naturalWidth,height=img.naturalHeight,source=img.src;await report({check:'mirror-dimensions',width,height});assert(width>=640&&height>=300,'browser viewport shrunk');await report({check:'browser-mirror',capture:'browser-mirror',width,height});mirror(false);await sleep(700);mirror(true);await wait(()=>document.querySelector('.browser-pixel-mirror')?.naturalWidth>500,'restored mirror');assert(document.querySelector('.browser-pixel-mirror').naturalWidth===width,'viewport changed across toggles');
for(const size of [{width:360,height:640},{width:1040,height:380}]){
mirror(false);resize(size);await sleep(250);mirror(true);await sleep(300);
await wait(()=>document.querySelector('.browser-pixel-mirror')?.naturalWidth>=640,'resized browser mirror');
const i=document.querySelector('.browser-pixel-mirror'),r=i.getBoundingClientRect(),v=document.querySelector('.tool-surface-viewport').getBoundingClientRect();
const scale=Math.min(v.width/size.width,v.height/size.height);
assert(Math.abs(r.width-size.width*scale)<1&&Math.abs(r.height-size.height*scale)<1,'browser mirror scales the axes differently');
assert(Math.abs(r.left+r.right-v.left-v.right)<2&&Math.abs(r.top+r.bottom-v.top-v.bottom)<2,'browser mirror is not centered');
assert(getComputedStyle(i).objectFit==='contain','browser source pixels are stretched');
await report({check:'browser-mirror-proportions',size,card:{width:v.width,height:v.height},capture:size.width===360?'browser-portrait-mirror':undefined});
}
cold();await wait(()=>document.querySelector('.browser-pixel-mirror')?.naturalWidth>=640,'cold browser original viewport');await report({check:'cold-browser-mirror',width:document.querySelector('.browser-pixel-mirror').naturalWidth});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:true,html,width,height,cold:true,portable:true})});
}catch(error){await report({check:'failed',capture:'failed',body:document.body.innerText.slice(0,500)});await fetch(endpoint+'/done',{method:'POST',body:JSON.stringify({passed:false,error:String(error.message||error),stack:error.stack})});}})();
`;
await writeFile(
  output + "/test.tsx",
  source
    .replaceAll("'./apps/", "'" + resolve("apps") + "/")
    .replaceAll("'./packages/", "'" + resolve("packages") + "/"),
);
await build({
  root: output,
  configFile: false,
  base: "./",
  logLevel: "warn",
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: { react: resolve("node_modules/react"), "react-dom": resolve("node_modules/react-dom") },
  },
  plugins: [
    {
      name: "qa-store",
      enforce: "pre",
      resolveId(id) {
        if (/(?:^|\/)store$/.test(id)) return "\0qa-store";
      },
      transform(code, id) {
        if (id.endsWith("/lib/bridge.ts"))
          return code.replace(
            "  if (desktop) {",
            "  if (command === 'cli_install_catalog') await new Promise(resolve => setTimeout(resolve, 100));\n  if (desktop) {",
          );
      },
      load(id) {
        if (id === "\0qa-store")
          return "export const useHub=s=>s?s(window.__qaState):window.__qaState;useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};";
      },
    },
  ],
  build: { outDir: output + "/dist", emptyOutDir: true, chunkSizeWarningLimit: 10000 },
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
          title: "Lumo Native Mirror QA",
          width: 1200,
          height: 850,
          titleBarStyle: "Overlay",
          hiddenTitle: true,
          trafficLightPosition: { x: 12, y: 26 },
        },
      ],
    },
  }),
);
try {
  await new Promise((done, reject) => {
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
        env: process.env,
      },
    );
    build.on("error", reject);
    build.on("exit", (code) =>
      code === 0 ? done() : reject(Error("Native build failed " + code)),
    );
  });
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), output + "/lumo-qa");
  child = spawn(output + "/lumo-qa", [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
  });
  const result = await Promise.race([
    done,
    new Promise(
      (r) =>
        (timeout = setTimeout(() => r({ passed: false, error: "native mirror timeout" }), 60000)),
    ),
  ]);
  assert.deepEqual(
    await readFile(fixture + "/pinch-preview.png"),
    originalImage,
    "Preview zoom modified the original file",
  );
  await writeFile(
    output + "/result.json",
    JSON.stringify({ ...result, progress, captureErrors }, null, 2),
  );
  assert.equal(result.passed, true, JSON.stringify(result));
  console.log(
    "PASS real native file previews, pinch event paths, comments, file icons, paging, HTML resources and browser viewport mirror",
  );
} finally {
  clearTimeout(timeout);
  if (child && child.exitCode === null) {
    const ended = new Promise((r) => child.once("exit", r));
    child.kill();
    await ended;
  }
  await rm(qaRoot, { recursive: true, force: true });
  server.close();
}
