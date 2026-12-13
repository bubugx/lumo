import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import {
  mkdtemp,
  writeFile,
  readFile,
  lstat,
  readlink,
  realpath,
  rm,
  readdir,
} from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { once } from "node:events";
import assert from "node:assert/strict";
const catalog = JSON.parse(
  await readFile("apps/desktop/src-tauri/resources/cli-installers.json", "utf8"),
);
const requested = process.env.LUMO_QA_AGENTS?.split(",").filter(Boolean);
const kind = process.env.LUMO_QA_INSTALL_KIND || "node-package";
assert(
  [
    "node-package",
    "bun-package",
    "source-build",
    "vendor-archive",
    "vendor-script",
    "homebrew",
  ].includes(kind),
  "unsupported isolated installer kind",
);
if (kind === "vendor-script")
  assert(requested?.length, "select explicit reviewed managed vendor-script agents");
const brewPrefix =
  kind === "homebrew" ? await realpath(process.env.LUMO_QA_ISOLATED_HOMEBREW || "") : null;
if (kind === "homebrew") {
  assert(
    process.env.LUMO_QA_ISOLATED_HOMEBREW,
    "Homebrew acceptance requires an explicit isolated prefix",
  );
  const tempRoot = await realpath(tmpdir()),
    workspaceRoot = await realpath(resolve("work/agent-install-research/homebrew-reference"));
  const linuxRoot =
    process.platform === "linux" ? await realpath(join(homedir(), ".lumo-brew-qa")) : null;
  assert(
    brewPrefix.startsWith(tempRoot + "/lumo-brew-upstream-") ||
      brewPrefix.startsWith(workspaceRoot + "/lumo-brew-upstream-") ||
      (linuxRoot && brewPrefix.startsWith(linuxRoot + "/lumo-brew-upstream-")),
    "Homebrew acceptance must use an owned disposable prefix",
  );
  assert.equal(
    await readFile(join(brewPrefix, ".lumo-homebrew-qa"), "utf8"),
    "isolated upstream Homebrew acceptance",
  );
  assert(requested?.length, "select explicit Homebrew acceptance agents");
}
const system = { darwin: "macos", win32: "windows", linux: "linux" }[process.platform];
const architecture = { arm64: "aarch64", x64: "x86_64" }[process.arch];
assert(system && architecture, "the native acceptance runner needs a supported actual host");
const methods = catalog.agents.flatMap((a) =>
  a.methods
    .filter(
      (m) =>
        m.kind === kind &&
        m.systems.includes(system) &&
        (m.platformArchitectures?.[system] || m.architectures).includes(architecture) &&
        (!requested || requested.includes(a.id)),
    )
    .map((m) => ({ id: a.id, name: a.name, command: a.bins[0], methodId: m.id })),
);
assert(methods.length > 0, "no reviewed managed installation methods");
if (requested) {
  assert(
    requested.every((id) => methods.some((m) => m.id === id)),
    "unknown matrix selection",
  );
  methods.sort((a, b) => requested.indexOf(a.id) - requested.indexOf(b.id));
}
const retention = process.env.LUMO_QA_GENERATION_RETENTION === "1";
if (retention)
  assert(
    kind === "node-package" && methods.length === 1,
    "retention acceptance selects one managed npm Agent",
  );
const identifier = "studio.lumo.qa.cli-matrix-" + Date.now(),
  data = join(homedir(), ".lumo/instances", identifier),
  temp = await mkdtemp(join(tmpdir(), "lumo-cli-matrix-"));
const output = resolve("work/deploy/cli-matrix-native"),
  reportPath = resolve(
    process.env.LUMO_QA_REPORT || "work/agent-install-research/cli-matrix-native-result.json",
  );
const installTimeout = Number(process.env.LUMO_QA_INSTALL_TIMEOUT_MS || 300000);
assert(
  Number.isSafeInteger(installTimeout) && installTimeout >= 1000 && installTimeout <= 1800000,
  "invalid installation timeout",
);
const watched = [
  ".zshrc",
  ".zshenv",
  ".bashrc",
  ".bash_profile",
  ".profile",
  ".config/fish/config.fish",
  ".claude.json",
  ".claude/settings.json",
  ".claude/.credentials.json",
  ".cursor/cli-config.json",
  ".codex/config.toml",
  ".codex/auth.json",
  ".qwen/settings.json",
  ".kimi-code/region",
  ".npmrc",
  ".bunfig.toml",
  ".omp/agent/settings.json",
  ".omp/agent/auth.json",
  ".pi/agent/settings.json",
  ".pi/agent/auth.json",
];
const snapshot = async () =>
  Object.fromEntries(
    await Promise.all(
      watched.map(async (name) => {
        try {
          const s = await lstat(join(homedir(), name));
          return [
            name,
            {
              mode: s.mode,
              digest: createHash("sha256")
                .update(
                  s.isSymbolicLink()
                    ? await readlink(join(homedir(), name))
                    : await readFile(join(homedir(), name)),
                )
                .digest("hex"),
            },
          ];
        } catch (e) {
          if (e.code === "ENOENT") return [name, null];
          throw e;
        }
      }),
    ),
  );
