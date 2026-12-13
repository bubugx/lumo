import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "./lib/build-frontend.mjs";
import assert from "node:assert/strict";
import { createApp } from "../apps/server/src/app.ts";
const output = resolve("work/deploy/native-client-health");
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-native-health-"));
const admin = { email: "qa-native@lumo.test", password: "qa-only-native-password" };
const api = await createApp({ database: join(temp, "db.sqlite"), admin });
await api.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${api.server.address().port}`;
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  finish(JSON.parse(Buffer.concat(chunks)));
  res.end("ok");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const reportUrl = `http://127.0.0.1:${server.address().port}`;
const agents = [
  ["codex", "codex", "codex", []],
  ["cursor", "cursor-agent", "acp", ["acp"]],
  ["missing", "lumo-no-such-command", "acp", []],
].map(([id, command, protocol, args]) => ({ id, name: id, command, protocol, args, env: {} }));
await writeFile(
  join(output, "index.html"),
  '<h1>Lumo 客户端检测与统计验收</h1><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `import {UsageReporter} from './packages/usage/index';
(async()=>{let reporter;try{const invoke=window.__TAURI_INTERNALS__.invoke;const detections=await invoke('detect_agents',{agents:${JSON.stringify(agents)}});const device=await invoke('desktop_device_info');const again=await invoke('desktop_device_info');if(!device.id||device.id!==again.id||!device.name)throw Error('unstable computer identity');
const models=await invoke('discover_agent_models',{agent:${JSON.stringify(agents[0])}});const defaults=models.filter(m=>m.isDefault);if(defaults.length!==1)throw Error('model default not resolved');
const quota=await invoke('agent_quota',{agent:${JSON.stringify(agents[0])}}).catch(()=>({unavailable:true}));const quotaProbe={available:!quota.unavailable,windows:quota.limits?.length||0};
const sent=[];let status;
reporter=new UsageReporter(async(metrics,batchId)=>{const args={server:${JSON.stringify(origin)},installationId:'native-isolated-qa-install',platform:'macos',metrics,batchId};sent.push(args);await invoke('report_metrics',args);},600000,{status:s=>status=s});
reporter.setEnabled(true);for(let i=0;i<100&&status?.phase!=='sent';i++)await new Promise(r=>setTimeout(r,50));if(status?.phase!=='sent')throw Error('native initial report failed: '+JSON.stringify(status));
reporter.record('completed');reporter.record('error');await new Promise(r=>setTimeout(r,2400));if(status?.phase!=='sent')throw Error('native task report failed');await invoke('report_metrics',sent[0]);reporter.setEnabled(false);
await fetch(${JSON.stringify(reportUrl)},{method:'POST',body:JSON.stringify({passed:true,detections,deviceIdentityStable:true,quotaProbe,defaultModel:defaults[0],reports:sent.map(s=>({metrics:s.metrics,batchId:s.batchId})),lastStatus:status})});
}catch(error){reporter?.setEnabled(false);await fetch(${JSON.stringify(reportUrl)},{method:'POST',body:JSON.stringify({passed:false,error:String(error)})});}})();`,
  },
  bundle: true,
  format: "iife",
  outfile: join(output, "test.js"),
});
const configFile = join(output, "tauri.qa.json");
await writeFile(
  configFile,
  JSON.stringify({
    identifier: "studio.lumo.qa.client-health",
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: { windows: [{ label: "main", title: "Lumo 检测与统计验收", width: 900, height: 640 }] },
  }),
);
let native;
try {
  await new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        configFile,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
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
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("native health test timeout")), 90000);
    }),
  ]).finally(() => clearTimeout(timer));
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(report.detections.find((d) => d.id === "cursor").installed, true);
  assert.equal(report.detections.find((d) => d.id === "missing").installed, false);
  assert.ok(report.detections.find((d) => d.id === "cursor").path.includes(".local/bin"));
  const login = await api.inject({
    method: "POST",
    url: "/v1/auth/admin/login",
    headers: { "x-lumo-client": "web" },
    payload: admin,
  });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const stats = (await api.inject({ url: "/v1/admin/analytics", headers: { cookie } })).json();
  const value = (key) => stats.days.find((r) => r.metric === key)?.value;
  assert.equal(value("launch"), 1);
  assert.equal(value("task_completed"), 1);
  assert.equal(value("task_failed"), 1);
  assert.equal(stats.estimatedInstallations, 1);
  await writeFile(
    "work/deploy/native-client-health-result.json",
    JSON.stringify(
      {
        ...report,
        checkedAt: new Date().toISOString(),
        aggregate: { launch: 1, task_completed: 1, task_failed: 1, installations: 1 },
        isolated: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS actual macOS native Cursor discovery and anonymous startup/task reports, duplicate acknowledgment retry does not double count; isolated API/database only",
  );
} finally {
  native?.kill();
  server.close();
  await api.close();
  await rm(temp, { recursive: true, force: true });
}
