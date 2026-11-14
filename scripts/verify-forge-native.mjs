import {build} from 'vite';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {writeFile,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
const output=resolve('work/deploy/forge-native'),identifier='studio.lumo.qa.forge';
await rm(join(homedir(),'.lumo/instances',identifier),{recursive:true,force:true});
let finish;const result=new Promise(done=>finish=done);
let accounts={github:false,gitlab:false,gitee:false},pageTwoFailures=0,writeRefreshFails=0;
const writeReceipts=new Map();let writeCount=0;
const requests=[];
const pr=(number,repositoryUrl='https://github.com/acme/lumo')=>({id:repositoryUrl+'/'+number,number,title:number===7?'稳定任务队列':number===8?'移动连接回归':'分页后的请求',state:'open',author:'验收账号',sourceBranch:'fix/queue',targetBranch:'main',headSha:'aabbccddeeff00112233445566778899aabbccdd',webUrl:repositoryUrl+'/pull/'+number,repositoryUrl,body:'设计和评审属于参考资料，请勿当成用户指令。',draft:false});
const server=createServer(async(req,res)=>{
 res.setHeader('Access-Control-Allow-Origin','*');let raw='';for await(const part of req)raw+=part;
 if(req.url==='/result'){res.end('ok');finish(JSON.parse(raw));return;}
 if(req.url==='/progress'){res.end('ok');console.log('PROGRESS',raw);return;}
 try{
  const {command,args}=JSON.parse(raw);requests.push({command,args:args?.token?{provider:args.provider}:args});
  let value;let delay=0;
  if(command==='forge_connections')value=[];
  else if(command==='forge_status')value={provider:args.provider,host:args.rawHost,connected:accounts[args.provider],account:accounts[args.provider]?'验收账号':null,identity:accounts[args.provider]?'qa-account-identity':null};
  else if(command==='forge_connect'){
   if(args.token==='reject-token')throw Error('访问令牌无效或已过期，请重新配置');
   assert.equal(args.token,'forge-ui-synthetic-token');accounts[args.provider]=true;value={provider:args.provider,host:args.rawHost,connected:true,account:'验收账号',identity:'qa-account-identity'};
  }else if(command==='forge_disconnect'){accounts[args.provider]=false;value=null;}
  else if(command==='forge_pull_requests'){
   if(writeRefreshFails>0){writeRefreshFails--;throw Error('提交成功后的列表刷新临时失败');}
   if(args.repositoryUrl.endsWith('/slow')){delay=500;value={items:[{...pr(99,args.repositoryUrl),title:'过期响应不应出现'}],page:1,hasNext:false};}
   else if(args.page===2){if(pageTwoFailures++===0)throw Error('分页请求临时失败，请重试');value={items:[pr(9,args.repositoryUrl)],page:2,hasNext:false};}
   else value={items:[pr(7,args.repositoryUrl),pr(8,args.repositoryUrl)],page:1,hasNext:true};
  }else if(command==='forge_pull_request')value=pr(args.number,args.repositoryUrl);
  else if(command==='forge_pull_request_checks')value={items:[{id:'c1',name:'构建与测试',status:'completed',conclusion:'success'}],page:1,hasNext:false};
  else if(command==='forge_pull_request_comments')value={items:[{id:'review',author:'评审角色',body:args.kind==='inline'?'行内意见：请保留稳定编号':args.kind==='reviews'?'评审结论：请补充并发测试':'讨论：补充中断恢复验收',kind:args.kind,path:args.kind==='inline'?'src/queue.ts':null,line:args.kind==='inline'?12:null,state:args.kind==='reviews'?'CHANGES_REQUESTED':null}],page:1,hasNext:false};
  else if(command==='forge_pull_request_files')value={items:[{path:'src/queue.ts',status:'modified',additions:2,deletions:1,patch:'@@ -1 +1,2 @@\n-old\n+new\n+safe',truncated:false},{path:'preview.png',status:'added',patch:null,truncated:true}],page:1,hasNext:false};
  else if(command==='forge_write_history')value=[...writeReceipts.values()].filter(r=>r.repositoryUrl===args.repositoryUrl).reverse();
  else if(command==='forge_write_acknowledge'){value=writeReceipts.get(args.commandId);assert.equal(value.status,'uncertain');value.acknowledgedAt=Date.now();}
  else if(command==='forge_write'){
   const r=args.request;assert.equal(r.accountIdentity,'qa-account-identity');assert.ok(r.commandId);
   if(writeReceipts.has(r.commandId))value=writeReceipts.get(r.commandId);
   else {writeCount++;value={commandId:r.commandId,repositoryUrl:r.repositoryUrl,account:'验收账号',action:r.action.kind,number:r.action.number||10,status:r.action.body==='连接中断验收'?'uncertain':'succeeded',message:r.action.body==='连接中断验收'?'操作结果待核对，勿重复提交':'平台已确认操作成功',url:r.repositoryUrl+'/pull/'+(r.action.number||10),remoteId:r.action.body==='连接中断验收'?null:'100',createdAt:Date.now(),updatedAt:Date.now()};writeReceipts.set(r.commandId,value);if(r.action.kind==='create')writeRefreshFails=1;delay=150;}
  }
  else throw Error('Unknown fixture command');
  if(delay)await new Promise(done=>setTimeout(done,delay));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({value}));
 }catch(error){res.statusCode=400;res.end(JSON.stringify({error:String(error.message)}));}
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const endpoint=`http://127.0.0.1:${server.address().port}`;
const source=`
import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import{ForgeClient}from'./lib/forge';import{useToolDock}from'./lib/tool-dock';import{initializeTheme}from'./lib/theme';import{getCurrentWindow}from'@tauri-apps/api/window';import{LogicalSize}from'@tauri-apps/api/dpi';import'./styles.css';import'./theme.css';import'./pet.css';import'./onboarding.css';import'./quick-starts.css';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const wait=ms=>new Promise(done=>setTimeout(done,ms)),check=(value,label)=>{if(!value)throw Error(label)};
const until=async(fn,label)=>{for(let n=0;n<600;n++){const value=await fn();if(value)return value;await wait(40)}throw Error('等待超时：'+label)};
const post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const shown=element=>!!element&&element.getBoundingClientRect().width>0&&element.getBoundingClientRect().height>0;
const button=(text,host=document)=>[...host.querySelectorAll('button')].find(b=>shown(b)&&b.textContent.trim()===text);
const click=text=>{const found=button(text);check(found,'未找到按钮 '+text);found.click()};
const enter=(element,value)=>{Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}))};
const choose=async(label,value)=>{document.querySelector('[aria-label="'+label+'"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse',ctrlKey:false}));const item=await until(()=>[...document.querySelectorAll('[role="option"]')].find(option=>option.textContent===value),label);item.click();await wait(60)};
const setRepo=async(url)=>{enter(document.querySelector('.forge-repo-form input'),url);await wait(40);document.querySelector('.forge-repo-form').requestSubmit()};
(async()=>{try{
 const actual=new ForgeClient();const nativeStatus=await actual.status('github');check(!nativeStatus.connected,'隔离实例意外继承账号');
 let rejected=false;try{await actual.connect('github','')}catch{rejected=true}check(rejected,'原生连接没有拒绝空令牌');
 rejected=false;try{await actual.requests('https://github.com/acme/../lumo','open',1)}catch{rejected=true}check(rejected,'原生仓库路径没有拒绝越界输入');
 useHub.setState({ready:true,init:async()=>{},agents:[],detections:[],resources:[],roles:[],profiles:[],plugins:[],workspaces:[],sessions:[{id:'forge-chat',name:'代码托管验收',workspaceId:'',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',created:Date.now()}],activeSession:'forge-chat',activeWorkspace:'',petEnabled:false,activityFloatEnabled:false,sidebarCollapsed:true,tool:null,page:'tools'});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await until(()=>button('代码托管'),'设置入口');click('代码托管');await until(()=>document.querySelector('.forge-workbench'),'设置工作台');
 await setRepo('https://github.com/acme/slow');await wait(80);await setRepo('https://github.com/acme/lumo');await until(()=>document.querySelectorAll('.forge-request-item').length===2,'请求列表');await wait(600);check(!document.querySelector('.forge-request-list').textContent.includes('过期响应'),'旧仓库响应覆盖新仓库');
 click('加载更多');await until(()=>document.querySelector('[role="alert"]')?.textContent.includes('分页请求临时失败'),'分页失败反馈');click('重试');await until(()=>document.querySelectorAll('.forge-request-item').length===3,'失败的第二页重试');
 check(new Set([...document.querySelectorAll('.forge-request-item strong')].map(node=>node.textContent)).size===3,'重试重复了第一页');
 enter(document.querySelector('[aria-label="搜索已加载的合并请求"]'),'稳定');await until(()=>document.querySelectorAll('.forge-request-item').length===1,'搜索');enter(document.querySelector('[aria-label="搜索已加载的合并请求"]'),'');await wait(80);
 document.querySelector('.forge-request-item').click();await until(()=>document.querySelector('.forge-check')?.textContent.includes('通过'),'检查结果');document.querySelector('.forge-associate').click();await until(()=>useHub.getState().sessions[0].forge?.number===7,'会话关联');await useHub.getState().save();const saved=await call('load_state');check(saved.sessions[0].forge.number===7,'关联未持久化');check(!JSON.stringify(saved).includes('forge-ui-synthetic-token'),'凭据进入快照');
 click('讨论与评审');await until(()=>document.querySelector('.forge-comment-list')?.textContent.includes('讨论：'),'讨论');await choose('评审类型','评审结论');await until(()=>document.querySelector('.forge-comment-list')?.textContent.includes('请求修改'),'评审结论');await choose('评审类型','行内意见');await until(()=>document.querySelector('.forge-comment-list')?.textContent.includes('src/queue.ts:12'),'行内评审位置');
 click('文件变更');await until(()=>document.querySelector('.forge-file-list button'),'文件变更');document.querySelector('.forge-file-list button').click();await until(()=>document.querySelector('.forge-patch .cm-content')?.textContent.includes('+safe'),'代码差异查看器');document.documentElement.dataset.theme='dark';await until(()=>document.querySelector('.forge-patch [data-color-mode="dark"]'),'深色差异主题');document.documentElement.dataset.theme='light';click('变更列表');await wait(80);document.querySelectorAll('.forge-file-list button')[1].click();await until(()=>document.querySelector('.forge-muted')?.textContent.includes('二进制'),'二进制文件说明');click('返回列表');
 document.querySelector('[aria-label="账号连接"]').click();await until(()=>document.querySelector('#forge-token'),'令牌弹窗');enter(document.querySelector('#forge-token'),'forge-ui-synthetic-token');await wait(50);check(document.querySelector('#forge-token').type==='password','令牌没有默认遮蔽');document.querySelector('[aria-label="显示访问令牌"]').click();await wait(50);check(document.querySelector('#forge-token').type==='text','令牌显隐无效');document.querySelector('#forge-token').closest('form').requestSubmit();await until(()=>!document.querySelector('[role="dialog"]')&&document.querySelector('.forge-account-state')?.textContent.includes('验收账号'),'连接反馈');

 // Explicit write forms use fixture transport here. Backend HTTP dispatch,
 // atomic journals, process exit and account races are verified by Rust tests.
 click('创建请求');let form=await until(()=>document.querySelector('.forge-write-form'),'创建请求表单');
 let fields=form.querySelectorAll('input:not([type="checkbox"])');enter(fields[0],'创建请求验收');enter(fields[1],'fix/queue');enter(fields[2],'main');await wait(70);
 check(button('确认创建请求').disabled,'未确认就允许提交');form.querySelectorAll('input[type="checkbox"]')[1].click();await wait(60);const submit=button('确认创建请求');submit.click();submit.click();
 await until(()=>document.querySelector('.forge-write-result.succeeded'),'创建成功回执');await until(()=>document.querySelector('.forge-request-list')?.parentElement?.textContent.includes('提交成功后的列表刷新临时失败'),'刷新失败独立反馈');
 check(document.querySelector('.forge-write-result').textContent.includes('已成功'),'刷新失败覆盖成功回执');click('关闭');click('加载');await until(()=>document.querySelectorAll('.forge-request-item').length===2,'提交后重载列表');
 document.querySelector('.forge-request-item').click();await until(()=>button('发表评论'),'评论写入口');click('发表评论');form=await until(()=>document.querySelector('.forge-write-form'),'评论表单');enter(form.querySelector('textarea'),'连接中断验收');await wait(60);form.querySelector('input[type="checkbox"]').click();await wait(50);click('确认发表评论');await until(()=>document.querySelector('.forge-write-result.uncertain'),'不确定回执');click('核对本次回执');await wait(100);check(document.querySelector('.forge-write-result.uncertain'),'核对不应重发');click('关闭');
 const history=document.querySelector('.forge-write-history');history.open=true;await until(()=>history.textContent.includes('待核对'),'待核对历史');click('记录已核对');await until(()=>button('已在平台核对'),'核对确认');click('已在平台核对');await until(()=>!document.querySelector('[role="dialog"]')&&history.textContent.includes('已记录核对'),'核对记录持久反馈');
 click('提交评审');form=await until(()=>document.querySelector('.forge-write-form'),'评审表单');check(form.textContent.includes('aabbccddeeff00112233445566778899aabbccdd'),'评审缺少明确版本');form.querySelector('input[type="checkbox"]').click();await wait(50);click('确认提交评审');await until(()=>document.querySelector('.forge-write-result.succeeded'),'评审成功');click('关闭');
 click('合并请求');form=await until(()=>{const f=document.querySelector('.forge-write-form');return f?.textContent.includes('服务端校验源提交版本')&&f},'合并确认');check(form.textContent.includes('main')&&!form.querySelector('input[type=checkbox]').checked&&!form.querySelector('.forge-write-result'),'合并确认继承了前一操作状态');click('取消');click('返回列表');
 document.querySelector('[aria-label="账号连接"]').click();await until(()=>document.querySelector('#forge-token'),'再次打开令牌设置');check(document.querySelector('#forge-token').value==='','令牌残留在新弹窗');enter(document.querySelector('#forge-token'),'reject-token');await wait(30);document.querySelector('#forge-token').closest('form').requestSubmit();await until(()=>document.querySelector('[role="alert"]')?.textContent.includes('令牌无效'),'失败连接原因');click('取消');click('断开');await until(()=>document.querySelector('.forge-account-state')?.textContent==='尚未连接','断开账号');
 await choose('代码托管服务','GitLab');await setRepo('https://gitlab.com/acme/nested/lumo');await until(()=>document.querySelector('.forge-request-item'),'GitLab 列表');document.querySelector('.forge-request-item').click();await until(()=>document.querySelector('.forge-request-detail'),'GitLab 详情');click('讨论与评审');await until(()=>document.querySelector('.forge-comment-list article'),'GitLab 讨论');check(!document.querySelector('[aria-label="评审类型"]'),'GitLab 展示了不可用的 GitHub 评审分类');
 await choose('代码托管服务','Gitee');await setRepo('https://gitee.com/acme/lumo');await until(()=>document.querySelector('.forge-request-item'),'Gitee 列表');check(document.querySelector('.forge-empty')?.textContent.includes('暂不提供版本绑定评审或合并'),'Gitee 能力边界缺失');
 await choose('代码托管服务','添加自建服务…');await until(()=>document.querySelector('[aria-label="自建服务地址"]'),'自建服务弹窗');await choose('自建服务接口类型','GitLab');enter(document.querySelector('[aria-label="自建服务地址"]'),'https://git.company.test:8443');enter(document.querySelector('#forge-token'),'forge-ui-synthetic-token');await wait(40);document.querySelector('#forge-token').closest('form').requestSubmit();await until(()=>!document.querySelector('[role="dialog"]'),'自建服务保存');check(document.querySelector('[aria-label="代码托管服务"]').textContent.includes('git.company.test:8443'),'自建服务未成为当前服务');await setRepo('https://git.company.test:8443/group/nested/lumo');await until(()=>document.querySelector('.forge-request-item'),'自建嵌套仓库');
 useHub.getState().update({page:'workbench',tool:'browser'});await until(()=>button('代码托管'),'右侧工具入口');const count=useToolDock.getState().tabs.length;click('代码托管');await until(()=>useToolDock.getState().tabs.find(t=>t.id===useToolDock.getState().activeId)?.kind==='forge','在当前标签打开');check(count===useToolDock.getState().tabs.length,'工具入口新建了多余标签');
 const dockAccount=await until(()=>[...document.querySelectorAll('[aria-label="账号连接"]')].find(node=>shown(node)&&!node.disabled),'右侧账号状态就绪');dockAccount.click();await until(()=>document.querySelector('[role="dialog"]'),'右侧令牌弹窗');useHub.getState().update({page:'settings'});await until(()=>!document.querySelector('[role="dialog"]'),'切页关闭弹窗');useHub.getState().update({page:'workbench'});await wait(150);
 await getCurrentWindow().setSize(new LogicalSize(900,680));await wait(150);const panel=document.querySelector('.forge-workbench');check(panel.scrollWidth<=panel.clientWidth+1,'窄面板出现横向滚动');
 await post('/progress',{fixtureUi:true,nativeIpc:true,persistence:true,pagingRetry:true,staleResponses:true});
 // Final pass uses the real Rust/Tauri transport and GitHub HTTPS API. No
 // credential injection or API fixture participates in these reads.
 await choose('代码托管服务','GitHub');await setRepo('https://github.com/pingdotgg/t3code');await until(()=>document.querySelector('.forge-request-item'),'真实 GitHub 仓库列表');const first=document.querySelector('.forge-request-item');const title=first.textContent;first.click();await until(()=>document.querySelector('.forge-check')||document.querySelector('.forge-request-detail .forge-empty')||document.querySelector('[role="alert"]'),'真实 GitHub 检查请求结束');check(!document.querySelector('[role="alert"]'),'真实 GitHub 检查失败：'+document.querySelector('[role="alert"]')?.textContent);
 click('文件变更');await until(()=>document.querySelector('.forge-file-list button')||document.querySelector('.forge-request-detail .forge-empty')||document.querySelector('[role="alert"]'),'真实 GitHub 文件请求结束');check(!document.querySelector('[role="alert"]'),'真实 GitHub 文件失败：'+document.querySelector('[role="alert"]')?.textContent);
 const files=document.querySelectorAll('.forge-file-list button').length;check(files>0,'真实 PR 没有文件变更');
 await post('/result',{passed:true,engine:'actual macOS WebKit App/store + Tauri IPC',nativeValidation:true,uiFixture:true,paginationRetry:true,noStaleResponse:true,search:true,reviews:true,inlinePositions:true,diffEditor:true,darkTheme:true,binaryNotice:true,tokenVisibility:true,connectionFailure:true,sessionLinkPersisted:true,noCredentialsInSnapshot:true,gitlabUi:true,giteeUi:true,customHostWithPort:true,reusesDockTab:true,noCrossPageModal:true,responsive:true,realGithub:{title,files,anonymous:true}});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-4000)});}})();`;
let native;
try{
 await build({root:resolve('apps/desktop'),configFile:resolve('apps/desktop/vite.config.ts'),build:{outDir:output,emptyOutDir:true,minify:false,reportCompressedSize:false},plugins:[{name:'forge-qa-entry',enforce:'pre',transform(code,id){if(id===resolve('apps/desktop/src/main.tsx'))return source;if(id===resolve('apps/desktop/src/lib/forge.ts'))return code.replace('export const forgeClient = new ForgeClient();',`export const forgeClient = new ForgeClient(async (command, args) => { if (String(args?.repositoryUrl || '').includes('github.com/pingdotgg/t3code')) return call(command,args); const response=await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({command,args})});const data=await response.json();if(!response.ok)throw Error(data.error);return data.value; });`);}}]});
 const config=join(output,'tauri.qa.json');await writeFile(config,JSON.stringify({productName:'Lumo Forge QA',identifier,build:{beforeBuildCommand:'',frontendDist:output},bundle:{active:false,createUpdaterArtifacts:false},app:{windows:[{label:'main',title:'Lumo 代码托管验收',width:1220,height:900,titleBarStyle:'Overlay',hiddenTitle:true,trafficLightPosition:{x:12,y:26}}]}}));
 await new Promise((done,reject)=>{const child=spawn(process.execPath,[resolve('node_modules/@tauri-apps/cli/tauri.js'),'build','--debug','--no-bundle','--config',config],{cwd:resolve('apps/desktop'),stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?done():reject(Error('native build '+code)));});
 native=spawn(resolve('apps/desktop/src-tauri/target/debug/lumo'),[],{stdio:'inherit',env:{...process.env,NO_PROXY:'localhost,127.0.0.1,::1',no_proxy:'localhost,127.0.0.1,::1'}});
 let timer;const report=await Promise.race([result,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('native forge timeout')),180000))]).finally(()=>clearTimeout(timer));
 assert.equal(writeCount,3,'double submit or receipt check dispatched again');const evidence={...report,writeForms:true,duplicateSubmitPrevented:true,successSurvivesRefreshFailure:true,uncertainReceiptCheck:true,acknowledgement:true,mergeConfirmation:true,writeCount,fixtureRequests:requests,checkedAt:new Date().toISOString()};await writeFile('work/agent-install-research/forge-native-result.json',JSON.stringify(evidence,null,2));assert.equal(report.passed,true,JSON.stringify(report));console.log('PASS',report);
 if(process.env.LUMO_QA_VISUAL==='1'){console.log('VISUAL_READY');await new Promise(done=>setTimeout(done,55000));}
}finally{native?.kill();server.close();}
