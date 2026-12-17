import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, realpath, writeFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { build } from "vite";

const arg = (key, fallback) => {
  const index = process.argv.indexOf(key);
  return index < 0 ? fallback : process.argv[index + 1];
};
const root = resolve(import.meta.dirname, "..");
const output = resolve(arg("--output", "work/qa/rule-management-native"));
const tempRoot = arg("--temp-root", tmpdir());
await mkdir(output, { recursive: true });
await mkdir(tempRoot, { recursive: true });
const temporary = await realpath(await mkdtemp(join(tempRoot, "rule-native-")));
const site = join(temporary, "site");
const identifier = "studio.lumo.qa.rule-management-" + Date.now();
const instance = join(homedir(), ".lumo/instances", identifier);
const projectA = join(temporary, "project-a"),
  projectB = join(temporary, "project-b"),
  other = join(temporary, "unregistered");
for (const directory of [projectA, projectB, other]) await mkdir(directory);
const importedFile = join(temporary, "imported-rule.md");
const importedSkill = join(temporary, "imported-skill");
await mkdir(importedSkill);
await writeFile(
  join(importedSkill, "SKILL.md"),
  "---\nname: scoped-import\ndescription: Test scoped skill import\n---\n\nUse project resources.\n",
);
await writeFile(join(importedSkill, "reference.txt"), "Keep the dependency with its skill.\n");
await writeFile(importedFile, "# Imported scoped rule\nKeep the original file.\n");
let finish, child, timer;
const completion = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  res.end("ok");
  if (req.url === "/done") finish(JSON.parse(body));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}/done`;
const source = `
import React from 'react';import{createRoot}from'react-dom/client';
import{SettingsPage}from'./components/Management';import{useHub}from'./lib/store';
import{initial}from'./lib/hub-defaults';import{call}from'./lib/bridge';
import'./styles.less';import'./theme.less';import'../../../packages/ui/style.less';
const projects=[{id:'a',name:'Same project name',path:${JSON.stringify(projectA)}},{id:'b',name:'Same project name',path:${JSON.stringify(projectB)}}];
const checks=[];const check=(value,name)=>{if(!value)throw Error(name);checks.push({name,passed:true})};
const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
const wait=async(predicate)=>{for(let i=0;i<240;i++){if(predicate())return;await frames()}throw Error('UI did not settle')};
(async()=>{try{
 const library=await call('library_directory');
 await call('save_state',{snapshot:{...initial,workspaces:projects,activeWorkspace:'a',sessions:[],resources:[],roles:[],agents:[],profiles:[]}});
 for(const [cwd,content]of [[undefined,'GLOBAL'],[projects[0].path,'A'],[projects[1].path,'B']])await call('create_resource',{kind:'rule',name:'shared',content,...(cwd?{cwd}:{})});
 const scan=cwd=>call('scan_resources',{cwd}),text=(cwd,path)=>call('read_workspace_file',{cwd,path});
 const global=(await scan(library)).find(r=>r.name==='shared'),a=(await scan(projects[0].path)).find(r=>r.name==='shared'),b=(await scan(projects[1].path)).find(r=>r.name==='shared');
 check(global.content==='GLOBAL'&&a.content==='A'&&b.content==='B','omitted cwd stays global; supplied cwd writes isolated same-name project rules');
 let duplicate=false;try{await call('create_resource',{kind:'rule',name:'shared',content:'overwrite',cwd:projects[0].path})}catch{duplicate=true}
 check(duplicate&&(await text(projects[0].path,a.path))==='A','duplicate project creation refuses overwrite');
 await call('write_workspace_file',{cwd:projects[0].path,path:a.path,content:'A edited'});
 check((await text(projects[0].path,a.path))==='A edited'&&(await text(projects[1].path,b.path))==='B'&&(await text(library,global.path))==='GLOBAL','editing one project leaves the other project and global files intact');
 const imports=[];for(let i=0;i<2;i++)imports.push(await call('import_resource',{kind:'rule',path:${JSON.stringify(importedFile)},cwd:projects[0].path}));
 check(imports[0].path!==imports[1].path&&imports.every(r=>r.path.includes('/project-a/.lumo/rules/')),'project import accepts cwd and keeps both repeated imports');
 let refused=0;for(const command of ['create_resource','import_resource'])try{await call(command,{kind:'rule',name:'outside',content:'refuse',path:${JSON.stringify(importedFile)},cwd:${JSON.stringify(other)}})}catch{refused++}
 check(refused===2,'unregistered roots are refused by actual IPC');
 const moved=await call('remove_resource',{cwd:projects[0].path,path:a.path});
 check((await text(projects[0].path,moved))==='A edited'&&(await text(projects[1].path,b.path))==='B','remove uses the owning project and preserves a recoverable copy');
 await call('create_resource',{kind:'knowledge',name:'global-knowledge',content:'global knowledge'});
 await call('create_resource',{kind:'mcp',name:'global-mcp',content:'{"mcpServers":{}}'});
 check((await scan(library)).some(r=>r.kind==='knowledge')&&(await scan(library)).some(r=>r.kind==='mcp'),'existing global resource commands remain compatible without cwd');
 const scopedFiles=[];
 for(const kind of ['skill','mcp','knowledge']) {
  const name='scoped-'+kind,make=scope=>kind==='mcp'?JSON.stringify({mcpServers:{[name]:{command:'echo',args:[scope]}}}):scope;
  const entries=[];
  for(const [cwd,scope]of [[undefined,'GLOBAL'],[projects[0].path,'A'],[projects[1].path,'B']]){
   await call('create_resource',{kind,name,content:make(scope),...(cwd?{cwd}:{})});
   const root=cwd||library,entry=(await scan(root)).find(r=>r.kind===kind&&r.path.includes('/'+name+(kind==='skill'?'/':'.')));
   check(!!entry&&entry.path.startsWith(root+'/')&&entry.content===make(scope),kind+': real IPC creates isolated global/project files');
   entries.push(entry);
  }
  let duplicate=false;try{await call('create_resource',{kind,name,content:make('overwrite'),cwd:projects[0].path})}catch{duplicate=true}
  check(duplicate&&(await text(projects[0].path,entries[1].path))===make('A'),kind+': duplicate refuses overwrite');
  const edited=make('A edited');await call('write_workspace_file',{cwd:projects[0].path,path:entries[1].path,content:edited});
  check((await text(projects[1].path,entries[2].path))===make('B')&&(await text(library,entries[0].path))===make('GLOBAL'),kind+': edit preserves other scopes');
  for(const [index,entry]of entries.entries())scopedFiles.push({path:entry.path,content:index===1?edited:make(index===0?'GLOBAL':'B')});
  let rejected=false;try{await call('create_resource',{kind,name:'outside-'+kind,content:make('outside'),cwd:${JSON.stringify(other)}})}catch{rejected=true}
  check(rejected,kind+': actual IPC refuses unregistered creation roots');
  if(kind!=='mcp'){
   const imported=await call('import_resource',{kind,path:kind==='skill'?${JSON.stringify(importedSkill)}:${JSON.stringify(importedFile)},cwd:projects[0].path});
   check(imported.path.startsWith(projects[0].path+'/.lumo/'),kind+': import uses the selected project');
   if(kind==='skill')scopedFiles.push({path:imported.path.replace(/SKILL[.]md$/,'reference.txt'),content:'Keep the dependency with its skill.'+String.fromCharCode(10)});
   let rejected=false;try{await call('import_resource',{kind,path:kind==='skill'?${JSON.stringify(importedSkill)}:${JSON.stringify(importedFile)},cwd:${JSON.stringify(other)}})}catch{rejected=true}
   check(rejected,kind+': actual IPC refuses unregistered import roots');
  }
 }
 const knowledge=[];
 for(const [cwd,scope]of [[undefined,'GLOBAL'],[projects[0].path,'A'],[projects[1].path,'B']]){
  const entry=await call('save_knowledge',{name:'Scoped indexed knowledge',sources:[{kind:'text',text:scope+' indexed knowledge'}],...(cwd?{cwd}:{})});
  check(entry.path.startsWith((cwd?cwd+'/.lumo':library)+'/knowledge/'), 'knowledge: save_knowledge indexes into the requested '+scope+' scope');knowledge.push(entry);
 }
 await call('save_knowledge',{path:knowledge[1].path,name:'Edited project knowledge',sources:[{kind:'text',text:'A edited indexed knowledge'}],cwd:projects[0].path});
 for(const [index,entry]of knowledge.entries()){
  const body=JSON.parse(await text(index===0?library:projects[index-1].path,entry.path)),expected=(index===0?'GLOBAL':index===1?'A edited':'B')+' indexed knowledge';
  check(body.sources[0].text===expected,'knowledge: indexed content is isolated for scope '+index);scopedFiles.push({path:entry.path,source:expected});
 }
 let refusedKnowledge=false;try{await call('save_knowledge',{name:'Outside knowledge',sources:[{kind:'text',text:'refuse'}],cwd:${JSON.stringify(other)}})}catch{refusedKnowledge=true}
 check(refusedKnowledge,'knowledge: save_knowledge refuses unregistered roots');
 useHub.setState({libraryRoot:library,workspaces:projects,activeWorkspace:'b',resources:[...(await scan(library)),...(await scan(projects[0].path)),...(await scan(projects[1].path))],settingsTarget:{tab:'rule'}});
 createRoot(document.getElementById('root')).render(<div style={{display:'flex',height:'100vh'}}><SettingsPage/></div>);
 await wait(()=>document.querySelector('[role="tabpanel"][aria-busy="false"]'));
 const names=()=>[...document.querySelectorAll('.resource-item strong')].map(n=>n.textContent);
 check(names().length===1&&names()[0]==='shared','production rules component defaults to global rules in system WKWebView');
 document.querySelectorAll('[role="tab"]')[1].click();await wait(()=>document.querySelectorAll('[role="tab"]')[1].getAttribute('aria-selected')==='true'&&document.querySelector('[role="tabpanel"][aria-busy="false"]'));
 check(names().length===1&&document.querySelector('.rule-project-scope').textContent.includes('project-b'),'project tab loads the selected project through real native scan');
 await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({passed:true,engine:'actual Tauri IPC / macOS system WKWebView / filesystem',identifier:${JSON.stringify(identifier)},library,checks,scopedFiles,paths:{global:global.path,a:a.path,b:b.path,imports:imports.map(r=>r.path),recycled:moved}})});
}catch(error){await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({passed:false,checks,error:String(error),stack:error.stack})})}})();
`;
let result;
try {
  await build({
    root: join(root, "apps/desktop"),
    configFile: join(root, "apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: site, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "native-rule-scope",
        enforce: "pre",
        transform(_code, id) {
          if (id === join(root, "apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(temporary, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: site },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [{ label: "main", title: "Lumo Resource Scope QA", width: 1100, height: 760 }],
      },
    }),
  );
  await new Promise((done, reject) => {
    const building = spawn(
      process.execPath,
      [
        join(root, "node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      { cwd: join(root, "apps/desktop"), stdio: "inherit" },
    );
    building.on("error", reject);
    building.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  child = spawn(join(root, "apps/desktop/src-tauri/target/debug/lumo"), [], { stdio: "inherit" });
  child.on("error", (error) => finish({ passed: false, error: String(error) }));
  child.on("exit", (code) => {
    if (code) finish({ passed: false, error: "native process exited " + code });
  });
  result = await Promise.race([
    completion,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("native rule scope timeout")), 90_000)),
    ),
  ]);
  assert(result.passed, JSON.stringify(result));
  assert.equal(
    await readFile(importedFile, "utf8"),
    "# Imported scoped rule\nKeep the original file.\n",
  );
  assert.equal(await readFile(result.paths.b, "utf8"), "B");
  assert.equal(await readFile(result.paths.global, "utf8"), "GLOBAL");
  for (const file of result.scopedFiles) {
    const content = await readFile(file.path, "utf8");
    if (file.source) assert.equal(JSON.parse(content).sources[0].text, file.source);
    else assert.equal(content, file.content);
  }
  result.verifiedOnDisk = true;
  console.log(JSON.stringify(result));
} catch (error) {
  result = { ...result, passed: false, error: String(error) };
  process.exitCode = 1;
  console.error(error);
} finally {
  clearTimeout(timer);
  child?.kill();
  server.close();
  await writeFile(join(output, "native-result.json"), JSON.stringify(result, null, 2) + "\n");
  if (result?.passed) await rm(instance, { recursive: true, force: true });
}
