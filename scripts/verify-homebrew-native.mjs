import { build } from "vite";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

// Actual WebKit, IPC, installation lifecycle and child processes; Homebrew's
// protocol is a controlled peer. This does not claim an upstream brew install.
const temp = await mkdtemp(join(tmpdir(), "lumo brew native "));
const prefix = join(temp, "prefix");
const bin = join(prefix, "bin");
await mkdir(bin, { recursive: true });
const identifier = "studio.lumo.qa.homebrew-" + Date.now();
const data = join(homedir(), ".lumo/instances", identifier);
const output = resolve("work/deploy/homebrew-native");
const inventory = (version) => ({
  formulae: version
    ? [
        {
          full_name: "gemini-cli",
          installed:
            version === "2.0.0"
              ? [
                  { version: "1.0.0", time: 111 },
                  { version: "2.0.0", time: 222 },
                ]
              : [{ version, time: version.startsWith("1") ? 111 : 222 }],
        },
      ]
    : [],
  casks: [],
});
const probeCommand = join(bin, "cli-use-peer");
await writeFile(
  probeCommand,
  await readFile("apps/desktop/tests/fixtures/cli-use-peer.mjs", "utf8"),
  { mode: 0o755 },
);
await writeFile(join(prefix, "inventory.json"), JSON.stringify(inventory(null)));
await writeFile(
  join(bin, "brew"),
  String.raw`#!${process.execPath}
import {readFileSync,writeFileSync,existsSync,unlinkSync} from 'node:fs';
import {dirname,resolve} from 'node:path';import {fileURLToPath} from 'node:url';
const prefix=resolve(dirname(fileURLToPath(import.meta.url)),'..'),args=process.argv.slice(2);
if(args[0]==='--version'){console.log('Homebrew 5.0.0');process.exit(0)}
if(args[0]==='--prefix'){console.log(prefix);process.exit(0)}
if(args.join(' ')==='info --json=v2 --installed'){console.log(readFileSync(prefix+'/inventory.json','utf8'));process.exit(0)}
if(args.join(' ')==='update'){
 writeFileSync(prefix+'/actions',JSON.stringify(args)+'\n',{flag:'a'});
 if(existsSync(prefix+'/fail-refresh'))process.exit(8);
 if(existsSync(prefix+'/change-refresh'))writeFileSync(prefix+'/inventory.json',readFileSync(prefix+'/inventory.json','utf8').replace('111','112'));
 writeFileSync(prefix+'/refreshed','1');process.exit(0);
}
if(args[1]!=='--formula'||args[2]!=='gemini-cli')process.exit(97);
for(const name of ['HOMEBREW_NO_AUTOREMOVE','HOMEBREW_NO_INSTALL_CLEANUP'])if(process.env[name]!=='1')process.exit(96);
writeFileSync(prefix+'/actions',JSON.stringify(args)+'\n',{flag:'a'});
if(args[0]==='uninstall'){
 if(args[3]!=='--force')process.exit(94);
 if(existsSync(prefix+'/fail'))process.exit(9);
 if(existsSync(prefix+'/noop'))process.exit(0);
 writeFileSync(prefix+'/inventory.json',JSON.stringify({formulae:[],casks:[]}));
 if(existsSync(prefix+'/version'))unlinkSync(prefix+'/version');
 if(existsSync(prefix+'/bin/gemini'))unlinkSync(prefix+'/bin/gemini');
 process.exit(0);
}
if(args[0]==='install'&&existsSync(prefix+'/version'))process.exit(0);
if(!['install','upgrade'].includes(args[0]))process.exit(95);
if(args[0]==='upgrade'){if(!existsSync(prefix+'/refreshed'))process.exit(93);unlinkSync(prefix+'/refreshed')}
const version=args[0]==='install'?'1.0.0':'2.0.0',time=args[0]==='install'?111:222;
if(args[0]==='upgrade')await new Promise(done=>setTimeout(done,1200));
writeFileSync(prefix+'/version',version);
writeFileSync(prefix+'/inventory.json',JSON.stringify({formulae:[{full_name:'gemini-cli',installed:args[0]==='upgrade'?[{version:'1.0.0',time:111},{version,time}]:[{version,time}]}],casks:[]}));
writeFileSync(prefix+'/bin/gemini','#!/bin/sh\ncat "'+prefix+'/version"\n',{mode:0o755});
`,
);
await chmod(join(bin, "brew"), 0o755);
const preflight = spawnSync(join(bin, "brew"), ["--version"], { encoding: "utf8" });
if (preflight.status !== 0) {
  await rm(temp, { recursive: true, force: true });
  throw Error("controlled peer failed: " + (preflight.stderr || preflight.error));
}
let finish;
const result = new Promise((done) => {
  finish = done;
});
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    let text = "";
    for await (const part of req) text += part;
    const value = JSON.parse(text || "{}");
    if (req.url === "/result") finish(value);
    if (req.url === "/marker") await writeFile(join(prefix, value.name), "1");
    if (req.url === "/probe-reset") {
      await writeFile(join(prefix, "probe.jsonl"), "");
      await writeFile(join(prefix, "probe-hold"), "1");
    }
    if (req.url === "/probe-release") await rm(join(prefix, "probe-hold"), { force: true });
    if (req.url === "/probe-status") {
      const records = (await readFile(join(prefix, "probe.jsonl"), "utf8").catch(() => ""))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const running = records.filter(({ pid }) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      });
      res.end(JSON.stringify({ records, running }));
      return;
    }
    if (req.url === "/clear")
      for (const name of ["fail", "noop", "fail-refresh", "change-refresh"])
        await rm(join(prefix, name), { force: true });
    if (req.url === "/restore-first")
      await writeFile(join(prefix, "inventory.json"), JSON.stringify(inventory("1.0.0")));
    if (req.url === "/external-change") {
      const current = JSON.parse(await readFile(join(prefix, "inventory.json"), "utf8"));
      current.formulae[0].installed[0].time++;
      await writeFile(join(prefix, "inventory.json"), JSON.stringify(current));
    }
    if (req.url === "/restore")
      await writeFile(join(prefix, "inventory.json"), JSON.stringify(inventory("2.0.0")));
    if (req.url === "/external-existing") {
      await writeFile(join(prefix, "inventory.json"), JSON.stringify(inventory("3.0.0")));
      await writeFile(join(prefix, "version"), "3.0.0");
      await writeFile(join(bin, "gemini"), '#!/bin/sh\ncat "' + join(prefix, "version") + '"\n', {
        mode: 0o755,
      });
    }
    res.end("{}");
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{CliManager}from'./components/CliManager';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import'./styles.less';import'./theme.less';
const check=(v,m)=>{if(!v)throw Error(m)},wait=ms=>new Promise(done=>setTimeout(done,ms));
const until=async(fn,label)=>{for(let i=0;i<600;i++){if(await fn())return;await wait(40)}throw Error('等待超时：'+label)};
const post=(path,value={})=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(value)}).then(r=>{check(r.ok,'fixture control failed');return r});
const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text&&!b.disabled);
(async()=>{try{
 useHub.setState({detect:async()=>{},notify:()=>{}});
 const platform=await call('cli_install_catalog'),selection={agentId:'gemini',methodId:'homebrew',system:platform.system,architecture:platform.architecture};
 const plan=action=>call('cli_install_plan',{...selection,action}),records=()=>call('cli_installations');
 const execute=async action=>{const reviewed=await plan(action),taskId=crypto.randomUUID();check(!reviewed.blockers.length,reviewed.blockers.join('; '));check(reviewed.dependencies.brew===${JSON.stringify(join(bin, "brew"))},'used external brew');const task=await call('cli_install_execute',{...selection,action,taskId,expectedDigest:reviewed.digest});check(task.phase==='succeeded','task did not succeed');return{reviewed,taskId}};
 const first=await execute('install'),installed=(await records()).find(r=>r.agentId==='gemini');check(installed.homebrew.owned&&!installed.managed,'fresh package ownership missing');
 for(const name of ['fail-refresh','change-refresh']){
   const reviewed=await plan('update');check(reviewed.notice.includes('brew update'),'refresh absent from reviewed plan');await post('/marker',{name});let failed=false;
   try{await call('cli_install_execute',{...selection,action:'update',taskId:crypto.randomUUID(),expectedDigest:reviewed.digest})}catch{failed=true}
   check(failed,'failed refresh or migrated package reached upgrade');check((await records()).find(r=>r.agentId==='gemini')?.generation===installed.generation,'refresh failure lost receipt');await post('/clear');await post('/restore-first');
 }
 const probeAgent={id:'gemini',name:'CLI 并发验收',command:${JSON.stringify(probeCommand)},args:[],protocol:'codex',env:{LUMO_QA_CLI_USE_ROOT:${JSON.stringify(prefix)}}};
 const probeStatus=()=>post('/probe-status').then(r=>r.json());
 const assertUseProtected=async()=>{const reviewed=await plan('update');let refused=false;try{await call('cli_install_execute',{...selection,action:'update',taskId:crypto.randomUUID(),expectedDigest:reviewed.digest})}catch(error){refused=String(error).includes('正在查询模型、额度或登录账号')}check(refused,'CLI-use permit did not block installation')};
 for(const kind of ['models','quota']){
   await post('/probe-reset');
   const pending=call(kind==='models'?'discover_agent_models':'agent_quota',{agent:probeAgent});
   await until(async()=>(await probeStatus()).records.some(r=>r.kind===kind),'probe started '+kind);
   await assertUseProtected();
   const other=await call('discover_agent_models',{agent:{...probeAgent,id:'unrelated-qa-agent',env:{...probeAgent.env,LUMO_QA_CLI_USE_NO_HOLD:'1'}}});check(other.some(m=>m.id==='qa-model'),'unrelated Agent blocked');
   await post('/probe-release');await pending;
   check(!(await probeStatus()).running.length,'probe returned before child exit');
 }
 for(const mode of ['exit','close']){
   await post('/probe-reset');
   const login=await call('provider_account_login',{agent:{...probeAgent,instanceId:crypto.randomUUID()}});
   await until(async()=>(await probeStatus()).records.some(r=>r.kind==='login'),'login child started');await assertUseProtected();
   if(mode==='exit'){await call('terminal_write',{id:login.id,data:'done'+String.fromCharCode(10)});await until(async()=>(await call('terminal_list')).some(t=>t.id===login.id&&!t.running),'login child exit')}else await call('terminal_close',{id:login.id});
   await until(async()=>!(await probeStatus()).running.length,'login process reaped');
   await call('terminal_close',{id:login.id});
 }
 for(const mode of ['success','timeout']){
   await post('/probe-reset');
   const pending=call('discover_agent_models',{agent:{...probeAgent,id:'cursor',protocol:'acp',args:['acp']}}).then(models=>({models}),error=>({error:String(error)}));
   await until(async()=>(await probeStatus()).records.some(r=>r.kind==='cursor'),'direct Cursor child started');
   // The guard must reject before preparing or downloading an official plan.
   // An intentionally unmatched digest also prevents mutation on a regression.
   let refused=false;try{await call('cli_install_execute',{agentId:'cursor',methodId:'official-installer',action:'install',taskId:crypto.randomUUID(),expectedDigest:'query-admission-only'})}catch(error){refused=String(error).includes('正在查询模型、额度或登录账号')}check(refused,'direct Cursor query did not protect its executable');
   if(mode==='success')await post('/probe-release');
   const response=await pending;if(mode==='success')check(response.models?.some(m=>m.id==='qa-cursor-model'),'direct Cursor catalog failed');else check(response.error?.includes('超时'),'Cursor timeout diagnosis missing');
   check(!(await probeStatus()).running.length,'direct Cursor returned before child exit');
 }
 createRoot(document.getElementById('root')).render(<CliManager onClose={()=>{}}/>);await until(()=>button('已安装'),'installed view');button('已安装').click();await until(()=>[...document.querySelectorAll('.cli-installer-list button')].some(b=>b.textContent.startsWith('Gemini CLI')),'Gemini row');[...document.querySelectorAll('.cli-installer-list button')].find(b=>b.textContent.startsWith('Gemini CLI')).click();await until(()=>button('更多'),'owned uninstall menu');
 button('检查更新计划').click();await until(()=>button('确认更新'),'update review');button('确认更新').click();await until(async()=>(await call('installation_tasks')).some(t=>!['succeeded','failed','cancelled','interrupted'].includes(t.phase)),'update active');let busyRefused=false;try{await call('discover_agent_models',{agent:{id:'gemini',name:'Gemini',command:'gemini',args:[],env:{},protocol:'acp'}})}catch(error){busyRefused=String(error).includes('正在安装、更新或移除')}check(busyRefused,'model discovery raced CLI mutation');await until(async()=>(await records()).find(r=>r.agentId==='gemini')?.version==='2.0.0','native UI update');await until(()=>button('更多'),'update settled');
 const updated=(await records()).find(r=>r.agentId==='gemini');check(updated.homebrew.owned,'update lost ownership');check(updated.generation!==installed.generation,'update record not activated');
 const before=await plan('remove');await post('/external-change');let refused=false;try{await call('cli_install_execute',{...selection,action:'remove',taskId:crypto.randomUUID(),expectedDigest:before.digest})}catch{refused=true}check(refused,'changed state was not rejected');await post('/restore');
 for(const name of ['fail','noop']){const reviewed=await plan('remove');await post('/marker',{name});let failed=false;try{await call('cli_install_execute',{...selection,action:'remove',taskId:crypto.randomUUID(),expectedDigest:reviewed.digest})}catch{failed=true}check(failed,'failed or no-op uninstall succeeded');check((await records()).find(r=>r.agentId==='gemini')?.generation===updated.generation,'failure lost record');await post('/clear')}
 button('更多').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));await until(()=>document.querySelector('[role=menuitem]')?.textContent==='卸载','remove menu');document.querySelector('[role=menuitem]').click();await until(()=>button('确认卸载'),'native remove review');button('确认卸载').click();await until(async()=>!(await records()).some(r=>r.agentId==='gemini'),'native removal');await until(()=>!document.querySelector('.cli-install-detail h3'),'removed detail closed');
 const tasks=await call('installation_tasks');const removal=tasks.find(t=>t.phase==='succeeded'&&t.detail.includes('完成'));check(removal,'missing durable task receipt');
 const replay=await call('cli_install_execute',{...selection,action:'install',taskId:first.taskId,expectedDigest:first.reviewed.digest});check(replay.id===first.taskId&&replay.phase==='succeeded','completed task replay reran installation');check(!(await records()).some(r=>r.agentId==='gemini'),'replay restored removed package');
 await post('/external-existing');await execute('install');check(!(await records()).find(r=>r.agentId==='gemini').homebrew.owned,'external package adopted');let protectedRemoval=false;try{await plan('remove')}catch{protectedRemoval=true}check(protectedRemoval,'external removal accepted');
 await post('/result',{passed:true,engine:'actual macOS WebKit, production CliManager, native IPC and controlled Homebrew subprocess',upstreamHomebrew:false,nativeInstall:true,uiUpdate:true,uiRemove:true,explicitMetadataRefresh:true,failedRefreshRetainsReceipt:true,refreshMigrationStopsUpgrade:true,existingPackageProtected:true,externalMutationRejected:true,failedAndNoopUninstallRetainReceipt:true,multiVersionFormula:true,discoveryDuringUpdateRefused:true,updateDuringModelAndQuotaQueryRefused:true,updateDuringLoginRefused:true,unrelatedAgentQueryAllowed:true,probeChildrenExitedBeforeReturn:true,loginNaturalExitAndClose:true,cursorDirectQueryProtected:true,cursorSuccessAndTimeoutReaped:true,idempotentReplay:true});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-4000),tasks:await call('installation_tasks').catch(()=>[])})}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "homebrew-native-entry",
        enforce: "pre",
        transform(_, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(temp, "tauri.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [{ label: "main", title: "Lumo 系统包管理原生验收", width: 1000, height: 800 }],
      },
    }),
  );
  await new Promise((done, reject) => {
    const process = spawn(
      globalThis.process.execPath,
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
    process.on("error", reject);
    process.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    cwd: temp,
    stdio: "inherit",
    env: { ...process.env, SHELL: "/bin/sh", PATH: bin + ":" + process.env.PATH },
  });
  let timer;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("native Homebrew verifier timeout")), 120000);
    }),
  ]).finally(() => clearTimeout(timer));
  const actions = (await readFile(join(prefix, "actions"), "utf8").catch(() => ""))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert(
    actions.every((args) =>
      args[0] === "update"
        ? args.length === 1
        : args.length === (args[0] === "uninstall" ? 4 : 3) &&
          args[1] === "--formula" &&
          args[2] === "gemini-cli" &&
          (args[0] !== "uninstall" || args[3] === "--force"),
    ),
  );
  assert(
    actions.some((args, index) => args[0] === "upgrade" && actions[index - 1]?.[0] === "update"),
    "upgrade must follow an explicit successful refresh",
  );
  const final = { ...report, actions, checkedAt: new Date().toISOString() };
  await writeFile(
    "work/agent-install-research/homebrew-native-result.json",
    JSON.stringify(final, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(final));
  console.log("PASS", final);
} finally {
  native?.kill();
  await new Promise((done) => server.close(done));
  await rm(temp, { recursive: true, force: true });
  await rm(data, { recursive: true, force: true });
}
