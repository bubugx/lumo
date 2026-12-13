import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, rm, cp } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
const output = resolve("work/deploy/team-governance-native");
await rm(join(homedir(), ".lumo/instances/studio.lumo.qa.team-governance"), {
  recursive: true,
  force: true,
});
const temp = await mkdtemp(join(tmpdir(), "lumo-team-examples-")),
  project = join(temp, "project"),
  log = join(temp, "turns.jsonl");
await mkdir(project);
await writeFile(log, "");
await cp("docs/user-guide.md", join(project, "source.md"));
let finish, native;
const result = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let data = "";
  for await (const chunk of req) data += chunk;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(data));
  else console.log("PROGRESS", data);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "团队示例验收",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/team-governance-peer.mjs")],
  protocol: "codex",
  env: {
    LUMO_QA_TEAM_LOG: log,
    LUMO_QA_TEAM_PROJECT: project,
    LUMO_QA_PPT_TEMPLATE: resolve("apps/desktop/tests/fixtures/preview.pptx"),
  },
  color: "#777",
};
const source = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const state=()=>useHub.getState(),chat=id=>state().sessions.find(s=>s.id===id),wait=ms=>new Promise(r=>setTimeout(r,ms));
const check=(v,m)=>{if(!v)throw Error(m)},post=(path,data)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(data)});
const until=async(fn,label)=>{for(let i=0;i<1500;i++){if(await fn())return;await wait(40)}throw Error('等待超时：'+label+' / '+state().notice)};
const create=id=>{const session={id,name:id==='presentation'?'制作产品介绍 PPT':'开发本地待办功能',workspaceId:'project',agentId:'codex',mode:'team',roleIds:['role0','role1','role2','role3'],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()};state().update({sessions:[...state().sessions,session],activeSession:id,tool:null});};
const click=label=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label&&!b.disabled);check(button,'缺少按钮：'+label);button.click();};
(async()=>{try{
 useHub.setState({detect:async()=>useHub.setState({detections:[{id:'codex',installed:true}],detecting:false}),scan:async()=>{}});
 if(localStorage.getItem('examples-root')!==${JSON.stringify(project)}){
  localStorage.setItem('examples-root',${JSON.stringify(project)});localStorage.removeItem('example-stage');
  state().update({agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],roles:[['产品经理','协调团队、拆解需求与交付'],['开发与研究员','资料核验和代码实现'],['视觉设计师','界面和演示文稿设计'],['测试工程师','独立测试验收'],['架构师','设计架构并参与技术评审']].map(([name,identity],i)=>({id:'role'+i,name,identity,agentId:'codex',profileId:'',color:'#777'})),resources:[],profiles:[],plugins:[],workspaces:[{id:'project',name:'非 Git 示例项目',path:${JSON.stringify(project)}}],sessions:[],activeWorkspace:'project',petEnabled:false,sidebarCollapsed:true,activityFloatEnabled:false,tool:null,hostEventCursor:0});create('presentation');await state().save();
 }
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);await until(()=>state().ready,'原生应用初始化');
 if(!localStorage.getItem('example-stage')){
  await state().send('EXAMPLE:presentation 请制作三页 Lumo 团队协作的产品介绍 PPT，先确认用途，搜集资料、设计、制作并验证后交付。');
  await until(()=>chat('presentation')?.teamRun?.governance?.interaction?.kind==='question','产品问题确认');
  check(document.querySelector('.team-decision'),'没有真实确认表单');
  await state().save();localStorage.setItem('example-stage','resume-question');location.reload();return;
 }
 await until(()=>chat('presentation')?.teamRun?.governance?.interaction,'重新加载后保留待确认问题');
 const pending=chat('presentation').teamRun.governance.interaction;
 let rejected=false;try{await call('host_team_respond',{commandId:'stale-response',id:chat('presentation').teamRun.id,sessionId:'presentation',response:{interactionId:'stale',answer:'伪造的过期回复',approve:true}});}catch{rejected=true;}check(rejected,'原生未拒绝过期确认');
 click('面向新用户，制作三页产品介绍');await wait(60);click('确认并继续');
 await until(()=>chat('presentation').teamRun?.tasks.filter(t=>t.status==='running').length===2,'研究和设计实际并行');
 await until(()=>chat('presentation').teamRun?.status==='complete','PPT 经返工与复核后交付');
 const ppt=chat('presentation').teamRun;
 check(ppt.reworkRounds===1&&ppt.review?.verdict==='pass','资料不完整没有返工复核');
 check(ppt.tasks.some(t=>t.phase==='deliver'&&t.roleId===ppt.coordinatorId),'没有管理者最终交付');
 check(ppt.tasks.filter(t=>t.phase==='review').every(t=>t.roleId!==ppt.coordinatorId),'管理者自我复核');
 check(ppt.governance.finalArtifacts.includes('slides.pptx'),'未登记最终 PPT 文件');
 document.querySelector('.team-progress-summary').click();await until(()=>document.querySelector('[data-role-id="role1"]'),'角色关系图');document.querySelector('[data-role-id="role1"]').click();await until(()=>document.querySelector('[aria-label="角色产物"]')?.textContent.includes('research.md'),'角色自己的资料产物');
 await post('/progress',{passed:'PPT：需求确认持久化、研究设计并行、资料返工、独立复核、最终文稿与角色产物'});
 create('development');await state().send('EXAMPLE:development 开发一个本地待办清单，包含需求确认、设计、架构和技术评审、开发自测、独立测试与代码审核，交付代码和启动部署文档。');
 await until(()=>chat('development').teamRun?.governance?.interaction?.kind==='question','开发需求细节确认');click('本地保存，支持新增、完成和删除');await wait(60);click('确认并继续');
 await until(()=>chat('development').teamRun?.governance?.interaction?.kind==='add_role','发现缺少架构角色');
 check(!chat('development').roleIds.includes('role4'),'未确认就自动加入角色');click('确认加入群聊');
 await until(()=>chat('development').teamRun?.governance?.interaction?.kind==='create_role','目录中缺少代码审核角色');
 check(chat('development').roleIds.includes('role4'),'已确认角色未入群');check(!state().roles.some(r=>r.name==='代码审核员'),'未确认就创建了角色');
 click('创建并加入群聊');await until(()=>chat('development').teamRun?.status==='complete','开发完整流水线交付');
 const dev=chat('development').teamRun,auditor=state().roles.find(r=>r.name==='代码审核员');check(auditor&&chat('development').roleIds.includes(auditor.id),'新建角色没有持久化并加入团队');
 for(const stage of ['requirements','design','architecture','technical_review','implementation','testing','code_review','documentation'])check(dev.tasks.some(t=>t.stage===stage&&t.status==='completed'),'缺少阶段：'+stage);
 check(new Set(dev.tasks.filter(t=>t.stage==='technical_review').map(t=>t.roleId)).size===2,'架构与开发未共同评审');
 check(dev.governance.finalArtifacts.includes('app.mjs')&&dev.governance.finalArtifacts.includes('RUN.md'),'缺少代码或部署文档');
 await post('/progress',{passed:'开发：需求确认、已有角色加入、新建审核角色、双角色技术评审、真实 Chrome 功能测试和交付'});
 create('decline');await state().send('EXAMPLE:decline 先询问是否补充架构师，用户拒绝时请调整为现有成员回答。');await until(()=>chat('decline').teamRun?.governance?.interaction?.kind==='add_role','拒绝加入分支');click('暂不加入，调整方案');await until(()=>chat('decline').teamRun?.status==='complete','拒绝后管理者按现有成员调整');check(!chat('decline').roleIds.includes('role4'),'拒绝后仍然加入了角色');
 await state().save();
 await post('/result',{passed:true,engine:'actual macOS Tauri/WebKit + production scheduler + local deterministic CLI Agents',examples:['presentation','development'],questionSurvivesReload:true,staleResponseRejected:true,realParallelResearchAndDesign:true,independentReview:true,automaticResearchRework:true,managerFinalDelivery:true,perRoleArtifacts:true,confirmedExistingRole:true,confirmedNewRole:true,roleDeclineRespected:true,allDevelopmentStages:true,architectureDeveloperReview:true,actualChromeFeatureTests:true,nonGitProject:true});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-6000),sessions:state().sessions.map(s=>({id:s.id,teamRun:s.teamRun}))});}})();`;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "governance-example-entry",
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
      productName: "Lumo Team Examples QA",
      identifier: "studio.lumo.qa.team-governance",
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [{ label: "main", title: "Lumo 团队完整协作验收", width: 1440, height: 940 }],
      },
    }),
  );
  await new Promise((done, reject) => {
    const p = spawn(
      process.execPath,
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
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(() => reject(Error("example native acceptance timeout")), 180000)),
    ),
  ]).finally(() => clearTimeout(timer));
  const turns = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((s) => JSON.parse(s));
  await writeFile(
    "work/deploy/team-governance-native-result.json",
    JSON.stringify({ ...report, turns, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert(report.passed, JSON.stringify(report));
  assert(!turns.some((t) => t.kind === "error"));
  const files = unzipSync(await readFile(join(project, "slides.pptx")));
  assert.equal(Object.keys(files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).length, 3);
  assert(strFromU8(files["ppt/slides/slide1.xml"]).includes("Lumo 团队协作"));
  assert(JSON.parse(await readFile(join(project, "test-report.json"))).passed);
  assert((await readFile(join(project, "RUN.md"), "utf8")).includes("启动"));
  const ppt = turns.filter((t) => t.example === "presentation");
  assert(
    ppt.find((t) => t.kind === "start" && t.id === "style").at <
      ppt.find((t) => t.kind === "done" && t.id === "research").at,
    "资料和设计没有真实重叠执行",
  );
  await mkdir("work/deploy/team-example-artifacts", { recursive: true });
  await cp(project, "work/deploy/team-example-artifacts", { recursive: true });
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
