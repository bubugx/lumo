import {build} from 'vite';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdir,writeFile,readFile,copyFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const install=process.argv.includes('--install');
const installDirectory=resolve(process.env.LUMO_QA_INSTALL_PLUGIN||'plugins/figma');
const installManifest=JSON.parse(await readFile(resolve(installDirectory,'lumo.plugin.json'),'utf8'));
const fixture=process.env.LUMO_QA_DESIGN_FIXTURE ? JSON.parse(await readFile(process.env.LUMO_QA_DESIGN_FIXTURE,'utf8')) : undefined;
const fixtureBytes=fixture ? Buffer.byteLength(JSON.stringify(fixture)) : 0;
const transcriptBytes=Number(process.env.LUMO_QA_TRANSCRIPT_BYTES||0);
const output=resolve(process.env.LUMO_QA_OUTPUT_DIRECTORY||(install?'work/design-delivery-installed':'work/design-delivery-native'));
await mkdir(output,{recursive:true});
let finish;const done=new Promise(r=>finish=r);
const server=createServer(async(req,res)=>{res.setHeader('Access-Control-Allow-Origin','*');let body='';for await(const c of req)body+=c;res.end('ok');if(req.url==='/result')finish(JSON.parse(body));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const endpoint='http://127.0.0.1:'+server.address().port;
const frameQA=String.raw`
;(async()=>{try{
 const wait=async(fn)=>{for(let i=0;i<250;i++){if(fn())return;await new Promise(r=>setTimeout(r,80));}throw Error('Design delivery UI timeout: '+document.body.innerText.slice(-1200));};
 if(lumo.isRuntime){const result=await toolHandlers.get('guidance')({},{});if(result.skill!=='lumo-design-delivery'||!result.content.includes('five critique dimensions')||!result.content.includes('design_preview'))throw Error('Bundled Skill is not actually readable');parent.postMessage({guidanceQA:true},'*');return;}
 await wait(()=>document.body.innerText.includes('已打开 delivery.design'));
 if(!document.querySelector('[aria-label="在文件夹中显示"] svg'))throw Error('Missing delivery reveal icon');
 const projects=await lumo.invoke('design.list');if(projects.length!==1)throw Error('Existing exported project duplicated');
 if(document.querySelector('.design-studio')?.dataset.projectId!==projects[0].id)throw Error('Opened management console rather than target project');
 if(projects[0].pageCount>1 && !document.querySelector('[data-node-id]'))throw Error('Real document nodes were not rendered');
 await lumo.invoke('artifact.reveal');
 parent.postMessage({deliveryQA:{passed:true,projectId:projects[0].id,pageCount:projects[0].pageCount,renderedNodes:document.querySelectorAll('[data-node-id]').length,checks:['actual native WebKit Design delivery opened','exported native project reopened without duplication','bundled design_guidance returns actual Skill content','delivery FolderOpen icon and native Finder reveal']}},'*');
}catch(e){parent.postMessage({deliveryQA:{passed:false,error:String(e.message||e)+' '+String(e.stack||'')}},'*');}})();`;
const source=`import React from'react';import{createRoot}from'react-dom/client';import{PluginHost}from'./components/PluginHost';import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';import{openArtifact}from'./lib/file-preview';import{RevealFileButton}from'./components/RevealFileButton';import{call}from'./lib/bridge';import'./theme.css';import'./styles.css';
(async()=>{const report=body=>fetch(${JSON.stringify(endpoint+'/result')},{method:'POST',body:JSON.stringify(body)});try{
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
 let guidance=false,delivery=null;window.addEventListener('message',async e=>{if(e.data?.guidanceQA)guidance=true;if(e.data?.deliveryQA)delivery={...e.data.deliveryQA,clickToCanvasMs:Math.round(performance.now()-started),fixtureBytes:${fixtureBytes},transcriptBytes:${transcriptBytes},panelSaveCount};if(delivery?.passed===false||guidance&&delivery)await report(delivery);});
 createRoot(document.getElementById('root')).render(<><div style={{position:'absolute',right:0,zIndex:99}}><RevealFileButton cwd={${JSON.stringify(output)}} path="brief.md"/></div><PluginHost plugin={{...plugin,script:plugin.script+${JSON.stringify(frameQA)}}}/><PluginHost hidden runtimeOnly plugin={{...plugin,script:plugin.script+${JSON.stringify(frameQA)}}}/></>);
}catch(e){await report({passed:false,error:String(e.message||e)+' '+String(e.stack||'')});}})();`;
let native;
try{
 await build({root:resolve('apps/desktop'),configFile:resolve('apps/desktop/vite.config.ts'),build:{outDir:output,emptyOutDir:true},plugins:[{name:'design-delivery-native-entry',enforce:'pre',transform(_,id){if(id===resolve('apps/desktop/src/main.tsx'))return source;}}]});
 const config=resolve(output,'tauri.qa.json');const identifier=install?'studio.lumo.desktop':'studio.lumo.qa.design-delivery-'+Date.now();
 await writeFile(config,JSON.stringify({identifier,build:{beforeBuildCommand:'',frontendDist:output},bundle:{active:false,createUpdaterArtifacts:false},app:{windows:[{label:'main',title:'Design delivery native QA',width:1200,height:850}]}}));
 await new Promise((r,j)=>{const p=spawn(process.execPath,[resolve('node_modules/@tauri-apps/cli/tauri.js'),'build','--debug','--no-bundle','--config',config],{cwd:resolve('apps/desktop'),stdio:'inherit'});p.on('error',j);p.on('exit',c=>c===0?r():j(Error('build '+c)));});
 await copyFile(resolve('apps/desktop/src-tauri/target/debug/lumo'),resolve(output,'native-lumo'));
 native=spawn(resolve(output,'native-lumo'),[],{stdio:'inherit'});
 let timer;const result=await Promise.race([done,new Promise((_,j)=>timer=setTimeout(()=>j(Error('Native delivery QA timeout')),60000))]).finally(()=>clearTimeout(timer));
 await writeFile(resolve(output,'result.json'),JSON.stringify({...result,identifier,checkedAt:new Date().toISOString()},null,2));
 assert.equal(result.passed,true,JSON.stringify(result));
 if(install){const state=JSON.parse(await readFile('/home/developer/.lumo/workspace.json'));const p=state.plugins.find(p=>p.id===installManifest.id);assert.equal(p.manifest.version,installManifest.version);for(const [key,f] of [['panel','panel.html'],['entry','index.js']])assert.equal(await readFile(resolve(p.path,p.manifest[key]),'utf8'),await readFile(resolve(installDirectory,f),'utf8'));}
 console.log('PASS',result);
}finally{native?.kill();server.close();}
