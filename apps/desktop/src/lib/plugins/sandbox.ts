import sharedUiStyles from "@lumo/ui/style.less?inline";
import { isReducedMotion } from "@lumo/ui/motion";
import type { Plugin } from "../types";

const pluginThemeTokens = [
  "--surface",
  "--soft",
  "--hover",
  "--text",
  "--text-secondary",
  "--muted",
  "--border",
  "--input-border",
  "--accent",
  "--on-accent",
  "--accent-soft",
  "--selection",
  "--selection-text",
  "--strong",
  "--on-strong",
  "--workbench-toolbar",
  "--workbench-selection",
  "--diff-added-surface",
  "--diff-added-text",
  "--diff-removed-surface",
  "--diff-removed-text",
  "--lumo-font",
  "--lumo-radius",
];

export function pluginTheme(document: Document) {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  return {
    locale: root.lang === "en" ? "en" : "zh-CN",
    theme: Object.fromEntries(
      pluginThemeTokens.map((name) => [name, styles.getPropertyValue(name).trim()]),
    ),
    motion: isReducedMotion(document) ? "reduce" : "system",
    scheme: root.dataset.theme === "dark" ? "dark" : "light",
  };
}

/** Builds the isolated document only. Permissions and request dispatch live in
 * the application service; the React host owns mounting and teardown. */
