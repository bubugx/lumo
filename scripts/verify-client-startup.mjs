// Production frontend + real native initialization; uses synthetic isolated data.
import { build as viteBuild } from "vite";
import { build as esbuild } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
const output = resolve(
  process.env.LUMO_STARTUP_RELEASE === "1" ? "work/client-startup-release" : "work/client-startup",
);
await mkdir(output, { recursive: true });
const identifier =
  process.env.LUMO_STARTUP_REUSE === "1"
    ? JSON.parse(await readFile(output + "/tauri.qa.json", "utf8")).identifier
    : "studio.lumo.qa.startup-" + Date.now();
const dataRoot = resolve(homedir(), ".lumo/instances", identifier);
await mkdir(dataRoot, { recursive: true });
const fixtureBuild = await esbuild({
  stdin: {
    resolveDir: process.cwd(),
    contents: "export {initial} from './apps/desktop/src/lib/hub-defaults'",
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { initial } = await import(
  "data:text/javascript;base64," + Buffer.from(fixtureBuild.outputFiles[0].text).toString("base64")
);
let finish;
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  finish?.(JSON.parse(raw));
  res.end("ok");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const dist = resolve(output, "dist");
await viteBuild({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: dist, emptyOutDir: true },
  plugins: [
    {
      name: "qa-startup-cpu",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/lib/execution-overview.ts"))
          return code
            .replace(
              "const outputs = new Map",
              "const qaStarted = performance.now(); const outputs = new Map",
            )
            .replace(
              "return result;",
              'performance.measure("qa:execution_overview", {start:qaStarted}); return result;',
            );
      },
    },
  ],
});
let html = await readFile(dist + "/index.html", "utf8");
html = html.replace("</head>", '<script src="/startup-probe.js"></script></head>');
await writeFile(dist + "/index.html", html);
await writeFile(
  dist + "/startup-probe.js",
  `(()=>{void window.__TAURI_INTERNALS__.invoke('plugin:window|set_focus',{label:'main'}).catch(()=>{});let firstVisible=null;const start=Date.now();const sample=()=>{if(firstVisible===null&&document.body?.innerText.trim())firstVisible=performance.now();};const interval=setInterval(async()=>{sample();const entries=performance.getEntriesByType('measure').filter(e=>e.name.startsWith('lumo:'));if(!entries.some(e=>e.name==='lumo:content_ready'))return;clearInterval(interval);await new Promise(r=>setTimeout(r,500));try{const logs=await window.__TAURI_INTERNALS__.invoke('collect_client_logs',{start:start-60000,end:Date.now()});const catalog=await window.__TAURI_INTERNALS__.invoke('load_state');await fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({timeOrigin:performance.timeOrigin,readyEpochMs:performance.timeOrigin+entries.find(e=>e.name==='lumo:content_ready').duration,firstVisibleMs:firstVisible,previewMs:entries.find(e=>e.name==='lumo:conversation_preview')?.duration,transferBytes:JSON.stringify(catalog).length,deferredAssets:catalog.plugins?.filter(p=>p.assetsDeferred).length,phases:entries.map(e=>({phase:e.name.slice(5),startMs:e.startTime,durationMs:e.duration})),renderPhases:performance.getEntriesByType('measure').filter(e=>e.name.startsWith('qa:')).map(e=>({phase:e.name,startMs:e.startTime,durationMs:e.duration})),native:logs.text.split('\\n').filter(Boolean).map(s=>JSON.parse(s)).filter(e=>e.operation.startsWith('startup_')),pluginInstances:document.querySelectorAll('[data-plugin-instance]').length,body:document.body.innerText.slice(0,160)})});}catch(e){fetch(${JSON.stringify(endpoint)},{method:'POST',body:JSON.stringify({error:String(e)})})}},10)})();`,
);
const config = resolve(output, "tauri.qa.json");
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: dist },
    bundle: { active: false },
    app: { windows: [{ label: "main", title: "Lumo Startup QA", width: 1200, height: 800 }] },
  }),
);
const run = async (args, cwd) =>
  new Promise((done, reject) => {
    const p = spawn(process.execPath, args, {
      cwd,
      stdio: "inherit",
      env: { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" },
    });
    p.on("error", reject);
    p.on("exit", (c) => (c === 0 ? done() : reject(Error("build failed " + c))));
  });
const reports = [];
try {
  if (process.env.LUMO_STARTUP_REUSE !== "1")
    await run(
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        ...(process.env.LUMO_STARTUP_RELEASE === "1" ? [] : ["--debug"]),
        "--no-bundle",
        "--config",
        config,
      ],
      resolve("apps/desktop"),
    );
  const plugins = await Promise.all(
    ["agentplay", "deploy", "figma", "knowledge-studio", "office", "requirements"].map(
      async (name) => {
        const source = resolve("plugins", name);
        const manifest = JSON.parse(await readFile(source + "/lumo.plugin.json", "utf8"));
        const path = resolve(dataRoot, "plugins", manifest.id);
        await mkdir(path, { recursive: true });
        for (const file of [
          "lumo.plugin.json",
          manifest.entry,
          manifest.panel,
          manifest.icon,
        ].filter(Boolean)) {
          await mkdir(resolve(path, file, ".."), { recursive: true });
          await copyFile(resolve(source, file), resolve(path, file));
        }
        return {
          id: manifest.id,
          path,
          enabled: true,
          manifest,
          script: await readFile(path + "/index.js", "utf8"),
          panelHtml: await readFile(path + "/panel.html", "utf8"),
        };
      },
    ),
  );
  for (const scenario of process.env.LUMO_STARTUP_LARGE === "1"
    ? ["empty", "history-10mb-six-plugins", "local-size-tool-history"]
    : ["empty", "history-10mb-six-plugins"])
    for (let sample = 0; sample < 3; sample++) {
      const snapshot = structuredClone(initial);
      snapshot.petEnabled = false;
      snapshot.hostEventCursor = 0;
      if (scenario !== "empty") {
        snapshot.plugins = plugins;
        snapshot.sessions = Array.from({ length: 100 }, (_, i) => ({
          id: "qa-" + i,
          name: "启动性能验收 " + i,
          mode: "single",
          roleIds: [],
          status: "idle",
          agentId: "codex",
          profileId: "",
          workspaceId: "",
          directory: "",
          nativeIds: {},
          created: 1,
          messages: Array.from({ length: 100 }, (_, j) => ({
            id: "m-" + i + "-" + j,
            role: j % 2 ? "assistant" : "user",
            name: j % 2 ? "Agent" : "用户",
            time: 1,
            status: "completed",
            blocks: [{ id: "b-" + j, type: "text", text: "Synthetic history. ".repeat(55) }],
          })),
        }));
        snapshot.activeSession = snapshot.sessions[0].id;
        snapshot.sessions[0].messages.at(-1).blocks = [
          { id: "startup", type: "text", text: "启动时优先显示当前对话" },
        ];
      }
      if (scenario === "local-size-tool-history") {
        // Keep only lengths/types from the local data. No user content or paths are
        // copied into the QA instance; its complete workload is generated text.
        const local = JSON.parse(
          await readFile(resolve(homedir(), ".lumo/workspace.json"), "utf8"),
        );
        const active = local.sessions.findIndex((s) => s.id === local.activeSession);
        snapshot.sessions = local.sessions.map((session, i) => ({
          id: "qa-shape-" + i,
          name: "合成历史 " + i,
          agentId: "codex",
          profileId: "",
          workspaceId: "",
          directory: "",
          nativeIds: {},
          created: 1,
          mode: "single",
          roleIds: [],
          status: "idle",
          messages: session.messages.map((m, j) => ({
            id: "qa-shape-message-" + i + "-" + j,
            role: m.role === "user" ? "user" : "assistant",
            name: m.role === "user" ? "用户" : "Agent",
            time: 1,
            status: "completed",
            agentId: "codex",
            profileId: "",
            blocks: (m.blocks || []).map((b, k) => ({
              id: "b-" + i + "-" + j + "-" + k,
              type: b.type,
              title: b.type === "tool" ? "run_command" : undefined,
              status: "completed",
              text:
                b.type === "tool"
                  ? JSON.stringify({
                      type: "commandExecution",
                      command: "synthetic command",
                      aggregatedOutput: "x".repeat(Buffer.byteLength(b.text || "")),
                    })
                  : "合成验收消息。",
            })),
          })),
        }));
        snapshot.activeSession = (snapshot.sessions[active] || snapshot.sessions[0])?.id || "";
      }
      await writeFile(dataRoot + "/workspace.json", JSON.stringify(snapshot));
      const launchAt = Date.now();
      const waiting = new Promise((r) => (finish = r));
      const child = spawn(
        resolve(
          "apps/desktop/src-tauri/target",
          process.env.LUMO_STARTUP_RELEASE === "1" ? "release" : "debug",
          "lumo",
        ),
        [],
        {
          stdio: "inherit",
          env: { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
        },
      );
      let timer;
      try {
        const report = await Promise.race([
          waiting,
          new Promise((r) => (timer = setTimeout(() => r({ error: "startup timeout" }), 45000))),
        ]);
        assert.ok(!report.error, JSON.stringify(report));
        assert.ok(report.firstVisibleMs < 1000, JSON.stringify(report));
        assert.equal(
          report.pluginInstances,
          0,
          "tool runtimes must remain dormant until a queued job exists",
        );
        report.processToReadyMs = report.readyEpochMs - launchAt;
        assert.equal(report.previewMs, undefined, "startup must go directly to the workbench");
        report.processToVisibleMs = report.timeOrigin + report.firstVisibleMs - launchAt;
        report.native = report.native.filter((row) => row.timestamp >= launchAt);
        reports.push({
          scenario,
          sample,
          bytes: Buffer.byteLength(JSON.stringify(snapshot)),
          ...report,
        });
        console.log("STARTUP", JSON.stringify(reports.at(-1)));
      } finally {
        clearTimeout(timer);
        child.kill();
        await new Promise((r) => child.once("exit", r));
      }
    }
  await writeFile(
    output + "/report.json",
    JSON.stringify({ identifier, dataRoot, reports }, null, 2),
  );
  console.log("PASS native startup profiling");
} finally {
  server.close();
}
