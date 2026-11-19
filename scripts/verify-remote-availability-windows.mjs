// Runs the actual Windows Tauri host over the existing isolated QA VM's SSH.
// Uses the same renderer-destroying bootstrap as the macOS acceptance runner.
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  copyFile,
  rm,
} from "node:fs/promises";
import { resolve, join, delimiter } from "node:path";
import { homedir, tmpdir } from "node:os";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { createApp } from "../apps/server/src/app.mjs";
import { pairingLink } from "../packages/protocol/index.js";
const exec = promisify(execFile),
  output = resolve("work/deploy/remote-availability-windows");
await mkdir(output, { recursive: true });
const sshArgs = [
  "-F",
  resolve(
    process.env.LUMO_QA_WINDOWS_SSH_CONFIG ||
      "work/qa-vms/lima/lumo-windows-arm64/ssh.config",
  ),
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=10",
];
const host = process.env.LUMO_QA_WINDOWS_SSH_HOST || "lima-lumo-windows-arm64";
const target = "aarch64-pc-windows-msvc",
  identifier = "studio.lumo.qa.remote-availability-windows";
const remote = "C:\\lumo-qa\\remote-availability",
  node = "C:\\lumo-qa\\node\\node-v22.21.1-win-arm64\\node.exe";
const quote = (s) => "'" + s.replaceAll("'", "''") + "'";
async function ps(source) {
  const script =
    '[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);$ProgressPreference="SilentlyContinue";$ErrorActionPreference="Stop";' +
    source;
  return (
    await exec(
      "ssh",
      [
        ...sshArgs,
        host,
        "powershell",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { maxBuffer: 4e6 },
    )
  ).stdout;
}
const report = {
  passed: false,
  platform: "windows-arm64-vm",
  checks: [],
  limitations: [
    "虚拟机无法代表物理网卡、Modern Standby 或硬件唤醒",
    "未执行 Windows 重启或注销",
    "没有向虚拟机复制模型账号凭证",
  ],
};
const pass = (name) => {
  report.checks.push({ name });
  console.log("PASS WINDOWS", name);
};
const temp = await mkdtemp(join(tmpdir(), "lumo-remote-windows-"));
const api = await createApp({ database: join(temp, "relay.sqlite") });
await api.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${api.server.address().port}`;
const pair = await api.inject({ method: "POST", url: "/v1/pairings" });
assert.equal(pair.statusCode, 200);
const pairing = {
  ...pair.json(),
  server: origin,
  key: randomBytes(32).toString("base64"),
  trusted: true,
  expires: 0,
};
const fixture = {
  id: "fixture",
  name: "本机协议验收",
  command: node,
  args: [remote + "\\peer.mjs"],
  protocol: "codex",
  env: { LUMO_QA_RUN_LOG: remote + "\\launches.jsonl" },
  description: "QA",
  color: "#777",
};
let ready = false,
  failure,
  tunnel;
const binary = resolve(
  "apps/desktop/src-tauri/target",
  target,
  "debug/lumo.exe",
);
const endpoint = "http://127.0.0.1:47988";
const launcher = `$env:PATH=${quote("C:\\lumo-qa\\node\\node-v22.21.1-win-arm64;C:\\lumo-qa\\git\\cmd;")}+$env:PATH;$p=Start-Process -FilePath ${quote(remote + "\\lumo-remote.exe")} -ArgumentList '--background' -WorkingDirectory ${quote(remote)} -PassThru -RedirectStandardOutput ${quote(remote + "\\out.log")} -RedirectStandardError ${quote(remote + "\\err.log")};$p.Id|Set-Content ${quote(remote + "\\pid")}`;
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    if (req.url === "/bootstrap") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          pairing,
          agents: [fixture],
          project: remote + "\\project",
        }),
      );
      return;
    }
    if (req.url === "/client.exe") {
      res.end(await readFile(binary));
      return;
    }
    if (req.url === "/peer.mjs") {
      res.end(
        await readFile(
          "apps/desktop/tests/fixtures/remote-availability-peer.mjs",
        ),
      );
      return;
    }
    if (req.url === "/launcher.ps1") {
      res.end(launcher);
      return;
    }
    let body = "";
    for await (const b of req) body += b;
    if (req.url === "/ready") ready = true;
    if (req.url === "/error") failure = body;
    res.end("ok");
  } catch (e) {
    res.writeHead(500);
    res.end(String(e));
  }
});
await new Promise((r) => server.listen(47988, "127.0.0.1", r));
const until = async (fn, label, timeout = 60000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (failure) throw Error(failure);
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw Error("timeout: " + label);
};
const { DeviceChannel } = await import(
  pathToFileURL(resolve("work/deploy/remote-availability-native/phone.mjs"))
);
const phone = new DeviceChannel(
  {
    name: "Windows手机验收",
    uuid: randomUUID,
    randomBytes: (n) => new Uint8Array(randomBytes(n)),
    createSocket: (url) => new WebSocket(url),
    storage: {
      getItem: async () => null,
      setItem: async () => {},
      removeItem: async () => {},
    },
  },
  false,
);
async function stop() {
  await ps(
    `Get-Process lumo-remote -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq ${quote(remote + "\\lumo-remote.exe")}}|Stop-Process -Force;exit 0`,
  );
  ready = false;
}
async function launch() {
  void ps(launcher + ";$p.WaitForExit();Write-Output ('NATIVE_EXIT='+$p.ExitCode)").then(v=>console.log(v.trim())).catch(e=>{failure=String(e)});
  await until(() => ready, "Windows native bootstrap", 90000);
}
try {
  report.os = (await ps("[Environment]::OSVersion.VersionString")).trim();
  const vmTime=Number((await ps('[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()')).trim());
  report.clockSkewBeforeMs=Date.now()-vmTime;
  if(Math.abs(report.clockSkewBeforeMs)>60000)await ps(`Set-Date -Date ([DateTimeOffset]::FromUnixTimeMilliseconds(${Date.now()}).LocalDateTime)|Out-Null`);

  for (const name of ["setup.js", "index.html"])
    await writeFile(
      join(output, name),
      (
        await readFile(
          resolve("work/deploy/remote-availability-native", name),
          "utf8",
        )
      ).replaceAll("127.0.0.1:47987", "127.0.0.1:47988"),
    );
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo remote Windows QA",
            width: 800,
            height: 600,
            visible: false,
          },
        ],
      },
    }),
  );
  const sysroot = join(homedir(), "Library/Caches/cargo-xwin/xwin");
  const flags = [
    "--target=" + target,
    ...[
      "crt/include",
      "sdk/include/ucrt",
      "sdk/include/um",
      "sdk/include/shared",
      "sdk/include/winrt",
    ].flatMap((p) => ["-isystem", join(sysroot, p)]),
  ].join(" ");
  const libs=['crt/lib/aarch64','sdk/lib/um/aarch64','sdk/lib/ucrt/aarch64'].map(p=>join(sysroot,p));
  const buildEnv={...process.env,PATH:[resolve('.tools/bin'),join(homedir(),'Library/Caches/cargo-xwin'),process.env.PATH].join(delimiter),
    ['CC_'+target]:'clang',['CXX_'+target]:'clang++',['CFLAGS_'+target]:flags,['CXXFLAGS_'+target]:flags,
    ['AR_'+target]:'llvm-lib',CARGO_TARGET_AARCH64_PC_WINDOWS_MSVC_LINKER:'lld-link',
    CARGO_TARGET_AARCH64_PC_WINDOWS_MSVC_RUSTFLAGS:['-C linker-flavor=lld-link',...libs.map(p=>'-Lnative='+p)].join(' '),LIB:libs.join(';')};
  if (!process.argv.includes("--skip-build"))
    await new Promise((done, reject) => {
      const p = spawn(
        process.execPath,
        [
          resolve("node_modules/@tauri-apps/cli/tauri.js"),
          "build",
          "--debug",
          "--no-bundle",
          "--target",
          target,
          "--runner",
          "cargo",
          "--config",
          config,
        ],
        { cwd: resolve("apps/desktop"), env: buildEnv, stdio: "inherit" },
      );
      p.on("error", reject);
      p.on("exit", (c) =>
        c === 0 ? done() : reject(Error("Windows native build " + c)),
      );
    });
  pass("Windows ARM64 原生程序交叉编译成功");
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
      "127.0.0.1:47988:127.0.0.1:47988",
      "-R",
      `127.0.0.1:${api.server.address().port}:127.0.0.1:${api.server.address().port}`,
      host,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  await new Promise((r, j) => {
    const timer = setTimeout(r, 1000);
    tunnel.once("error", j);
    tunnel.once("exit", (c) => {
      clearTimeout(timer);
      j(Error("tunnel " + c));
    });
  });
  await stop();
  await ps(
    `New-Item -ItemType Directory -Force ${quote(remote + "\\project")}|Out-Null;Remove-Item -LiteralPath (Join-Path $env:USERPROFILE '.lumo\\instances\\${identifier}') -Recurse -Force -ErrorAction SilentlyContinue;Remove-Item -LiteralPath ${quote(remote + "\\launches.jsonl")} -Force -ErrorAction SilentlyContinue;Invoke-WebRequest -UseBasicParsing '${endpoint}/client.exe' -OutFile ${quote(remote + "\\lumo-remote.exe")};Invoke-WebRequest -UseBasicParsing '${endpoint}/peer.mjs' -OutFile ${quote(remote + "\\peer.mjs")};if((Get-FileHash ${quote(remote + "\\lumo-remote.exe")}).Hash.ToLower() -ne '${createHash(
      "sha256",
    )
      .update(await readFile(binary))
      .digest("hex")}'){throw 'binary digest mismatch'}`,
  );
  await launch();
  console.log("Windows bootstrap ready");
  phone.subscribe(s=>console.log("PHONE",s.status,s.error));
  await phone.connect(
    pairingLink(origin, pairing.room, pairing.mobileToken, pairing.key),
  );
  await until(
    () => phone.state.status === "connected" && phone.state.availability,
    "phone handshake",
  );
  pass(
    "真实 Windows WebView2 设置组件切换设置后关闭窗口、清空页面，手机仍可连接",
  );
  const status = await until(async () => {
    const s = await phone.request("availability_status");
    return s.preventingSleep ? s : null;
  }, "Windows power guard");
  assert.equal(status.platform, "windows");
  assert(status.loginRecovery);
  const requests = await ps("powercfg /requests");
  await writeFile(join(output, "power-requests.txt"), requests);
  assert(requests.toLowerCase().includes("lumo-remote.exe"), requests);
  pass("powercfg /requests 检测到 Lumo 的实际 SYSTEM 电源请求");
  const login = await ps(
    `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').${quote(identifier)}`,
  );
  assert(login.includes("lumo-remote.exe") && login.includes("--background"));
  pass("当前用户 Run 登录启动项已实际写入");
  const args = {
    requestId: randomUUID(),
    agentId: "fixture",
    workspaceId: "project",
    text: "Windows 无界面任务",
  };
  const first = await phone.request("native_run", args);
  const again = await phone.request("native_run", args);
  assert.equal(first.id, again.id);
  assert(again.replayed);
  await until(async () => {
    const { tasks } = await phone.request("native_tasks");
    return tasks.some(
      (t) => t.id === first.id && t.result?.text.includes("RECOVERY_COMPLETE"),
    );
  }, "Windows execution");
  const launches = await ps(
    `@(Get-Content ${quote(remote + "\\launches.jsonl")}).Count`,
  );
  assert.equal(Number(launches.trim()), 1);
  pass("真实 Windows 子进程完成后台任务并返回结果，重试不会重复执行");
  const approval = await phone.request("native_run", {
    ...args,
    requestId: randomUUID(),
    text: "APPROVE_REMOTE",
  });
  const waiting = await until(async () => {
    const { tasks } = await phone.request("native_tasks");
    return tasks.find((t) => t.id === approval.id && t.approvals.length);
  }, "Windows approval");
  assert.equal(waiting.approvals[0].data.input.command, "echo REMOTE_APPROVAL");
  await phone.request("native_approval", {
    id: approval.id,
    approvalId: waiting.approvals[0].id,
    allow: false,
  });
  await until(async () => {
    const { tasks } = await phone.request("native_tasks");
    return tasks.some(
      (t) =>
        t.id === approval.id && t.result?.text === "REMOTE_APPROVAL_DENIED",
    );
  }, "Windows denial");
  pass("Windows 原生审批展示具体命令，拒绝结果真实返回子进程");
  await stop();
  await until(() => phone.state.status !== "connected", "host disconnect");
  await launch();
  await until(() => phone.state.status === "connected", "Windows reconnect");
  assert(
    (await phone.request("native_tasks")).tasks.some(
      (t) => t.id === first.id && t.result,
    ),
  );
  pass("Windows 进程重启自动恢复加密连接和持久化任务历史");
  await phone.request("availability_update", { onPower: false });
  await until(
    async () => !(await phone.request("availability_status")).preventingSleep,
    "release",
  );
  assert(
    !(await ps("powercfg /requests")).toLowerCase().includes("lumo-remote.exe"),
  );
  pass("关闭远程可用后实际释放 Windows 电源请求");
  report.passed = true;
} catch (e) {
  report.error = String(e);
  try {
    report.nativeLog = await ps(
      `Get-Content -Encoding UTF8 -Raw ${quote(remote + "\\err.log")} -ErrorAction SilentlyContinue`,
    );
  } catch {}
  throw e;
} finally {
  await phone.forget().catch(() => {});
  await stop().catch(() => {});
  await ps(
    `Remove-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name ${quote(identifier)} -ErrorAction SilentlyContinue`,
  ).catch(() => {});
  tunnel?.kill();
  server.close();
  await api.close();
  await rm(temp, { recursive: true, force: true });
  report.checkedAt = new Date().toISOString();
  await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