export function pluginDocument(
  plugin: Plugin,
  token: string,
  runtimeOnly: boolean,
  hostDocument: Document,
  nativeSurface = false,
): string {
  // Tauri replaces this token with a per-response CSP nonce. A sandboxed
  // srcdoc has an opaque origin in WebKit and cannot load its parent's blob.
  const nonce = nativeSurface
    ? token.replaceAll("-", "")
    : hostDocument.querySelector<HTMLMetaElement>('meta[name="lumo-plugin-nonce"]')?.content || "";
  const styleNonce = nativeSurface
    ? nonce
    : hostDocument.querySelector<HTMLMetaElement>('meta[name="lumo-plugin-style-nonce"]')
        ?.content || "";
  const panel = hostDocument.createElement("template");
  panel.innerHTML = plugin.panelHtml;
  panel.content
    .querySelectorAll("style")
    .forEach((style) => style.setAttribute("nonce", styleNonce));
  const { theme, scheme, motion, locale } = pluginTheme(hostDocument);
  const themeCss = Object.entries(theme)
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
  // load only means the iframe document has loaded. React effects and initial
  // IPC reads can still be pending. A timer also works for hidden native views,
  // where requestAnimationFrame may be suspended until the view is shown.
  const readiness = `let booting=true,paint=0,lastPhase='';const report=(phase,error)=>{if(phase===lastPhase&&!error)return;lastPhase=phase;send({event:'runtime.status',phase,error});};const check=()=>{if(!booting||paint)return;paint=setTimeout(()=>{paint=0;if(!booting||(pending.size&&!document.querySelector('[data-lumo-ready]')))return;const text=document.body.innerText.trim();const visual=document.body.querySelector('canvas,svg,img,input,button');if(!text&&!visual)return;booting=false;observer.disconnect();report('ready');},40);};const observer=new MutationObserver(check);addEventListener('load',()=>{observer.observe(document.body,{childList:true,subtree:true,characterData:true});check();});addEventListener('error',e=>{booting=false;observer.disconnect();report('error',e.message||text('插件执行失败','Plugin execution failed'));});addEventListener('unhandledrejection',e=>{booting=false;observer.disconnect();report('error',e.reason?.message||String(e.reason));});`;
  const runtime = `const token=${JSON.stringify(token)};const text=(zh,en)=>document.documentElement.lang==='en'?en:zh;let seq=0,port=null;const pending=new Map(),events=new Map(),waiting=[];
// Large history scans can issue pages faster than the native 64-message-per-second limit.
// Leave room for other RPCs and heartbeats. The SDK's pending limit also bounds this queue.
const historyReads=new Set(['execution.journal.read','execution.history.list','execution.history.read','execution.history.table']);
const readQueue=[],recentReads=[];
const readLimit=40,readWindowMs=1000;
let readTimer;
function sendHistoryReads(){
  if(readTimer!==undefined||!readQueue.length)return;
  const now=performance.now();
  while(recentReads.length&&recentReads[0]<=now-readWindowMs)recentReads.shift();
  while(readQueue.length&&recentReads.length<readLimit){
    const request=readQueue.shift();
    if(!pending.has(request.id))continue;
    recentReads.push(now);
    port.postMessage(request);
  }
  if(readQueue.length){
    const delay=Math.ceil(recentReads[0]+readWindowMs-performance.now());
    readTimer=setTimeout(()=>{readTimer=undefined;sendHistoryReads();},Math.max(1,delay));
  }
}
function send(message){
  if(!port)waiting.push(message);
  else if(historyReads.has(message.method)){
    readQueue.push(message);
    sendHistoryReads();
  }else port.postMessage(message);
}
window.lumo={isRuntime:${runtimeOnly},on:(name,callback)=>{if(!events.has(name))events.set(name,new Set());events.get(name).add(callback);return()=>events.get(name)?.delete(callback);},invoke:(method,args={})=>new Promise((resolve,reject)=>{if(pending.size>=16){reject(Error(text('插件并发请求超过限制','Plugin request limit reached')));return;}const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error(text('插件请求超时；已提交的操作请先核对结果','The plugin request timed out. Check the result before retrying.')));},method==='workflow.generate'?150000:60000);pending.set(id,{resolve,reject,timer});if(booting)report('data');send({id,method,args});})};
const receive=data=>{if(data.event){if(data.event==='surface.changed')document.documentElement.dataset.surface=data.detail?.visible?'visible':'hidden';for(const callback of events.get(data.event)||[])try{callback(data.detail);}catch(error){report('error',error.message||String(error));}return;}if(data.theme){if((data.locale==='en'||data.locale==='zh-CN')&&document.documentElement.lang!==data.locale){document.documentElement.lang=data.locale;dispatchEvent(new Event('lumo:language-change'));}document.documentElement.dataset.motion=data.motion==='reduce'?'reduce':'system';for(const[k,v]of Object.entries(data.theme))document.documentElement.style.setProperty(k,v);document.documentElement.style.colorScheme=data.scheme;if(data.scheme){document.documentElement.dataset.theme=data.scheme;document.documentElement.classList.toggle('dark',data.scheme==='dark');}return;}const p=pending.get(data.id);if(p){clearTimeout(p.timer);pending.delete(data.id);data.error?p.reject(new Error(data.error)):p.resolve(data.result);check();}};
addEventListener('message',function connect(e){if(e.source!==parent||e.data?.event!=='runtime.connect'||!e.ports[0]||port)return;port=e.ports[0];port.onmessage=e=>receive(e.data);for(const item of waiting.splice(0))send(item);setInterval(()=>send({event:'runtime.heartbeat'}),1000);});parent.postMessage({event:'runtime.bootstrap'},'*');
${readiness}
const toolHandlers=new Map();window.lumo.tools={handle:(name,handler)=>{toolHandlers.set(name,handler);return()=>toolHandlers.delete(name);}};window.lumo.on('tools.request',async job=>{try{const handler=toolHandlers.get(job.request.tool);if(!handler)throw Error(text('插件没有注册此工具处理函数','The plugin did not register a handler for this tool'));const result=await handler(job.request.input,{scope:job.request.scope,reference:job.request.reference,sessionId:job.sessionId,commandId:job.commandId});await window.lumo.invoke('tools.respond',{result,claim:job.claim});}catch(error){await window.lumo.invoke('tools.respond',{error:error.message||String(error),claim:job.claim}).catch(()=>{});}});\n${plugin.script}`;

  return `<!doctype html><html lang="${locale}" data-lumo-plugin class="${scheme === "dark" ? "dark" : ""}" data-theme="${scheme}" data-motion="${motion}" data-surface="${runtimeOnly ? "hidden" : "visible"}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' 'nonce-${styleNonce}'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src blob:; form-action 'none'; base-uri 'none';"><meta name="lumo-plugin-style-nonce" content="${styleNonce}"><style nonce="${styleNonce}">${sharedUiStyles}:root{${themeCss}}body{font:14px -apple-system,sans-serif;background:var(--surface,#fff);color:var(--text,#42464d);padding:24px;margin:0;box-sizing:border-box}button{border:0;border-radius:8px;background:var(--accent,#35383e);color:var(--on-accent,white);padding:10px 16px;cursor:pointer}textarea{box-sizing:border-box;resize:vertical;font:13px/1.6 -apple-system,sans-serif;width:100%;min-height:100px;background:var(--soft,#fff);color:var(--text,#42464d);border:1px solid var(--border,#ddd);border-radius:8px;padding:8px}</style></head><body>${panel.innerHTML}<script nonce="${nonce}">${runtime.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
}