const before = await snapshot(),
  rows = [];
let finish;
const done = new Promise((r) => (finish = r));
const save = async (extra = {}) =>
  writeFile(
    reportPath,
    JSON.stringify(
      {
        engine: `actual ${process.platform} ${process.arch} WebKit/native IPC/official ${kind}`,
        methods,
        rows,
        ...extra,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const c of req) body += c;
  try {
    const payload = JSON.parse(body || "{}");
    if (req.url === "/retention-phase") console.log("RETENTION", payload.phase);
    if (retention && req.url === "/generation-state") {
      const base = join(data, "cli", methods[0].id, "releases");
      const releases = {};
      for (const name of await readdir(base).catch(() => [])) {
        if (!/^[0-9a-f-]{36}$/.test(name)) continue;
        const directory = join(base, name),
          marker = join(directory, ".lumo-generation.json");
        const receipt = JSON.parse(await readFile(marker, "utf8"));
        if (payload.age) {
          receipt.createdAt = 0;
          receipt.retiredAt = 0;
          await writeFile(marker, JSON.stringify(receipt));
        }
        releases[name] = {
          receipt,
          users: (await readdir(directory)).filter((n) => n.startsWith(".use-")),
        };
      }
      res.end(JSON.stringify(releases));
      return;
    }
    if (req.url === "/progress") {
      rows.push(payload);
      await save({ terminal: false });
      console.log(
        "AGENT",
        payload.agentId,
        payload.passed ? "PASS" : "FAIL",
        payload.error || payload.version,
      );
    }
    if (req.url === "/result") finish(payload);
    res.end("{}");
  } catch (e) {
    res.statusCode = 500;
    res.end(String(e));
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{CliManager}from'./components/CliManager';import{useHub}from'./lib/store';import{AGENTS}from'./lib/hub-defaults';import{call}from'./lib/bridge';import'./styles.less';import'./theme.less';
const methods=${JSON.stringify(methods)},post=(path,body)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(body)}),check=(v,m)=>{if(!v)throw Error(m)},wait=ms=>new Promise(r=>setTimeout(r,ms));
const execute=async(selection,action,plan)=>{const taskId=crypto.randomUUID();let timer;const started=performance.now();const promise=call('cli_install_execute',{...selection,taskId,action,expectedDigest:plan.digest});timer=setTimeout(()=>{void call('cancel_installation',{taskId})},${installTimeout});try{const result=await promise;check(result.phase==='succeeded',result.detail);return{taskId,result,elapsedMs:Math.round(performance.now()-started)};}finally{clearTimeout(timer)}};
const canonicalEntry=value=>String(value||'').replaceAll('\\\\','/');
(async()=>{try{
 useHub.setState({detect:async()=>{},notify:()=>{}});createRoot(document.getElementById('root')).render(<CliManager onClose={()=>{}}/>);const platform=await call('cli_install_catalog');
 for(const method of methods){const selection={agentId:method.id,methodId:method.methodId,system:platform.system,architecture:platform.architecture},evidence={agentId:method.id,methodId:method.methodId};try{
   const generations=[];let heldTerminal;for(const action of ['install','update']){
     const plan=await call('cli_install_plan',{...selection,action});check(${JSON.stringify(kind)}==='homebrew'?plan.dependencies.brew===${JSON.stringify(brewPrefix ? join(brewPrefix, "bin/brew") : null)}:plan.managed,'not isolated');check(!plan.blockers.length,plan.blockers.join('; '));const execution=await execute(selection,action,plan);const record=(await call('cli_installations')).find(c=>c.agentId===method.id);check(${JSON.stringify(kind)}==='homebrew'?record?.homebrew?.owned:record?.managed,'missing owned installation record');check(typeof record.version==='string'&&record.version.trim(),'empty verified version');check(!generations.includes(record.generation),'generation did not change');generations.push(record.generation);
     const replay=await call('cli_install_execute',{...selection,taskId:execution.taskId,action,expectedDigest:plan.digest});check(replay.id===execution.taskId&&replay.phase==='succeeded','idempotency replay');
     evidence[action]={packages:plan.packages,generation:record.generation,version:record.version,elapsedMs:execution.elapsedMs};
     if(${retention}&&action==='install'){
       heldTerminal=crypto.randomUUID();await call('terminal_open',{cwd:${JSON.stringify(temp)},id:heldTerminal,sessionId:'generation-retention'});
     }
   }
   const runtimeAgent=AGENTS.find(a=>a.id===method.id);check(runtimeAgent,'missing production Agent definition');evidence.protocol=runtimeAgent.protocol;const detected=await call('detect_agents',{agents:[{...runtimeAgent,command:method.command,env:{...runtimeAgent.env,...(method.id==='cursor'?{CURSOR_CONFIG_DIR:${JSON.stringify(join(temp, "cursor-account"))}}:method.id==='kiro'?{KIRO_HOME:${JSON.stringify(join(temp, "kiro-account"))},KIRO_DATA_DIR:${JSON.stringify(join(temp, "kiro-data"))}}:{})}}]});check(${JSON.stringify(kind)}==='homebrew'?detected[0].path?.startsWith(${JSON.stringify(brewPrefix ? brewPrefix + "/bin/" : null)}):canonicalEntry(detected[0].path).includes('/cli/'+method.id+'/releases/'+generations.at(-1)+'/'),'owned entry not detected after activation');check(typeof detected[0].version==='string'&&detected[0].version.trim(),'detector returned no version');evidence.version=detected[0].version;evidence.managedDetection=${JSON.stringify(kind)}!=='homebrew';evidence.homebrewDetection=${JSON.stringify(kind)}==='homebrew';evidence.idempotentReplay=true;
   if(${retention}){
    const inspect=async(age=false)=>{const r=await post('/generation-state',{age});return r.json()};
    const aged=await inspect(true);check(aged[generations[0]]?.users.length>0,'PTY does not own old generation');check(aged[generations[1]]?.users.length===0,'activation left a pending install lease');
    await post('/retention-phase',{phase:'protecting live PTY and active release'});await wait(70000);const protectedState=await inspect();check(protectedState[generations[0]]&&protectedState[generations[1]],'maintenance removed an active/PTY generation');
    await call('terminal_close',{id:heldTerminal});heldTerminal=null;
    await post('/retention-phase',{phase:'collecting idle retired release'});await wait(70000);const collected=await inspect();check(!collected[generations[0]]&&collected[generations[1]],'idle old generation not collected or current removed');
    evidence.generationRetention={actualBackgroundSweeps:true,ptyProtectsOldRelease:true,activationClearsInstallUsage:true,currentReleasePreserved:true,oldReleaseCollectedAfterPtyExit:true};
   }
   const plan=await call('cli_install_plan',{...selection,action:'remove'});await execute(selection,'remove',plan);
   if(${retention}){await post('/retention-phase',{phase:'collecting uninstalled release'});await wait(70000);const r=await post('/generation-state',{});const state=await r.json();check(!state[generations[1]],'uninstalled owned release not collected');evidence.generationRetention.uninstalledReleaseCollected=true;}check(!(await call('cli_installations')).some(c=>c.agentId===method.id),'record retained after remove');evidence.removed=true;evidence.passed=true;
 }catch(error){evidence.passed=false;evidence.error=String(error);evidence.tasks=await Promise.all((await call('installation_tasks')).filter(t=>t.target.id===method.id).map(t=>call('installation_task',{taskId:t.id})));const remaining=(await call('cli_installations')).find(c=>c.agentId===method.id);if(remaining){const plan=await call('cli_install_plan',{...selection,action:'remove'});await execute(selection,'remove',plan);}}
 await post('/progress',evidence);
 }
 await post('/result',{passed:true,completed:methods.length});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||'')});}})();`;
let native;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "cli-matrix-entry",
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
        windows: [{ label: "main", title: "Lumo CLI 实际安装矩阵验收", width: 1000, height: 800 }],
      },
    }),
  );
  await new Promise((resolvePromise, reject) => {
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
    p.on("exit", (code) => (code === 0 ? resolvePromise() : reject(Error("native build " + code))));
  });
  native = spawn(
    resolve(
      "apps/desktop/src-tauri/target/debug/lumo" + (process.platform === "win32" ? ".exe" : ""),
    ),
    [],
    {
      stdio: "inherit",
      cwd: temp,
      env: {
        ...process.env,
        NO_PROXY: "localhost,127.0.0.1,::1",
        no_proxy: "localhost,127.0.0.1,::1",
        ...(brewPrefix
          ? { SHELL: "/bin/sh", PATH: join(brewPrefix, "bin") + ":" + process.env.PATH }
          : {}),
      },
    },
  );
  let timer;
  const result = await Promise.race([
    done,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(
          () => reject(Error("matrix timeout")),
          methods.length * (installTimeout * 2 + 100000),
        )),
    ),
  ]).finally(() => clearTimeout(timer));
  const preserved = JSON.stringify(before) === JSON.stringify(await snapshot());
  await save({
    passed:
      result.passed && rows.length === methods.length && rows.every((r) => r.passed) && preserved,
    terminal: true,
    result,
    userConfigPreserved: preserved,
    configurationFingerprints: { before, after: await snapshot() },
  });
  assert(result.passed, JSON.stringify(result));
  assert(preserved, "user configuration changed");
  assert.equal(rows.length, methods.length);
  assert(
    rows.every((r) => r.passed),
    "at least one official method failed; inspect per-agent evidence",
  );
  console.log("PASS MATRIX", rows.length);
} finally {
  if (native && native.exitCode === null && native.signalCode === null) {
    let timer;
    const exited = once(native, "exit");
    native.kill();
    await Promise.race([
      exited,
      new Promise(
        (_, reject) =>
          (timer = setTimeout(
            () => reject(Error("native process did not exit; retained test directories")),
            5000,
          )),
      ),
    ]).finally(() => clearTimeout(timer));
  }
  await new Promise((r) => server.close(r));
  await rm(temp, { recursive: true, force: true });
  await rm(data, { recursive: true, force: true });
}
