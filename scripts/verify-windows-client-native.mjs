import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { resolve, join, delimiter } from "node:path";
import assert from "node:assert/strict";

// This runner builds on the host but executes production IPC in the isolated
// Windows VM's actual interactive WebView2 session. The SSH reverse forward
// keeps QA callbacks on loopback; the production CSP is not weakened.
const exec = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const sshConfig = resolve(
  process.env.LUMO_QA_WINDOWS_SSH_CONFIG || "work/qa-vms/lima/lumo-windows-arm64/ssh.config",
);
const host = process.env.LUMO_QA_WINDOWS_SSH_HOST || "lima-lumo-windows-arm64";
const target = process.env.LUMO_QA_WINDOWS_TARGET || "aarch64-pc-windows-msvc";
assert(["aarch64-pc-windows-msvc", "x86_64-pc-windows-msvc"].includes(target));
const arch = target.startsWith("aarch64") ? "aarch64" : "x86_64";
const qaProxy = process.env.LUMO_QA_FORWARD_HTTP_PROXY
  ? new URL(process.env.LUMO_QA_FORWARD_HTTP_PROXY)
  : null;
if (qaProxy)
  assert(
    qaProxy.protocol === "http:" &&
      qaProxy.hostname === "127.0.0.1" &&
      qaProxy.port &&
      !qaProxy.username &&
      !qaProxy.password,
    "QA proxy must be an explicit unauthenticated host loopback HTTP proxy",
  );
const kind = process.env.LUMO_QA_INSTALL_KIND || "node-package";
assert(["node-package", "bun-package", "source-build", "vendor-archive", "winget"].includes(kind));
const managedKind = ["node-package", "bun-package", "source-build", "vendor-archive"].includes(
  kind,
);
const requested = process.env.LUMO_QA_AGENTS?.split(",").filter(Boolean);
const catalog = JSON.parse(
  await readFile("apps/desktop/src-tauri/resources/cli-installers.json", "utf8"),
);
const methods = catalog.agents.flatMap((a) =>
  a.methods
    .filter(
      (m) =>
        m.kind === kind &&
        m.systems.includes("windows") &&
        (m.platformArchitectures?.windows || m.architectures).includes(arch) &&
        (!requested || requested.includes(a.id)),
    )
    .map((m) => ({ agentId: a.id, methodId: m.id, name: a.name })),
);
assert(
  methods.length && (!requested || requested.every((id) => methods.some((m) => m.agentId === id))),
  "No reviewed Windows installation methods selected",
);
const id = randomUUID();
const resumeInstance = process.env.LUMO_QA_RESUME_INSTANCE;
assert(
  !resumeInstance ||
    (kind === "source-build" &&
      requested?.length === 1 &&
      requested[0] === "hermes" &&
      /^studio\.lumo\.qa\.(?:windows-client-[a-f0-9-]{36}|h-[a-f0-9]{8})$/.test(resumeInstance)),
  "Only an explicitly retained isolated Hermes test instance can resume",
);
// Keep the isolated identifier short enough for native Windows C/C++ build paths.
const identifier =
  resumeInstance ||
  (kind === "source-build" && requested?.length === 1 && requested[0] === "hermes"
    ? "studio.lumo.qa.h-" + id.slice(0, 8)
    : "studio.lumo.qa.windows-client-" + id);
console.log("QA_INSTANCE", identifier);
const remote = "C:\\lumo-qa\\client-" + id;
const taskName = "Lumo-QA-" + id;
const nodeDirectory =
  process.env.LUMO_QA_WINDOWS_NODE_DIRECTORY || "C:\\lumo-qa\\node\\node-v22.21.1-win-arm64";
