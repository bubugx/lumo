import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, chmod, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/deploy/provider-instances-native");
const visual = process.env.LUMO_QA_VISUAL === "1";
const productName = visual ? "Lumo Accounts QA" : "Lumo";
const identifier = "studio.lumo.qa.provider-accounts";
const qaRoot = join(homedir(), ".lumo/instances", identifier);
await rm(qaRoot, { recursive: true, force: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-provider-accounts-"));
const project = join(temp, "project");
await mkdir(project);
const external = join(temp, "external");
await mkdir(external);
await writeFile(join(external, "auth.json"), "external-sentinel");
const command = join(temp, "account peer");
// A direct executable with spaces verifies that login does not use shell interpolation.
await writeFile(command, await readFile("apps/desktop/tests/fixtures/account-peer.mjs", "utf8"));
await chmod(command, 0o700);
const log = join(temp, "account-log.jsonl");
const agents = ["codex", "claude"].map((protocol) => ({
  id: protocol,
  name: protocol === "codex" ? "Codex" : "Claude Code",
  command,
  args: [],
  protocol,
  env: { LUMO_QA_ACCOUNT_LOG: log, CODEX_HOME: protocol === "codex" ? external : undefined },
  color: "#777",
  description: "Local account peer",
}));
// Drop undefined env values before native deserialization.
for (const agent of agents)
  agent.env = Object.fromEntries(
    Object.entries(agent.env).filter(([, value]) => value !== undefined),
  );
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(raw));
  else console.log("PROGRESS", raw);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const source = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,handleEvent}from'./lib/store';import{initial}from'./lib/hub-defaults';import{createHostStream}from'./lib/host-stream';import{call}from'./lib/bridge';import{ProviderAccounts}from'./components/ProviderAccounts';import{instanceAgent,accountKey}from'./lib/provider-instances';import{discoverModels}from'./lib/agent-models';import{listen}from'@tauri-apps/api/event';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(value,label)=>{if(!value)throw Error(label)},state=()=>useHub.getState();
