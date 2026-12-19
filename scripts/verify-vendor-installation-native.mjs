import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, lstat, readlink, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

// Real vendor download through reviewed native IPC in a separate Tauri instance.
// No HOME/USERPROFILE substitution, no model login and no user-app replacement.
const agentId = process.env.LUMO_QA_AGENT || "kimi";
assert.ok(
  ["kimi", "qwen", "omp", "cursor", "kiro", "hermes"].includes(agentId),
  "only reviewed isolated vendors",
);
const agentName = {
  kimi: "Kimi Code",
  qwen: "Qwen Code",
  omp: "oh-my-pi",
  cursor: "Cursor",
  kiro: "Kiro CLI",
  hermes: "Hermes Agent",
}[agentId];
const methodId = ["cursor", "kiro"].includes(agentId)
  ? "official-archive"
  : agentId === "hermes"
    ? "official-source"
    : "official-installer";
const temp = await mkdtemp(join(tmpdir(), "lumo-vendor-qa-"));
const resumeInstance = process.env.LUMO_QA_RESUME_INSTANCE;
assert.ok(
  !resumeInstance ||
    (agentId === "hermes" && /^studio\.lumo\.qa\.vendor-installation-[0-9]+$/.test(resumeInstance)),
  "only an explicitly retained isolated Hermes test instance can resume",
);
const identifier = resumeInstance || "studio.lumo.qa.vendor-installation-" + Date.now();
const data = join(homedir(), ".lumo/instances", identifier);
const output = resolve("work/deploy/vendor-installation-native");
const reportPath = resolve(
  process.env.LUMO_QA_REPORT ||
    "work/agent-install-research/" +
      (agentId === "kimi" ? "vendor" : agentId + "-vendor") +
      "-installation-native-result.json",
);
const watched = [
  ".zshrc",
  ".zshenv",
  ".bashrc",
  ".bash_profile",
  ".profile",
  ".config/fish/config.fish",
  ".kimi-code/region",
  ".local/bin/kimi",
  ".kimi-code/bin/kimi",
  ".local/bin/qwen",
  ".local/lib/qwen-code/bin/qwen",
  ".qwen/settings.json",
  ".local/bin/omp",
  ".omp/agent/settings.json",
  ".omp/agent/auth.json",
  ".pi/agent/settings.json",
  ".pi/agent/auth.json",
  ".local/bin/cursor-agent",
  ".local/bin/agent",
  ".cursor/cli-config.json",
  ".local/bin/kiro-cli",
  ".kiro/settings/cli.json",
  ".hermes/config.yaml",
  ".hermes/.env",
  ".local/bin/hermes",
  ".local/bin/hermes-acp",
];
async function snapshot() {
  return Object.fromEntries(
    await Promise.all(
      watched.map(async (relative) => {
        const file = join(homedir(), relative);
        try {
          const stat = await lstat(file);
          const digest = createHash("sha256")
            .update(stat.isSymbolicLink() ? await readlink(file) : await readFile(file))
            .digest("hex");
          return [
            relative,
            { type: stat.isSymbolicLink() ? "symlink" : "file", mode: stat.mode, digest },
          ];
        } catch (e) {
          if (e.code === "ENOENT") return [relative, null];
          throw e;
        }
      }),
    ),
  );
}
const before = await snapshot();
const acpEvidence = [];
let finish;
const completed = new Promise((done) => (finish = done));
async function initializeHermes() {
  const root = join(data, "cli/hermes");
  const record = JSON.parse(await readFile(join(root, "current.json"), "utf8"));
  assert.ok(record.managed && /^[a-f0-9-]{36}$/.test(record.generation));
  const child = spawn(join(root, "releases", record.generation, "bin/hermes"), ["acp"], {
    cwd: temp,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "",
    errors = "";
  const result = await new Promise((resolveResult) => {
    let finished = false;
    const done = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolveResult(value);
    };
    const timer = setTimeout(() => done({ passed: false, error: "ACP initialize timeout" }), 20000);
    child.on("error", (error) => done({ passed: false, error: error.message }));
    child.on("exit", (code, signal) =>
      done({
        passed: false,
        error: "ACP exited before initialize",
        code,
        signal,
        stderr: errors.slice(-1200),
      }),
    );
    child.stderr.on("data", (chunk) => {
      errors = (errors + chunk).slice(-4000);
    });
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.length > 262144) {
        done({ passed: false, error: "excess output" });
        return;
      }
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        try {
          const value = JSON.parse(line);
          if (value.id === 1)
            done({
              passed: value.result?.protocolVersion === 1,
              protocolVersion: value.result?.protocolVersion,
              agentInfo: value.result?.agentInfo,
              error: value.error,
            });
        } catch {}
      }
    });
    child.stdin.on("error", (error) => done({ passed: false, error: error.message }));
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "lumo-installation-qa", version: "1" },
        },
      }) + "\n",
    );
  });
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
  acpEvidence.push({ ...result, generation: record.generation, noModelSession: true });
  assert.ok(result.passed, JSON.stringify(result));
}
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/profile" && agentId === "hermes") {
    try {
      const root = join(data, "cli/hermes");
      const config = join(root, "profile/config.yaml");
      const record =
        body === "remove" ? null : JSON.parse(await readFile(join(root, "current.json"), "utf8"));
      const readme = record ? join(root, "releases", record.generation, "source/README.md") : null;
      if (body === "install") {
        await writeFile(
          config,
          (await readFile(config, "utf8")) + "# Lumo isolated update persistence check\n",
        );
        const original = await readFile(readme);
        await writeFile(
          readme,
          Buffer.concat([
            original,
            Buffer.from("\n<!-- QA: do not copy dirty source worktree -->\n"),
          ]),
        );
      } else {
        assert.ok(
          (await readFile(config, "utf8")).includes("# Lumo isolated update persistence check"),
          "Hermes update/remove discarded profile edits",
        );
      }
      if (body === "update") {
        // A retained failed run may already contain our uncommitted marker.
        // Compare the new checkout against its own committed blob, never a
        // possibly dirty prior worktree or a different release's README.
        const committed = execFileSync("git", [
          "--no-pager",
          "-C",
          join(root, "releases", record.generation, "source"),
          "show",
          "HEAD:README.md",
        ]);
        assert.equal(
          createHash("sha256")
            .update(await readFile(readme))
            .digest("hex"),
          createHash("sha256").update(committed).digest("hex"),
          "dirty source worktree copied into new generation",
        );
      }
      if (body !== "remove") await initializeHermes();
    } catch (error) {
      console.error("Hermes profile/ACP check", error);
      res.statusCode = 500;
      res.end(String(error));
      return;
    }
  }
  if (req.url === "/result") finish(JSON.parse(body));
  res.end("{}");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{CliManager}from'./components/CliManager';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import'./styles.less';import'./theme.less';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));const check=(v,m)=>{if(!v)throw Error(m)};const until=async(fn,label)=>{for(let i=0;i<3600;i++){if(await fn())return;await sleep(250)}throw Error('等待超时：'+label)};const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t);const post=body=>fetch(${JSON.stringify(endpoint)}+'/result',{method:'POST',body:JSON.stringify(body)});
