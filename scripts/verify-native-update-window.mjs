import { deploymentEnvironment, deploymentOrigin } from "./deployment-environment.mjs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const from = process.env.LUMO_QA_UPDATE_FROM;
const origin = from ? deploymentOrigin(deploymentEnvironment()) : "http://127.0.0.1:4545";
// Public update downloads can take several minutes on constrained links.
const timeoutMs = Number(process.env.LUMO_QA_UPDATE_TIMEOUT_MS || (from ? 600000 : 120000));
if (!Number.isFinite(timeoutMs) || timeoutMs < 15000 || timeoutMs > 900000)
  throw Error("Invalid native update QA timeout");
const output = resolve("work/deploy/native-update-window");
await mkdir(output, { recursive: true });
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "POST") {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    finish(JSON.parse(Buffer.concat(chunks)));
    res.end("ok");
  } else {
    res.setHeader("Content-Type", "text/html");
    res.end("<h1>Multi WebView fixture</h1>");
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}`;
await writeFile(
  resolve(output, "index.html"),
  '<h1>原生更新窗口验收</h1><script src="test.js"></script>',
);
await writeFile(
  resolve(output, "test.js"),
  `(async()=>{const steps=[];try{const invoke=window.__TAURI_INTERNALS__.invoke;
const before=await invoke('client_update_status');steps.push({step:'single webview status',phase:before.phase});
await invoke('browser_open',{url:${JSON.stringify(url)},bounds:{x:40,y:90,width:500,height:300}});
for(const command of ${JSON.stringify(from ? ["client_update_status", "client_update_check", "client_update_download", "client_update_discard"] : ["client_update_status", "client_update_check", "client_update_discard", "client_update_download", "client_update_install"])}){try{const value=await invoke(command);steps.push({step:command,phase:value?.phase||'ok'});}catch(error){if(String(error).includes('WebviewWindow'))throw error;steps.push({step:command,expectedStateError:String(error)});}}
await fetch(${JSON.stringify(url)},{method:'POST',body:JSON.stringify({passed:true,steps})});document.querySelector('h1').textContent='原生更新窗口验收通过';
}catch(error){await fetch(${JSON.stringify(url)},{method:'POST',body:JSON.stringify({passed:false,error:String(error),steps})});}})();`,
);
const config = {
  ...(from
    ? {
        version: from,
        plugins: {
          updater: { pubkey: (await readFile("work/keys/lumo-updater.key.pub", "utf8")).trim() },
        },
      }
    : {}),
  identifier: "studio.lumo.qa.update-window",
  build: { beforeBuildCommand: "", frontendDist: output },
  bundle: { active: false },
  app: { windows: [{ label: "main", title: "Lumo 更新验收", width: 900, height: 640 }] },
};
const configFile = resolve(output, "tauri.qa.json");
await writeFile(configFile, JSON.stringify(config));
let app;
try {
  await new Promise((done, reject) => {
    const build = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        configFile,
      ],
      {
        cwd: resolve("apps/desktop"),
        env: { ...process.env, LUMO_UPDATE_SERVICE: origin },
        stdio: "inherit",
      },
    );
    build.on("error", reject);
    build.on("exit", (code) => (code === 0 ? done() : reject(Error("native QA build " + code))));
  });
  if (from) {
    const deadline = Date.now() + 300000;
    const desired = JSON.parse(await readFile("apps/desktop/package.json", "utf8")).version;
    for (;;) {
      const response = await fetch(`${origin}/v1/client-updates/darwin/aarch64/${from}`, {
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok && response.status !== 204 && (await response.json()).version === desired)
        break;
      if (Date.now() > deadline) throw Error("public update feed not published");
      await new Promise((done) => setTimeout(done, 3000));
    }
  }
  app = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], { stdio: "inherit" });
  let timeout;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error("native IPC test timeout")), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timeout));
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(report.steps.length, from ? 5 : 6);
  assert.ok(
    report.steps.some(
      (s) =>
        s.step === "client_update_check" &&
        (from ? s.phase === "available" : s.expectedStateError?.includes("未配置签名更新")),
    ),
    JSON.stringify(report),
  );
  if (from)
    assert.ok(
      report.steps.some((s) => s.step === "client_update_download" && s.phase === "ready"),
      JSON.stringify(report),
    );
  await writeFile(
    resolve(
      from
        ? "work/deploy/workbench-native-download-result.json"
        : "work/deploy/workbench-native-update-result.json",
    ),
    JSON.stringify(report, null, 2),
  );
  console.log(
    "PASS actual macOS WebKit IPC updates before/after adding browser child webview",
    JSON.stringify(report),
  );
} finally {
  app?.kill();
  server.close();
}
