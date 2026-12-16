// Runs a real AppKit target and a real Lumo host + MCP gateway, using no model API.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { build } from "./lib/build-frontend.mjs";
const outputArg = process.argv.indexOf("--output");
assert(outputArg >= 0 && process.argv[outputArg + 1], "Pass --output <artifact directory>");
const output = resolve(process.argv[outputArg + 1]);
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-skydive-"));
const identifier = "studio.lumo.qa.skydive-" + Date.now();
const state = join(homedir(), ".lumo/instances", identifier);
const proof = join(temp, "fixture-proof.json");
async function run(command, args, options = {}) {
  await new Promise((done, fail) => {
    const p = spawn(command, args, { stdio: "inherit", ...options });
    p.on("error", fail);
    p.on("exit", (c) => (c === 0 ? done() : fail(Error(command + " exited " + c))));
  });
}
let finish;
const done = new Promise((r) => {
  finish = r;
});
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const c of req) body += c;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(body));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const fixtureApp = join(temp, "Skydive Fixture.app");
await mkdir(join(fixtureApp, "Contents/MacOS"), { recursive: true });
await writeFile(
  join(fixtureApp, "Contents/Info.plist"),
  `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>fixture</string><key>CFBundleIdentifier</key><string>studio.lumo.qa.skydive-fixture</string><key>CFBundleName</key><string>Skydive Fixture</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
);
await run("swiftc", [
  resolve("plugins/skydive/tests/Fixture.swift"),
  "-o",
  join(fixtureApp, "Contents/MacOS/fixture"),
]);
const dist = join(temp, "dist");
await mkdir(dist);
await writeFile(
  join(dist, "index.html"),
  '<meta charset="utf-8"><h1>Skydive 原生验收</h1><p id="status">正在安装插件并验证…</p><script src="test.js"></script>',
);
const agent = {
  id: "codex",
  name: "Skydive QA",
  command: process.execPath,
  args: [resolve("plugins/skydive/tests/fixtures/peer.mjs")],
  protocol: "codex",
  env: { SKYDIVE_QA_STATE: state, SKYDIVE_QA_ENDPOINT: endpoint, SKYDIVE_FIXTURE_PROOF: proof },
};
const source = `(async()=>{const invoke=window.__TAURI_INTERNALS__.invoke;try{const plugin=await invoke('install_plugin',{directory:${JSON.stringify(resolve("plugins/skydive"))}});plugin.enabled=true;const snapshot={version:1,resources:[],plugins:[plugin],workspaces:[{id:'qa',name:'Skydive QA',path:${JSON.stringify(temp)}}],sessions:[{id:'qa',name:'Skydive QA',workspaceId:'qa',agentId:'codex',messages:[],status:'idle',permissionMode:'full',created:Date.now()}],agents:[${JSON.stringify(agent)}],roles:[],profiles:[]};await invoke('save_state',{snapshot});await invoke('run_agent',{request:{runId:'skydive-native-qa',sessionId:'qa',cwd:${JSON.stringify(temp)},prompt:'验证 Skydive 插件与 Computer Use 对照',agent:${JSON.stringify(agent)},permissionMode:'full'}});document.querySelector('#status').textContent='正在通过真实 MCP 执行对照测试…';}catch(error){await fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify({passed:false,error:String(error.stack||error)})})}})();`;
await build({
  stdin: { contents: source, resolveDir: process.cwd(), loader: "js" },
  bundle: true,
  format: "iife",
  outfile: join(dist, "test.js"),
});
const config = join(temp, "tauri.qa.json");
await writeFile(
  config,
  JSON.stringify({
    productName: "Lumo Skydive QA",
    identifier,
    build: { beforeBuildCommand: "", frontendDist: dist },
    bundle: { active: false, createUpdaterArtifacts: false },
    app: { windows: [{ label: "main", title: "Skydive 电脑操作验收", width: 800, height: 500 }] },
  }),
);
let native, fixture;
try {
  await run(
    process.execPath,
    [
      resolve("node_modules/@tauri-apps/cli/tauri.js"),
      "build",
      "--debug",
      "--no-bundle",
      "--config",
      config,
    ],
    { cwd: resolve("apps/desktop") },
  );
  const binary = join(temp, "lumo-skydive-qa");
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), binary);
  fixture = spawn(join(fixtureApp, "Contents/MacOS/fixture"), [], {
    env: { ...process.env, SKYDIVE_FIXTURE_PROOF: proof },
    stdio: "inherit",
  });
  native = spawn(binary, [], { stdio: "inherit" });
  let timer;
  const result = await Promise.race([
    done,
    new Promise((_, fail) => {
      timer = setTimeout(() => fail(Error("Native acceptance timeout")), 180000);
    }),
  ]).finally(() => clearTimeout(timer));
  if (result.runs?.length) {
    const quantile = (xs, q) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * q) - 1];
    result.summary = {};
    for (const backend of ["computer-use", "skydive-single", "skydive"]) {
      const runs = result.runs.filter((r) => r.backend === backend);
      result.summary[backend] = {
        n: runs.length,
        success: runs.filter((r) => r.success).length,
        medianMs: quantile(
          runs.map((r) => r.durationMs),
          0.5,
        ),
        p95Ms: quantile(
          runs.map((r) => r.durationMs),
          0.95,
        ),
        calls: runs[0].calls,
        medianResponseBytes: quantile(
          runs.map((r) => r.responseBytes),
          0.5,
        ),
      };
    }
    result.summary.singleSpeedup =
      result.summary["computer-use"].medianMs / result.summary["skydive-single"].medianMs;
    result.summary.speedup =
      result.summary["computer-use"].medianMs / result.summary.skydive.medianMs;
  }
  if (result.largeWorkspace?.runs?.length) {
    const xs = result.largeWorkspace.runs.map((r) => r.durationMs).sort((a, b) => a - b);
    result.largeWorkspace.medianMs = xs[Math.ceil(xs.length * 0.5) - 1];
    result.largeWorkspace.p95Ms = xs[Math.ceil(xs.length * 0.95) - 1];
  }
  await writeFile(
    join(output, "skydive-native-results.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  const workspace = JSON.parse(
    await readFile(join(state, "workspace.json")).catch(() => '{"plugins":[]}'),
  );
  result.installation = {
    id: workspace.plugins[0]?.id,
    path: workspace.plugins[0]?.path,
    enabled: workspace.plugins[0]?.enabled,
  };
  await writeFile(
    join(output, "skydive-native-results.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  assert(result.passed, JSON.stringify(result));
  console.log("SKYDIVE_NATIVE_PASS", JSON.stringify(result.summary));
} finally {
  native?.kill();
  fixture?.kill();
  server.close();
  await rm(state, { recursive: true, force: true });
}
