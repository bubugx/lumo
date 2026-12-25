import { deploymentEnvironment, deploymentOrigin } from "./deployment-environment.mjs";
import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

// Exercise the real Tauri command, task persistence and production React UI.
// Only the index is proxied; package downloads still require public npm/SRI.
const temp = await mkdtemp(join(tmpdir(), "lumo-install-qa-"));
const identifier = "studio.lumo.qa.installation-" + Date.now();
const visual = process.env.LUMO_QA_VISUAL === "1";
const sourcePreflight = process.env.LUMO_QA_SOURCE_PREFLIGHT === "1";
const productName = visual ? "Lumo Installation QA" : "Lumo";
const data = join(homedir(), ".lumo/instances", identifier);
const output = resolve("work/deploy/installation-native");
const origin = deploymentOrigin(deploymentEnvironment());
const index = await (await fetch(origin + "/v1/plugins")).json();
const release = index.plugins.find((p) => p.id === "lumo.knowledge-studio");
assert.ok(release, "missing public release");
const detail = await (await fetch(origin + "/v1/plugins/" + release.id)).json();
let slow = true,
  changed = false,
  finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/v1/plugins") {
    res.end(JSON.stringify({ plugins: [release] }));
    return;
  }
  if (req.url === "/v1/plugins/" + release.id) {
    if (slow) {
      const timer = setTimeout(() => res.end(JSON.stringify(detail)), 25000);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    res.end(JSON.stringify(changed ? { plugin: { ...detail.plugin, version: "99.0.0" } } : detail));
    return;
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/fast") slow = false;
  if (req.url === "/change") changed = true;
  if (req.url === "/result") finish(JSON.parse(body));
  res.end("{}");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{Marketplace}from'./components/Marketplace';import{CliManager}from'./components/CliManager';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import'./styles.less';import'./theme.less';
const wait=ms=>new Promise(r=>setTimeout(r,ms));const check=(v,m)=>{if(!v)throw Error(m)};const until=async(fn,label)=>{for(let i=0;i<3000;i++){if(await fn())return;await wait(40)}throw Error('等待超时：'+label)};
const post=(path,body={})=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(body)});const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
(async()=>{try{
 useHub.setState({plugins:[],save:async()=>{},notify:()=>{},detect:async()=>{}});const reactRoot=createRoot(document.getElementById('root'));reactRoot.render(<Marketplace/>);
 await until(()=>button('安装'),'市场自动加载');button('安装').click();await until(()=>button('确认下载'),'权限审核');check(document.querySelector('[role=dialog]'),'确认没有使用弹窗');check(!document.querySelector('.marketplace-review'),'列表仍有内联确认卡片');button('确认下载').click();
 await until(()=>document.querySelector('.installation-progress')?.textContent.includes('正在下载'),'下载进度');
 check(button('正在安装')?.disabled,'安装中仍允许重复提交');
 await until(()=>button('取消安装')&&!button('取消安装').disabled,'可取消');document.querySelector('[aria-label="关闭插件安装窗口"]').click();await until(()=>!document.querySelector('[role=dialog]'),'下载时关闭弹窗');button('查看进度').click();await until(()=>button('取消安装')&&!button('取消安装').disabled,'重新打开进度');button('取消安装').click();
 await until(()=>document.querySelector('.installation-progress')?.textContent.includes('已取消'),'取消完成');
 const first=(await call('installation_tasks'))[0];check(first.phase==='cancelled','取消未持久化');
 check(useHub.getState().plugins.length===0,'取消仍激活插件');await post('/fast');
 await until(()=>button('重试下载'),'取消后重试入口');button('重试下载').click();await until(()=>useHub.getState().plugins.length===1,'真实 npm 安装');await until(()=>button('完成'),'弹窗安装完成状态');
 const installed=useHub.getState().plugins[0];check(installed.id===${JSON.stringify(release.id)},'安装目标错误');check(installed.manifest.version===${JSON.stringify(release.version)},'安装版本错误');
 const tasks=await call('installation_tasks');const success=tasks.find(t=>t.phase==='succeeded');check(success,'缺少完成回执');
 const reviewed=${JSON.stringify(release.manifest)};
 const replay=await call('marketplace_install',{server:${JSON.stringify(endpoint)},id:installed.id,taskId:success.id,expectedVersion:installed.manifest.version,expectedManifest:reviewed});check(replay.manifest.version===installed.manifest.version,'同任务重试失败');
 await post('/change');let rejected=false;try{await call('marketplace_install',{server:${JSON.stringify(endpoint)},id:installed.id,taskId:crypto.randomUUID(),expectedVersion:installed.manifest.version,expectedManifest:reviewed})}catch(e){rejected=String(e).includes('重新确认')}check(rejected,'审核后版本变化未拒绝');
 reactRoot.render(<CliManager onClose={()=>{}}/>);await until(()=>button('已安装'),'CLI 安装列表');
 const catalog=await call('cli_install_catalog');check(catalog.catalog.agents.length===17,'CLI 未覆盖全部内置 Agent');
 if(${JSON.stringify(sourcePreflight)}){const plan=await call('cli_install_plan',{agentId:'zcode',methodId:'official-source',system:catalog.system,architecture:catalog.architecture,action:'install'});check(!plan.blockers.length,'项目 packageManager 干扰依赖探测：'+plan.blockers.join('; '));check(plan.packages.sourceRevision?.length===40,'未绑定官方源码提交');}
 const beforeInventory=await call('cli_install_inventory');for(const old of beforeInventory.discovered)check(![...document.querySelectorAll('.cli-installer-list button')].some(b=>b.textContent.startsWith(catalog.catalog.agents.find(a=>a.id===old.agentId)?.name)),'已安装 CLI 仍出现在可安装列表');
 const selection={agentId:'codex',methodId:'managed-npm',system:catalog.system,architecture:catalog.architecture};const installPlan=await call('cli_install_plan',{...selection,action:'install'});check(!installPlan.blockers.length,'测试机缺少安装依赖');
 await call('cli_install_execute',{...selection,taskId:crypto.randomUUID(),action:'install',expectedDigest:installPlan.digest});button('刷新安装状态').click();button('已安装').click();await until(()=>[...document.querySelectorAll('.cli-installer-list button')].find(b=>b.textContent.startsWith('Codex')),'已安装管理列表');
 [...document.querySelectorAll('.cli-installer-list button')].find(b=>b.textContent.startsWith('Codex')).click();await until(()=>button('检查更新计划'),'真实 CLI 安装完成');
 const cli=(await call('cli_installations')).find(c=>c.agentId==='codex');check(cli?.managed,'CLI 未隔离安装');
 const detected=await call('detect_agents',{agents:[{id:'codex',name:'Codex',command:'codex',args:[],env:{},protocol:'codex',description:'QA',color:'#777'}]});check(detected[0].path.includes('/cli/codex/releases/'),'检测没有使用刚安装的 CLI');
 button('检查更新计划').click();await until(()=>button('确认更新'),'CLI 更新计划');button('确认更新').click();
 await until(async()=>{const c=(await call('cli_installations')).find(c=>c.agentId==='codex');return c&&c.generation!==cli.generation},'CLI 原子更新');
 await until(()=>button('更多')&&!button('更多').disabled,'更新完成');button('更多').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));await until(()=>document.querySelector('[role=menuitem]')?.textContent==='卸载','卸载菜单');document.querySelector('[role=menuitem]').click();await until(()=>button('确认卸载'),'卸载计划');button('确认卸载').click();
 await until(async()=>!(await call('cli_installations')).some(c=>c.agentId==='codex'),'CLI 移除启动入口');
 await until(()=>!button('更多'),'卸载后不再显示旧管理操作');button('可安装').click();for(const old of (await call('cli_install_inventory')).discovered)check(![...document.querySelectorAll('.cli-installer-list button')].some(b=>b.textContent.startsWith(catalog.catalog.agents.find(a=>a.id===old.agentId)?.name)),'移除后外部 CLI 被重复列入可安装');
 await post('/result',{passed:true,engine:'actual macOS WebKit',uiProgress:true,cancellation:true,liveNpmInstall:true,idempotentReplay:true,reviewPin:true,cliCatalog:catalog.catalog.agents.length,cliLiveInstall:true,cliManagedDetection:true,cliAtomicUpdate:true,cliRemoval:true,installedFiltering:true,sourceDependencyPreflight:${JSON.stringify(sourcePreflight)},taskCount:tasks.length});
}catch(e){const tasks=await call('installation_tasks').catch(()=>[]);for(const task of tasks)if(!['succeeded','failed','cancelled','interrupted','activating'].includes(task.phase))await call('cancel_installation',{taskId:task.id}).catch(()=>{});await wait(1000);const logs=await Promise.all(tasks.map(t=>call('installation_task',{taskId:t.id})));await post('/result',{passed:false,error:String(e)+' '+String(e.stack||''),tasks:logs,body:document.body.innerText.slice(-4000)})}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    define: { "import.meta.env.VITE_LUMO_API": JSON.stringify(endpoint) },
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "installation-native-entry",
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
      productName,
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 安装验收", width: 1000, height: 800 }] },
    }),
  );
  await new Promise((done, reject) => {
    const p = spawn(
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
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? done() : reject(Error("build " + code))));
  });
  native = spawn(
    resolve(
      visual
        ? `apps/desktop/src-tauri/target/debug/bundle/macos/${productName}.app/Contents/MacOS/lumo`
        : "apps/desktop/src-tauri/target/debug/lumo",
    ),
    [],
    { stdio: "inherit" },
  );
  let timer;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => (timer = setTimeout(() => reject(Error("native timeout")), 360000))),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    "work/agent-install-research/installation-native-result.json",
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", report);
  if (visual) {
    console.log("VISUAL_READY");
    await new Promise((done) => setTimeout(done, 180000));
  }
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
  await rm(data, { recursive: true, force: true });
}