const until=async(fn,label)=>{for(let i=0;i<400;i++){if(await fn())return;await wait(35);}throw Error('等待超时：'+label)};
const post=(path,value)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)});
const agents=${JSON.stringify(agents)};
const press=text=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text&&!b.disabled);check(button,'按钮不可用：'+text);button.click()};
const fill=(label,text)=>{const input=document.querySelector('[aria-label="'+label+'"]');check(input,'输入框缺失：'+label);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,text);input.dispatchEvent(new Event('input',{bubbles:true}));return input};
let closeAccounts,reopenAccounts;function Root(){const[open,setOpen]=React.useState(true);closeAccounts=()=>setOpen(false);reopenAccounts=()=>setOpen(true);return <><App initialOnboarding={false}/>{open&&<ProviderAccounts agent={agents[0]} onClose={()=>setOpen(false)}/>}</>}
(async()=>{try{
 useHub.setState({...initial,ready:true,init:async()=>{},detect:async()=>{},scan:async()=>{},agents,detections:agents.map(a=>({id:a.id,installed:true})),resources:[],roles:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'账号隔离验收',path:${JSON.stringify(project)}}],sessions:[{id:'qa',name:'账号隔离验收',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{'codex//':'default-thread'},messages:[],status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'qa',activeWorkspace:'project',petEnabled:false,sidebarCollapsed:true,tool:null});
 const stream=createHostStream({cursor:()=>state().hostEventCursor||0,replay:cursor=>call('host_event_replay',{cursor,limit:100}),apply:event=>{if(event.kind.startsWith('agent.'))handleEvent({runId:event.commandId,sessionId:event.sessionId,kind:event.kind.slice(6),data:event.data});state().update({hostEventCursor:event.sequence})},error:error=>{throw error}});
 await listen('host-event',event=>stream.receive(event.payload));stream.startPolling(100);
 createRoot(document.getElementById('root')).render(<Root/>);
 await until(()=>document.querySelector('[aria-label="新账号名称"]'),'账号管理弹窗');
 const ids=[];
 for(const name of ['工作账号','私人账号']){
   const input=fill('新账号名称',name);await wait(60);input.closest('form').requestSubmit();
   await until(()=>state().providerInstances.some(item=>item.name===name),'新增账号');
   const instance=state().providerInstances.find(item=>item.name===name);ids.push(instance.id);
   press('登录此账号');
   await until(()=>document.querySelector('[aria-label="账号登录终端"]'),'真实登录终端');
   await until(async()=>{const terminals=await call('terminal_list');return terminals.some(t=>t.sessionId==='account:'+instance.id&&!t.running)},'登录进程结束');
   await until(()=>document.querySelector('[aria-label="账号登录终端"]').textContent.includes('LOCAL_LOGIN_COMPLETE'),'PTY 登录输出');
   press('检查登录');await until(()=>document.querySelector('[role="status"]')?.textContent.includes('检查通过'),'独立账号登录状态');
 }
 fill('账号实例名称','私人账号（已命名）');await wait(60);press('保存名称');await until(()=>state().providerInstances.some(item=>item.name==='私人账号（已命名）'),'账号重命名');
 closeAccounts();await until(()=>!document.querySelector('[aria-label="账号登录终端"]'),'关闭登录弹窗');
 for(const id of ids){
   const agent=instanceAgent(agents[0],state().providerInstances,id);
   const models=await discoverModels(agent,${JSON.stringify(project)},true);check(models.some(model=>model.id==='model-'+id),'模型目录串号');
   state().update({sessions:state().sessions.map(session=>({...session,providerInstanceId:id}))});
   await state().send('ACCOUNT_TASK');await stream.sync();
   check(state().sessions[0].messages.some(message=>message.providerInstanceId===id&&message.status==='completed'&&message.blocks.some(block=>block.text==='ACCOUNT_OUTPUT_'+id)),'实际任务未使用对应账号');
 }
 check(Object.values(state().usageRecords).length===2,'相同线程 ID 的账号用量串用');
 check(state().sessions[0].nativeIds['codex//']==='default-thread','默认实例恢复标识被覆盖');
 for(const id of ids)check(Object.entries(state().sessions[0].nativeIds).some(([key,value])=>key.startsWith(accountKey('codex',id)+'//')&&value==='shared-thread'),'独立恢复标识缺失');
 const claudeId=crypto.randomUUID();const claude={...agents[1],instanceId:claudeId};
 const login=await call('provider_account_login',{agent:claude});await until(async()=>(await call('terminal_list')).some(item=>item.id===login.id&&!item.running),'Claude 独立登录');
 const claudeStatus=await call('detect_agents',{agents:[claude]});check(claudeStatus[0].readiness==='ready','Claude 登录检查目录不一致');
 const claudeModels=await discoverModels(claude,${JSON.stringify(project)},true);check(claudeModels.some(model=>model.id==='model-'+claudeId),'Claude 目录不一致');await call('terminal_close',{id:login.id});
 const holding=state().send('HOLD_ACCOUNT');await until(()=>state().sessions[0].messages.some(message=>message.status==='thinking'&&message.blocks.some(block=>block.text.startsWith('ACCOUNT_OUTPUT_'))),'活跃账号任务');
 let refused=false;try{await call('provider_account_login',{agent:instanceAgent(agents[0],state().providerInstances,ids[1])})}catch{refused=true}check(refused,'执行中允许更换账号凭据');await state().stop();await holding;
 await state().save();const saved=await call('load_state');check(saved.providerInstances.length===2&&saved.sessions[0].providerInstanceId===ids[1],'账号选择未持久化');
 const actual=[];
 for(const [protocol,command] of [['codex',process.env.LUMO_QA_CODEX_COMMAND || 'codex'],['claude',process.env.LUMO_QA_CLAUDE_COMMAND || 'claude']]){
   const [detected]=await call('detect_agents',{agents:[{...agents.find(item=>item.id===protocol),command,env:{OPENAI_API_KEY:'fixture-inherited-key',ANTHROPIC_API_KEY:'fixture-inherited-key'},instanceId:crypto.randomUUID()}]});
   check(detected.installed,'实际 CLI 未安装：'+protocol);check(detected.readiness==='login_required','空白账号继承了外部认证或无法验证：'+protocol+' '+detected.readiness);actual.push({protocol,readiness:detected.readiness});
 }
 stream.stop();if(${visual})reopenAccounts();await post('/result',{passed:true,uiCreateRenameLogin:true,directLoginPty:true,modelsIsolated:true,tasksIsolated:true,nativeIdsIsolated:true,usageIsolated:true,activeLoginRefused:true,persistedSelection:true,realCliIsolation:actual,engine:'actual macOS WebKit'});
}catch(error){await post('/result',{passed:false,error:String(error)+' '+String(error.stack||''),body:document.body.innerText.slice(-3500)});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "provider-account-native-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      productName,
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo 账号实例原生验收",
            width: 1280,
            height: 900,
            titleBarStyle: "Overlay",
            hiddenTitle: true,
            trafficLightPosition: { x: 12, y: 26 },
          },
        ],
      },
    }),
  );
  await new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        ...(visual ? ["--bundles", "app"] : ["--no-bundle"]),
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("Native build " + code))));
  });
  native = spawn(
    resolve(
      visual
        ? "apps/desktop/src-tauri/target/debug/bundle/macos/" +
            productName +
            ".app/Contents/MacOS/lumo"
        : "apps/desktop/src-tauri/target/debug/lumo",
    ),
    [],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        NO_PROXY: "localhost,127.0.0.1,::1",
        no_proxy: "localhost,127.0.0.1,::1",
      },
    },
  );
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(() => reject(Error("native account test timeout")), 150000)),
    ),
  ]).finally(() => clearTimeout(timer));
  assert.equal(
    await readFile(join(external, "auth.json"), "utf8"),
    "external-sentinel",
    "External default credentials were changed",
  );
  const records = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(
    records
      .filter((item) => item.kind === "run")
      .every((item) => item.directory.includes("/instances/" + item.id + "/")),
    "Run escaped isolated account directories",
  );
  const final = { ...report, checkedAt: new Date().toISOString() };
  await writeFile(
    "work/agent-install-research/provider-instances-native-result.json",
    JSON.stringify(final, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", final);
  if (visual) {
    console.log("VISUAL_READY");
    await new Promise((done) => setTimeout(done, 180000));
  }
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
