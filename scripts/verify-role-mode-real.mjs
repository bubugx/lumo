// Real installed Codex + configured model, through the production native role
// scheduler. Runs only in a temporary project and a separate QA app instance.
import { build } from 'vite';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, readFile, copyFile, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
const output=resolve(process.env.LUMO_ROLE_QA_OUTPUT || 'work/role-mode-real');await mkdir(output,{recursive:true});
const project=await mkdtemp(join(tmpdir(),'lumo-role-real-'));
await writeFile(join(project,'sales.csv'),'region,amount\n上海,12\n北京,15\n上海,8\n北京,7\n');
const codex=execFileSync('which',['codex'],{encoding:'utf8'}).trim();
let finish,native;const result=new Promise(r=>finish=r);
const server=createServer(async(req,res)=>{res.setHeader('Access-Control-Allow-Origin','*');let data='';for await(const chunk of req)data+=chunk;res.end('ok');if(req.url==='/result')finish(JSON.parse(data));else console.log('PROGRESS',data)});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const endpoint=`http://127.0.0.1:${server.address().port}`;
const agent={id:'codex',name:'真实 Codex 验收',command:codex,args:[],protocol:'codex',env:{},color:'#777'};
const roles=[['lead','项目统筹','分析目标、选择必要角色、按文件范围和依赖分派，汇总结果。只做统筹，不代替成员执行。'],['analyst','数据分析师','核对 CSV 原始数据，生成准确的结构化统计，使用工具执行计算并验证结果。任务提到历史契约时通过 team_context_search 和 team_context_read 召回，不能猜测。'],['writer','交付文档作者','按任务撰写可验证的说明和核对清单，负责明确的数据口径与使用说明。'],['qa','质量复核员','独立读取实际产物并运行验证，检查所有验收要求和来源。不得只信其他角色的汇报。'],['designer','视觉设计师','仅处理视觉设计和界面配色任务。']].map(([id,name,identity])=>({id,name,identity:identity+' 回执简洁报告结果、证据和问题，长验证脚本保留在文件中，避免在回执重复整份源码。',agentId:'codex',profileId:'',reasoningEffort:'medium',color:'#777'}));
const source=`
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import{initializeTheme}from'./lib/theme';import'./styles.css';import'./theme.css';import'./pet.css';import'./onboarding.css';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const state=()=>useHub.getState(),chat=id=>state().sessions.find(s=>s.id===id),wait=ms=>new Promise(r=>setTimeout(r,ms));
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const until=async(fn,label)=>{for(let i=0;i<6000;i++){if(await fn())return;await wait(200)}throw Error('等待超时：'+label+' / '+state().notice)};
const create=id=>{const s=state().newSession('team','project');state().renameSession(s.id,id);return s.id};
(async()=>{let ticker;try{
 useHub.setState({detect:async()=>useHub.setState({detections:[{id:'codex',installed:true}],detecting:false}),scan:async()=>{}});
 state().update({agents:[${JSON.stringify(agent)}],roles:${JSON.stringify(roles)},roleCatalogVersion:999,detections:[{id:'codex',installed:true}],resources:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'真实角色验收',path:${JSON.stringify(project)}}],sessions:[],activeWorkspace:'project',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null,hostEventCursor:0});
 await state().save();createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);await until(()=>state().ready,'应用初始化');
 const id=create('真实数据交付');
 state().update({sessions:state().sessions.map(s=>s.id===id?{...s,messages:[{id:'contract',role:'user',name:'你',time:1,blocks:[{id:'contract-text',type:'text',text:'历史数据契约 SHARED_SALES_CONTRACT：统计金额按输入整数汇总，结果包含 total、byRegion、rows，城市名称保持中文。此契约用于后续数据任务。'}]}]}:s)});
 ticker=setInterval(()=>{const s=chat(id);void post('/progress',{status:s?.teamRun?.status,detail:s?.teamRun?.detail,tasks:s?.teamRun?.tasks.map(t=>({role:t.roleId,title:t.title,status:t.status}))})},30000);
 await state().send('/goal 处理项目 sales.csv 并实际交付两个独立文件：summary.json 保存精确统计，CHECKLIST.md 写明本次输入、计算与验收方法。先从 team_context 搜索并读取 SHARED_SALES_CONTRACT 历史契约后再安排数据口径，不要预先假设契约字段。按需要自动选择已有角色，两项没有依赖的工作可并行；数据结果由质量角色读取实际文件重新计算验证后交付。无需设计界面、无需用户确认、无需新建角色。完成后在最终答复中提供文件链接和验证证据。');
 await until(()=>['complete','waiting','error'].includes(chat(id)?.teamRun?.status),'真实多角色交付');
 const session=chat(id);if(session.teamRun.status!=='complete')throw Error('真实角色任务没有完成：'+session.teamRun.status+' '+session.teamRun.detail);
 const directed=create('直接指派目录角色');await state().send('@交付文档作者 在项目创建 DIRECT.txt，内容严格为 ROLE_MODE_DIRECT_OK。读取实际文件确认后回复，不要委派其他角色。',[],{mentionIds:['writer']});
 await until(()=>['complete','waiting','error'].includes(chat(directed)?.teamRun?.status),'目录角色直接指派');
 if(chat(directed).teamRun.status!=='complete')throw Error('直接指派没有完成');
 await state().save();
 await post('/result',{passed:true,engine:'installed Codex + configured upstream model + production Tauri/WebKit/SQLite scheduler',sessions:[session,chat(directed)]});
}catch(error){await post('/result',{passed:false,error:String(error),body:document.body.innerText.slice(-5000),sessions:state().sessions})}finally{clearInterval(ticker)}})();`;
try{
 await build({root:resolve('apps/desktop'),configFile:resolve('apps/desktop/vite.config.ts'),build:{outDir:output,emptyOutDir:true},plugins:[{name:'real-role-qa',enforce:'pre',transform(code,id){if(id===resolve('apps/desktop/src/main.tsx'))return source;}}]});
 const config=join(output,'tauri.qa.json');await writeFile(config,JSON.stringify({productName:'Lumo Real Role QA',identifier:'studio.lumo.qa.role-mode-real-'+Date.now(),build:{beforeBuildCommand:'',frontendDist:output},bundle:{active:false,createUpdaterArtifacts:false},app:{windows:[{label:'main',title:'Lumo 真实角色模式验收',width:1200,height:850}]}}));
 await new Promise((done,reject)=>{const p=spawn(process.execPath,[resolve('node_modules/@tauri-apps/cli/tauri.js'),'build','--debug','--no-bundle','--config',config],{cwd:resolve('apps/desktop'),stdio:'inherit'});p.on('error',reject);p.on('exit',c=>c===0?done():reject(Error('native build '+c)))});
 await copyFile(resolve('apps/desktop/src-tauri/target/debug/lumo'),join(output,'native-lumo'));
 native=spawn(join(output,'native-lumo'),[],{stdio:'inherit'});
 let timer;const report=await Promise.race([result,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('real role acceptance timeout')),1800000))]).finally(()=>clearTimeout(timer));
 await writeFile(join(output,'result.json'),JSON.stringify({...report,checkedAt:new Date().toISOString()},null,2));await cp(project,join(output,'artifacts'),{recursive:true});assert(report.passed,report.error);
 const first=report.sessions[0],run=first.teamRun;
 const delivered=name=>{const path=run.governance.finalArtifacts.find(path=>path.split('/').at(-1)===name);assert(path,'missing registered final artifact '+name);const absolute=resolve(project,path);assert(absolute.startsWith(project+'/'),'artifact escaped QA project');return absolute};
 const summary=delivered('summary.json'),checklist=delivered('CHECKLIST.md');
 const stats=JSON.parse(await readFile(summary,'utf8'));assert.equal(stats.total,42);assert.equal(stats.rows,4);assert.deepEqual(stats.byRegion,{'上海':20,'北京':22});
 assert((await readFile(checklist,'utf8')).includes('sales.csv'));assert.equal((await readFile(join(project,'DIRECT.txt'),'utf8')).trim(),'ROLE_MODE_DIRECT_OK');
 assert.equal(run.selectionMode,'auto');assert(run.tasks.some(t=>t.roleId==='analyst'));assert(run.tasks.some(t=>t.roleId==='qa'));assert(!run.tasks.some(t=>t.roleId==='designer'));assert.equal(run.review.verdict,'pass');assert(['simple','standard','complex'].includes(run.governance.complexity));assert(run.governance.brief?.length>0,'missing global working brief');assert(run.tasks.filter(t=>t.phase==='work').every(t=>t.contextSources?.includes('brief')),'worker missing global orientation');
 assert(first.messages.some(m=>m.blocks.some(b=>b.type==='tool'&&JSON.stringify(b).includes('team_context_read'))),'actual model did not recall shared context');
 assert(report.sessions[1].teamRun.tasks.every(t=>t.roleId==='writer'));
 await copyFile(summary,join(output,'summary.json'));await copyFile(checklist,join(output,'CHECKLIST.md'));await writeFile(join(output,'verified.json'),JSON.stringify({passed:true,automaticRoleSelection:true,independentReview:true,liveModelContextRecall:true,directedLibraryRole:true,globalOrientation:true,complexity:run.governance.complexity,brief:run.governance.brief,stats,finalArtifacts:run.governance.finalArtifacts,taskCount:run.tasks.length,roles:[...new Set(run.tasks.map(t=>t.roleId))],checkedAt:new Date().toISOString()},null,2));console.log('PASS real role mode',run.tasks.length);
}finally{native?.kill();server.close();await rm(project,{recursive:true,force:true})}