(async()=>{try{
 useHub.setState({detect:async()=>{},notify:()=>{}});const reactRoot=createRoot(document.getElementById('root'));reactRoot.render(<CliManager onClose={()=>{}}/>);
 await until(()=>button('已安装'),'目录');check((await call('cli_install_catalog')).catalog.agents.length===17,'目录覆盖');
 const platform=await call('cli_install_catalog');const selection={agentId:${JSON.stringify(agentId)},methodId:${JSON.stringify(methodId)},system:platform.system,architecture:platform.architecture};
 const prior=${JSON.stringify(Boolean(resumeInstance))}?(await call('cli_installations')).find(c=>c.agentId===selection.agentId):null;
 if(${JSON.stringify(Boolean(resumeInstance))}){check(prior?.managed&&prior.methodId===selection.methodId,'retained test installation missing');const response=await fetch(${JSON.stringify(endpoint)}+'/profile',{method:'POST',body:'install'});check(response.ok,'retained profile/ACP baseline');}
 const initialAction=prior?'update':'install';
 let plan=await call('cli_install_plan',{...selection,action:initialAction});check(plan.managed,'官方安装未隔离');check((plan.scriptHash||plan.archive?.metadataSha256)?.length===64||plan.packages?.sourceRevision?.length===40,'未校验官方元数据');check(plan.blockers.length===0,plan.blockers.join(';'));
 const cancelledId=crypto.randomUUID();const cancelled=call('cli_install_execute',{...selection,taskId:cancelledId,action:initialAction,expectedDigest:plan.digest}).then(()=>null,e=>String(e));
 await until(async()=>{const task=await call('installation_task',{taskId:cancelledId});if(task?.phase==='failed')throw Error(task.detail+' '+task.logs);return ['downloading','executing'].includes(task?.phase)},'真实安装开始');
 await sleep(150);await call('cancel_installation',{taskId:cancelledId});check(await cancelled,'取消未中断安装');check((await call('installation_task',{taskId:cancelledId})).phase==='cancelled','取消未持久化');const afterCancel=(await call('cli_installations')).find(c=>c.agentId===selection.agentId);check(prior?afterCancel?.generation===prior.generation:!afterCancel,'取消改变了已激活版本');
 const generations=prior?[prior.generation]:[];for(const action of (prior?['update']:['install','update'])){
  plan=await call('cli_install_plan',{...selection,action});check(!plan.blockers.length,'缺少依赖');const taskId=crypto.randomUUID();const result=await call('cli_install_execute',{...selection,taskId,action,expectedDigest:plan.digest});check(result.phase==='succeeded',result.detail);
  const record=(await call('cli_installations')).find(c=>c.agentId===${JSON.stringify(agentId)});check(record?.managed,'官方安装没有激活隔离目录');check(record.version,'没有实际 CLI 版本');check(!generations.includes(record.generation),'没有原子切换新一代');generations.push(record.generation);
  if(${JSON.stringify(agentId === "hermes")}){const response=await fetch(${JSON.stringify(endpoint)}+'/profile',{method:'POST',body:action});check(response.ok,'profile persistence check');}
  const replay=await call('cli_install_execute',{...selection,taskId,action,expectedDigest:plan.digest});check(replay.id===taskId&&replay.phase==='succeeded','任务回执重放失效');
 }
 const detected=await call('detect_agents',{agents:[{id:${JSON.stringify(agentId)},name:${JSON.stringify(agentName)},command:platform.catalog.agents.find(a=>a.id===selection.agentId).bins[0],args:[],env:{},protocol:'acp',description:'QA',color:'#777'}]});check(detected[0].path?.includes('/cli/'+${JSON.stringify(agentId)}+'/releases/'+generations[1]+'/bin/'),'未优先检测本次官方隔离安装：'+(detected[0].error||'没有入口'));
 button('刷新安装状态').click();button('已安装').click();await until(()=>[...document.querySelectorAll('.cli-installer-list button')].find(b=>b.textContent.startsWith(${JSON.stringify(agentName)}))?.querySelector('svg'),'界面读取安装记录');[...document.querySelectorAll('.cli-installer-list button')].find(b=>b.textContent.startsWith(${JSON.stringify(agentName)})).click();
 await until(()=>button('卸载'),'官方脚本安装的卸载按钮');check(document.querySelector('.cli-install-current').textContent.includes('Lumo 隔离安装'),'界面安装来源错误');check(button('官方文档'),'缺少官方管理入口');
 button('卸载').click();await until(()=>button('确认卸载'),'卸载计划');button('确认卸载').click();await until(async()=>!(await call('cli_installations')).some(c=>c.agentId===${JSON.stringify(agentId)}),'移除启动入口');
 if(${JSON.stringify(agentId === "hermes")}){const response=await fetch(${JSON.stringify(endpoint)}+'/profile',{method:'POST',body:'remove'});check(response.ok,'profile retained after removal');}
 const tasks=await call('installation_tasks');await post({passed:true,engine:'actual macOS WebKit',vendor:${JSON.stringify(agentName + " official standalone")},methodId:${JSON.stringify(methodId)},scriptHash:plan.scriptHash,archive:plan.archive,packages:plan.packages,profilePreserved:${JSON.stringify(agentId === "hermes")},version:detected[0].version||null,isolatedPrefix:true,cancelBeforeActivation:true,atomicInstallAndUpdate:true,idempotentReplay:true,managedDetection:true,nativeUiRemoval:true,taskPhases:tasks.map(t=>t.phase)});
}catch(e){const tasks=await call('installation_tasks').catch(()=>[]);for(const t of tasks)if(!['succeeded','failed','cancelled','interrupted','activating'].includes(t.phase))await call('cancel_installation',{taskId:t.id}).catch(()=>{});await post({passed:false,error:String(e)+' '+(e.stack||''),tasks:await Promise.all((await call('installation_tasks').catch(()=>[])).map(t=>call('installation_task',{taskId:t.id}))),body:document.body.innerText.slice(-4000)})}})();`;
let native;
let succeeded = false;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "vendor-installation-native-entry",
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
        windows: [{ label: "main", title: "Lumo 官方脚本安装验收", width: 1000, height: 800 }],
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
    p.on("exit", (c) => (c === 0 ? done() : reject(Error("build " + c))));
  });
  const vendorEnvironment =
    agentId === "cursor"
      ? { CURSOR_CONFIG_DIR: join(data, "qa-cursor-config") }
      : agentId === "kiro"
        ? {
            KIRO_HOME: join(data, "qa-kiro-config"),
            KIRO_DATA_DIR: join(data, "qa-kiro-data"),
            KIRO_NO_AUTO_UPDATE: "1",
          }
        : {};
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    cwd: temp,
    env: { ...process.env, ...vendorEnvironment },
  });
  let timer;
  const result = await Promise.race([
    completed,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(() => reject(Error("native vendor installation timeout")), 1200000)),
    ),
  ]).finally(() => clearTimeout(timer));
  const after = await snapshot();
  const preserved = JSON.stringify(before) === JSON.stringify(after);
  const report = {
    ...result,
    vendor:
      agentName + (methodId === "official-source" ? " official source" : " official standalone"),
    testMode: resumeInstance ? "retained-install-update" : "full-install-update",
    metadataNetwork: process.env.NO_PROXY?.split(",").includes("api.github.com")
      ? "explicit-direct-github-api"
      : "system-default",
    sourceProxyEnvironment: !!(process.env.HTTPS_PROXY || process.env.https_proxy),
    ...(agentId === "hermes" ? { acpEvidence, sourceWorktreeEditsExcluded: result.passed } : {}),
    passed: result.passed && preserved,
    userShellAndExistingAgentPreserved: preserved,
    changedUserPaths: watched.filter((n) => JSON.stringify(before[n]) !== JSON.stringify(after[n])),
    checkedAt: new Date().toISOString(),
  };
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  assert.equal(result.passed, true, JSON.stringify(report));
  assert.ok(preserved, "user files changed");
  succeeded = true;
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
  if (succeeded || process.env.LUMO_QA_KEEP_FAILED_DATA !== "1")
    await rm(data, { recursive: true, force: true });
  else console.log("QA_DATA_RETAINED", data);
}
