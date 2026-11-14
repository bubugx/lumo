import sharedUiStyles from "@lumo/ui/style.css?raw";
import type { Plugin } from "../types";

/** Builds the isolated document only. Permissions and request dispatch live in
 * the application service; the React host owns mounting and teardown. */
export function pluginDocument(
  plugin: Plugin,
  token: string,
  runtimeOnly: boolean,
  hostDocument: Document,
): string {
  // Tauri replaces this token with a per-response CSP nonce. A sandboxed
  // srcdoc has an opaque origin in WebKit and cannot load its parent's blob.
  const nonce =
    hostDocument.querySelector<HTMLMetaElement>(
      'meta[name="lumo-plugin-nonce"]',
    )?.content || "";
  const styleNonce =
    hostDocument.querySelector<HTMLMetaElement>(
      'meta[name="lumo-plugin-style-nonce"]',
    )?.content || "";
  const panel = hostDocument.createElement("template");
  panel.innerHTML = plugin.panelHtml;
  panel.content
    .querySelectorAll("style")
    .forEach((style) => style.setAttribute("nonce", styleNonce));
  const initialTheme = getComputedStyle(hostDocument.documentElement);
  const themeCss = [
    "surface",
    "soft",
    "text",
    "muted",
    "border",
    "accent",
    "on-accent",
  ]
    .map(
      (name) =>
        `--${name}:${initialTheme.getPropertyValue(`--${name}`).trim()}`,
    )
    .join(";");
  // load only means the iframe document has loaded. React effects and initial
  // IPC reads can still be pending; retain the host shell until their first paint.
  const readiness = `let booting=true,paint=0;const report=(phase,error)=>parent.postMessage({lumo:true,token,event:'runtime.status',phase,error},'*');const check=()=>{if(!booting||paint)return;paint=requestAnimationFrame(()=>requestAnimationFrame(()=>{paint=0;if(!booting||pending.size)return;const text=document.body.innerText.trim();const visual=document.body.querySelector('canvas,svg,img,input,button');if(!text&&!visual)return;booting=false;observer.disconnect();report('ready');}));};const observer=new MutationObserver(check);addEventListener('load',()=>{observer.observe(document.body,{childList:true,subtree:true,characterData:true});check();});addEventListener('error',e=>{if(booting){booting=false;observer.disconnect();report('error',e.message||'插件启动失败');}});addEventListener('unhandledrejection',e=>{if(booting){booting=false;observer.disconnect();report('error',e.reason?.message||String(e.reason));}});`;
  const runtime = `const token=${JSON.stringify(token)};let seq=0;const pending=new Map(),events=new Map();window.lumo={isRuntime:${runtimeOnly},on:(name,callback)=>{if(!events.has(name))events.set(name,new Set());events.get(name).add(callback);return()=>events.get(name)?.delete(callback);},invoke:(method,args={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});if(booting)report('data');parent.postMessage({lumo:true,token,id,method,args},'*');})};addEventListener('message',e=>{if(e.source!==parent||e.data?.token!==token)return;if(e.data.event){for(const callback of events.get(e.data.event)||[])callback(e.data.detail);return;}if(e.data.theme){for(const [k,v] of Object.entries(e.data.theme))document.documentElement.style.setProperty(k,v);document.documentElement.style.colorScheme=e.data.scheme;return;}const p=pending.get(e.data.id);if(p){pending.delete(e.data.id);e.data.error?p.reject(new Error(e.data.error)):p.resolve(e.data.result);check();}});${readiness}const toolHandlers=new Map();window.lumo.tools={handle:(name,handler)=>{toolHandlers.set(name,handler);return()=>toolHandlers.delete(name);}};window.lumo.on('tools.request',async job=>{try{const handler=toolHandlers.get(job.request.tool);if(!handler)throw Error('插件没有注册此工具处理函数');const result=await handler(job.request.input,{scope:job.request.scope,reference:job.request.reference,sessionId:job.sessionId,commandId:job.commandId});await window.lumo.invoke('tools.respond',{result,claim:job.claim});}catch(error){await window.lumo.invoke('tools.respond',{error:error.message||String(error),claim:job.claim}).catch(()=>{});}});\n${plugin.script}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' 'nonce-${styleNonce}'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src blob:; form-action 'none'; base-uri 'none';"><meta name="lumo-plugin-style-nonce" content="${styleNonce}"><style nonce="${styleNonce}">${sharedUiStyles}:root{${themeCss}}body{font:14px -apple-system,sans-serif;background:var(--surface,#fff);color:var(--text,#42464d);padding:24px;margin:0;box-sizing:border-box}button{border:0;border-radius:8px;background:var(--accent,#35383e);color:var(--on-accent,white);padding:10px 16px;cursor:pointer}textarea{box-sizing:border-box;resize:vertical;font:13px/1.6 -apple-system,sans-serif;width:100%;min-height:100px;background:var(--soft,#fff);color:var(--text,#42464d);border:1px solid var(--border,#ddd);border-radius:8px;padding:8px}</style></head><body>${panel.innerHTML}<script nonce="${nonce}">${runtime.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
}