assert(
  /^C:\\lumo-qa\\node\\node-v[\d.]+-win-(arm64|x64)$/.test(nodeDirectory),
  "Expected an isolated QA Node runtime",
);
const output = resolve("work/deploy/windows-client-native", id);
const operationTimeout = Number(process.env.LUMO_QA_INSTALL_TIMEOUT_MS || 300000);
assert(
  Number.isSafeInteger(operationTimeout) &&
    operationTimeout >= 300000 &&
    operationTimeout <= 1800000,
);
const reportPath = resolve(
  process.env.LUMO_QA_REPORT || "work/agent-install-research/windows-client-native-result.json",
);
const sshArgs = ["-F", sshConfig, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
const psQuote = (value) => "'" + value.replaceAll("'", "''") + "'";
async function powershell(source) {
  const code =
    '[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);$ProgressPreference="SilentlyContinue";$ErrorActionPreference="Stop";\n' +
    source;
  const encoded = Buffer.from(code, "utf16le").toString("base64");
  return exec(
    "ssh",
    [...sshArgs, host, "powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    { maxBuffer: 4 * 1024 * 1024 },
  );
}
async function fingerprint() {
  const names = [
    ".npmrc",
    ".pnpmrc",
    ".gitconfig",
    ".config/git/config",
    ".claude.json",
    ".claude/settings.json",
    ".claude/.credentials.json",
    ".codex/config.toml",
    ".codex/auth.json",
    ".cursor/cli-config.json",
    ".qwen/settings.json",
    ".pi/agent/settings.json",
    ".hermes/config.yaml",
    ".hermes/.env",
    "Documents/WindowsPowerShell/Microsoft.PowerShell_profile.ps1",
    "Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
  ];
  const { stdout } = await powershell(
    `$h=@{};foreach($n in @(${names.map(psQuote).join(",")})){$p=Join-Path $env:USERPROFILE $n;if(Test-Path -LiteralPath $p){$h[$n]=(Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash}else{$h[$n]=$null}};foreach($scope in @('User','Machine')){$v=[Environment]::GetEnvironmentVariable('Path',$scope);$h['registry:path:'+$scope]=if($null -eq $v){$null}else{$sha=[Security.Cryptography.SHA256]::Create();try{([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($v)))).Replace('-','').ToLower()}finally{$sha.Dispose()}}};$j=ConvertTo-Json -Compress $h;Write-Output ('QA_RESULT='+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)))`,
  );
  const match = stdout.match(/QA_RESULT=([A-Za-z0-9+/=]+)/);
  assert(match, "Missing Windows configuration fingerprints");
  return JSON.parse(Buffer.from(match[1], "base64").toString());
}
const before = await fingerprint();
const rows = [];
let reportFields = {};
let finish;
const result = new Promise((done) => (finish = done));
let finished = false;
const finishOnce = (value) => {
  if (!finished) {
    finished = true;
    finish(value);
  }
};
const interrupted = () =>
  finishOnce({ passed: false, error: "Windows native acceptance interrupted" });
process.once("SIGTERM", interrupted);
process.once("SIGINT", interrupted);
let executable;
let launcherSource;
const save = async (extra) => {
  reportFields = { ...reportFields, ...extra };
  await mkdir(resolve("work/agent-install-research"), { recursive: true });
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        engine: "actual Windows interactive WebView2 / production App and IPC / official " + kind,
        target,
        identifier,
        testMode: resumeInstance
          ? "retained-failed-profile-install-update"
          : "fresh-instance-install-update",
        methods,
        rows,
        ...reportFields,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
  );
};
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    if (req.method === "GET" && req.url === "/client.exe") {
      const bytes = await readFile(executable);
      res.end(bytes);
      return;
    }
    if (req.method === "GET" && req.url === "/launcher.ps1") {
      res.end(launcherSource);
      return;
    }
    let body = "";
    for await (const c of req) body += c;
    const payload = JSON.parse(body || "{}");
    if (req.url === "/progress") {
      rows.push(payload);
      console.log(
        "WINDOWS",
        payload.agentId,
        payload.passed ? "PASS" : "FAIL",
        payload.error || payload.version,
      );
      await save({ terminal: false });
    }
    if (req.url === "/stage") console.log("WINDOWS STAGE", payload.stage);
    if (req.url === "/result") finishOnce(payload);
    if (req.url === "/native-exit")
      finishOnce({
        passed: false,
        error: "Native App exited before acceptance completed",
        ...payload,
      });
    res.end("{}");
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const port = server.address().port,
  endpoint = "http://127.0.0.1:" + port;
const source = `import React from'react';import{createRoot}from'react-dom/client';import{CliManager}from'./components/CliManager';import{TerminalPane}from'./components/Tools';import{useHub}from'./lib/store';import{AGENTS}from'./lib/hub-defaults';import{call}from'./lib/bridge';import'./styles.less';import'./theme.less';
const post=(path,body)=>fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(body)}),check=(v,m)=>{if(!v)throw Error(m)},wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,label)=>{for(let i=0;i<1200;i++){if(await fn())return;await wait(50)}throw Error('等待超时：'+label)};
const execute=async(selection,action,plan)=>{const taskId=crypto.randomUUID();const started=performance.now();const timer=setTimeout(()=>{void call('cancel_installation',{taskId})},${operationTimeout});try{const receipt=await call('cli_install_execute',{...selection,action,taskId,expectedDigest:plan.digest});check(receipt.phase==='succeeded',receipt.detail);return{taskId,elapsedMs:Math.round(performance.now()-started)}}finally{clearTimeout(timer)}};
(async()=>{try{
await post('/stage',{stage:'WebView2 已加载'});useHub.setState({detect:async()=>{},notify:()=>{}});createRoot(document.getElementById('root')).render(<CliManager onClose={()=>{}}/>);
const platform=await call('cli_install_catalog');check(platform.system==='windows'&&platform.architecture===${JSON.stringify(arch)},'实际 Windows 架构不一致');
await until(()=>document.querySelector('.cli-platforms'),'系统识别');check(document.querySelector('.cli-platforms').textContent.includes('Windows'),'未展示识别系统');check(!document.querySelector('.cli-platforms select'),'仍允许切换系统');
if(${process.env.LUMO_QA_EXPECT_LONGPATH_BLOCKER === "1"}){const method=${JSON.stringify(methods)}[0];const plan=await call('cli_install_plan',{...method,system:platform.system,architecture:platform.architecture,action:'install'});check(plan.blockers.some(b=>b.includes('Win32 长路径')),'未明确阻止未启用长路径的安装');check(!Object.keys(plan.packages).length,'前置条件失败后仍发起源码查询');await post('/progress',{agentId:method.agentId,methodId:method.methodId,prerequisiteBlocked:true,passed:true});await post('/result',{passed:true,windowsSystemReadOnly:true,preflightOnly:true});return;}
const terminalId=crypto.randomUUID();const terminalHost=document.createElement('div');terminalHost.style.cssText='position:fixed;bottom:0;left:0;width:700px;height:240px;z-index:100;background:white';document.body.appendChild(terminalHost);const terminalRoot=createRoot(terminalHost);terminalRoot.render(<TerminalPane cwd=${JSON.stringify(remote)} visible={true} terminalId={terminalId} sessionId="windows-native-qa"/>);let terminal;
const terminalText=async()=>{terminal=await call('terminal_open',{id:terminalId,cwd:${JSON.stringify(remote)},sessionId:'windows-native-qa'});return new TextDecoder().decode(new Uint8Array(terminal.bytes)).replace(/\\x1b\\[[0-?]*[ -/]*[@-~]/g,'')};
await until(async()=>(await terminalText()).includes('>'),'原生终端准备');await call('terminal_write',{id:terminalId,data:'echo LUMO_NATIVE_PTY_READY\\r'});
await until(async()=>(await terminalText()).split('LUMO_NATIVE_PTY_READY').length>=3,'原生终端输出');await call('terminal_close',{id:terminalId});terminalRoot.unmount();terminalHost.remove();await post('/stage',{stage:'原生 PTY 可交互'});
for(const method of ${JSON.stringify(methods)}){const selection={...method,system:platform.system,architecture:platform.architecture},evidence={agentId:method.agentId,methodId:method.methodId};try{
const generations=[];for(const action of ['install','update']){await post('/stage',{stage:method.agentId+' '+action});const plan=await call('cli_install_plan',{...selection,action});check(!plan.blockers.length,plan.blockers.join('; '));const execution=await execute(selection,action,plan);const record=(await call('cli_installations')).find(c=>c.agentId===method.agentId);check(record&&(record.managed||record.winget?.owned),'安装记录缺失或归属错误');check(!generations.includes(record.generation),'更新未切换代次');generations.push(record.generation);const replay=await call('cli_install_execute',{...selection,action,taskId:execution.taskId,expectedDigest:plan.digest});check(replay.phase==='succeeded','重复回执失效');evidence[action]={version:record.version,elapsedMs:execution.elapsedMs,generation:record.generation};}
const agent=AGENTS.find(a=>a.id===method.agentId);const detected=await call('detect_agents',{agents:[agent]});const path=String(detected[0]?.path||'').replaceAll('\\\\','/');check(${managedKind}?path.includes('/cli/'+method.agentId+'/releases/'+generations.at(-1)+'/'):!!path,'未检测到新安装启动入口');check(detected[0].version,'无法获取版本');evidence.version=detected[0].version;evidence.managedDetection=${managedKind};
const plan=await call('cli_install_plan',{...selection,action:'remove'});await execute(selection,'remove',plan);check(!(await call('cli_installations')).some(c=>c.agentId===method.agentId),'卸载未移除记录');evidence.removed=true;evidence.idempotentReplay=true;evidence.passed=true;
}catch(error){evidence.passed=false;evidence.error=String(error);evidence.tasks=await Promise.all((await call('installation_tasks')).filter(t=>t.target.id===method.agentId).map(t=>call('installation_task',{taskId:t.id})));}
await post('/progress',evidence);}
await post('/result',{passed:true,windowsSystemReadOnly:true,nativePty:true});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-5000)});}})();`;
let tunnel;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "windows-native-qa",
        enforce: "pre",
        transform(_, file) {
          if (file === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [{ label: "main", title: "Lumo Windows 原生安装验收", width: 1100, height: 780 }],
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
        "--no-bundle",
        "--target",
        target,
        "--runner",
        "cargo-xwin",
        "--config",
        config,
      ],
      {
        cwd: resolve("apps/desktop"),
        env: { ...process.env, PATH: resolve(".tools/bin") + delimiter + process.env.PATH },
        stdio: "inherit",
      },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("Windows QA build " + code))));
  });
  executable = resolve("apps/desktop/src-tauri/target", target, "debug/lumo.exe");
  const sha256 = createHash("sha256")
    .update(await readFile(executable))
    .digest("hex");
  tunnel = spawn(
    "ssh",
    [
      ...sshArgs,
      "-o",
      "ControlMaster=no",
      "-o",
      "ControlPath=none",
      "-o",
      "ForkAfterAuthentication=no",
      "-o",
      "ExitOnForwardFailure=yes",
      "-N",
      "-R",
      `127.0.0.1:${port}:127.0.0.1:${port}`,
      ...(qaProxy ? ["-R", `127.0.0.1:${qaProxy.port}:127.0.0.1:${qaProxy.port}`] : []),
      host,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  await new Promise((done, reject) => {
    const timer = setTimeout(done, 1000);
    tunnel.once("error", reject);
    tunnel.once("exit", (code) => {
      clearTimeout(timer);
      reject(Error("QA reverse forward exited " + code));
    });
  });
  const launcher = `$env:HOME=$null;$env:PATH=${psQuote(nodeDirectory + ";C:\\lumo-qa\\git\\cmd;")}+$env:PATH;$p=Start-Process -FilePath ${psQuote(remote + "\\lumo-qa-client.exe")} -WorkingDirectory ${psQuote(remote)} -PassThru -RedirectStandardOutput ${psQuote(remote + "\\out.log")} -RedirectStandardError ${psQuote(remote + "\\err.log")};$p.Id | Set-Content ${psQuote(remote + "\\pid")};$p.WaitForExit();$body=ConvertTo-Json -Compress @{exitCode=$p.ExitCode;stderr=(Get-Content -Encoding UTF8 -Raw ${psQuote(remote + "\\err.log")})};Invoke-WebRequest -UseBasicParsing -Method POST -Uri ${psQuote(endpoint + "/native-exit")} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) | Out-Null`;
  // The official vcpkg bootstrap uses WinHTTP proxy syntax (authority, no URL scheme).
  const nativeProxy = process.env.LUMO_QA_WINDOWS_NATIVE_PROXY === "1";
  const bypass = nativeProxy
    ? process.env.LUMO_QA_DIRECT_GITHUB_API === "1"
      ? "api.github.com"
      : "localhost"
    : "localhost,127.0.0.1,::1" +
      (process.env.LUMO_QA_DIRECT_GITHUB_API === "1" ? ",api.github.com" : "");
  launcherSource =
    (qaProxy
      ? `$env:HTTP_PROXY=${psQuote(nativeProxy ? qaProxy.host : qaProxy.origin)};$env:HTTPS_PROXY=$env:HTTP_PROXY;$env:NO_PROXY=${psQuote(bypass)};`
      : "") + launcher;
  await powershell(
    `New-Item -ItemType Directory -Force ${psQuote(remote)} | Out-Null;Invoke-WebRequest -UseBasicParsing ${psQuote(endpoint + "/client.exe")} -OutFile ${psQuote(remote + "\\lumo-qa-client.exe")};if((Get-FileHash ${psQuote(remote + "\\lumo-qa-client.exe")} -Algorithm SHA256).Hash.ToLower() -ne ${psQuote(sha256)}){throw 'QA executable digest mismatch'};Invoke-WebRequest -UseBasicParsing ${psQuote(endpoint + "/launcher.ps1")} -OutFile ${psQuote(remote + "\\launcher.ps1")};$a=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${psQuote('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + remote + '\\launcher.ps1"')};$p=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited;Register-ScheduledTask -TaskName ${psQuote(taskName)} -Action $a -Principal $p -Force | Out-Null;Start-ScheduledTask -TaskName ${psQuote(taskName)};Write-Output 'QA interactive task started'`,
  );
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(
          () => reject(Error("Windows native acceptance timeout")),
          methods.length * (operationTimeout * 2 + 50000) + 90000,
        )),
    ),
  ]).finally(() => clearTimeout(timer));
  const after = await fingerprint();
  const preserved =
    JSON.stringify(Object.entries(before).sort()) === JSON.stringify(Object.entries(after).sort());
  await save({
    ...report,
    passed:
      report.passed && rows.length === methods.length && rows.every((r) => r.passed) && preserved,
    terminal: true,
    sha256,
    userConfigPreserved: preserved,
    configurationFingerprints: { before, after },
  });
  assert(report.passed, JSON.stringify(report));
  assert.equal(rows.length, methods.length);
  assert(
    rows.every((r) => r.passed),
    "At least one actual Windows installation method failed",
  );
  assert(preserved, "User configuration changed");
  console.log("PASS WINDOWS NATIVE", rows.length);
} catch (error) {
  await save({ passed: false, terminal: true, error: String(error) });
  throw error;
} finally {
  await powershell(
    `Stop-ScheduledTask -TaskName ${psQuote(taskName)} -ErrorAction SilentlyContinue;Unregister-ScheduledTask -TaskName ${psQuote(taskName)} -Confirm:$false -ErrorAction SilentlyContinue;Get-Process lumo-qa-client -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq ${psQuote(remote + "\\lumo-qa-client.exe")}} | Stop-Process -Force`,
  ).catch(() => {});
  tunnel?.kill();
  await new Promise((done) => server.close(done));
  process.removeListener("SIGTERM", interrupted);
  process.removeListener("SIGINT", interrupted);
  // Keep isolated VM logs/data on failure for investigation. No user profile
  // or pre-existing package is deleted by this host-side acceptance runner.
}
