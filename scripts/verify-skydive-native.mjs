// Runs a real AppKit target and a real Lumo host + MCP gateway, using no model API.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, copyFile, rm, rmdir } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { build } from "./lib/build-frontend.mjs";
const fixtureRoot = resolve(import.meta.dirname, "../plugins/skydive/tests");
const outputArg = process.argv.indexOf("--output");
assert(outputArg >= 0 && process.argv[outputArg + 1], "Pass --output <artifact directory>");
const output = resolve(process.argv[outputArg + 1]);
const profile = process.argv.includes("--release") ? "release" : "debug";
const pixelRoundsArg = process.argv.indexOf("--pixel-rounds");
const pixelRounds = pixelRoundsArg >= 0 ? Number(process.argv[pixelRoundsArg + 1]) : 1;
assert(Number.isInteger(pixelRounds) && pixelRounds >= 1 && pixelRounds <= 20);
const targetDirectory = resolve(process.env.CARGO_TARGET_DIR || "apps/desktop/src-tauri/target");
process.env.CARGO_TARGET_DIR = targetDirectory;
await mkdir(output, { recursive: true });
const replayArg = process.argv.indexOf("--replay");
const replay =
  replayArg >= 0 ? JSON.parse(await readFile(resolve(process.argv[replayArg + 1]), "utf8")) : null;
const temp = replay?.temp || (await mkdtemp(join(tmpdir(), "lumo-skydive-")));
const identifier = replay?.identifier || "studio.lumo.qa.skydive-" + Date.now();
const fixtureBundle = identifier + ".fixture";
const otherBundle = identifier + ".other";
const launchBundle = identifier + ".launch";
const state = join(homedir(), ".lumo/instances", identifier);
const proof = join(temp, "fixture-proof.json");
await writeFile(
  proof + ".options.json",
  JSON.stringify({
    onlySnapshots:
      process.argv.includes("--snapshots-only") || process.argv.includes("--screenshots-only"),
    onlyScreenshots: process.argv.includes("--screenshots-only"),
    performanceOnly: process.argv.includes("--performance-only"),
    secureScreenshots: process.argv.includes("--secure-screenshots"),
    backgroundSettings: process.argv.includes("--background-settings"),
    pixelRounds,
    latestSafety: process.argv.includes("--latest-safety"),
    browserSafetyOnly: process.argv.includes("--browser-safety-only"),
    chromeBundle: process.env.SKYDIVE_QA_CHROME ? "studio.lumo.qa.skydive-chrome" : "",
    captureScope:
      process.argv.includes("--capture-scope") || process.argv.includes("--capture-scope-only"),
    captureScopeOnly: process.argv.includes("--capture-scope-only"),
    hostBundle: identifier,
  }),
);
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
let chrome, chromePage;
let rivalRequested = false,
  rivalFinish;
let hostCaptureRequested = false,
  hostCaptureFinish;
const control = join(temp, "distractor-control.json");
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/host-action") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ rival: rivalRequested, capture: hostCaptureRequested }));
    rivalRequested = false;
    hostCaptureRequested = false;
    return;
  }
  if (req.url === "/host-capture" || req.url?.startsWith("/host-capture?")) {
    hostCaptureRequested = {
      password: new URL(req.url, "http://localhost").searchParams.get("password") === "true",
    };
    const result = await new Promise((resolve) => {
      hostCaptureFinish = resolve;
    });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
    return;
  }
  if (req.url?.startsWith("/capture-scope-action")) {
    const params = new URL(req.url, "http://localhost").searchParams;
    const controlPath = params.get("target") === "fixture" ? proof + ".control.json" : control;
    const nonce = String(Date.now()) + Math.random();
    await writeFile(
      controlPath,
      JSON.stringify({
        nonce,
        overlay: params.get("overlay") === "true",
        secureInput: params.get("secureInput") === "true",
        capture: params.get("capture"),
        level: Number(params.get("level") || 1000),
      }),
    );
    const deadline = Date.now() + 2500;
    let receipt;
    while (Date.now() < deadline) {
      receipt = JSON.parse(await readFile(controlPath + ".receipt.json", "utf8").catch(() => "{}"));
      if (receipt.nonce === nonce) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ...receipt, ready: receipt?.nonce === nonce }));
    return;
  }
  if (req.url === "/run-rival") {
    rivalRequested = true;
    const result = await new Promise((resolve) => {
      rivalFinish = resolve;
    });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
    return;
  }
  if (req.url === "/chrome-fixture") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      '<title>Skydive owned browser fixture</title><h1>Skydive web probe</h1><label>Skydive web query<input aria-label="Skydive web query" id="query"></label><button id="submit">Submit Skydive web probe</button><input type="password" value="SKYDIVE_CHROME_SECRET"><output id="result">Ready</output><script>window.proof={count:0,query:""};document.querySelector("#submit").onclick=()=>{window.proof={count:window.proof.count+1,query:document.querySelector("#query").value};document.querySelector("#result").textContent=JSON.stringify(window.proof)}</script>',
    );
    return;
  }
  if (req.url?.startsWith("/chrome-sensitive-case")) {
    const password = new URL(req.url, "http://localhost").searchParams.get("focus") === "password";
    const cdp = await chrome.newCDPSession(chromePage);
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "fullscreen" } });
    await chromePage.locator(password ? 'input[type="password"]' : "#query").focus();
    await chromePage.waitForTimeout(200);
    const proof = await chromePage.evaluate(() => {
      const rect = document.querySelector('input[type="password"]').getBoundingClientRect();
      return {
        focusedPassword: document.activeElement.type === "password",
        passwordCenter: [rect.x + rect.width / 2, rect.y + rect.height / 2],
        screen: [screen.width, screen.height],
        inner: [innerWidth, innerHeight],
      };
    });
    await cdp.detach();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(proof));
    return;
  }
  if (req.url === "/chrome-proof") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(await chromePage.evaluate(() => window.proof)));
    return;
  }
  let body = "";
  for await (const c of req) body += c;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(body));
  if (req.url === "/rival-result") rivalFinish?.(JSON.parse(body));
  if (req.url === "/host-capture-ready") hostCaptureFinish?.(JSON.parse(body));
});
await new Promise((r) =>
  server.listen(replay ? Number(new URL(replay.endpoint).port) : 0, "127.0.0.1", r),
);
const endpoint = `http://127.0.0.1:${server.address().port}`;
const fixtureApp = join(temp, "Skydive Fixture.app");
await mkdir(join(fixtureApp, "Contents/MacOS"), { recursive: true });
await writeFile(
  join(fixtureApp, "Contents/Info.plist"),
  `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>fixture</string><key>CFBundleIdentifier</key><string>${fixtureBundle}</string><key>CFBundleName</key><string>Skydive Fixture</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
);
await run("swiftc", [
  join(fixtureRoot, "Fixture.swift"),
  "-o",
  join(fixtureApp, "Contents/MacOS/fixture"),
]);
const backgroundMonitor = join(temp, "background-monitor");
const launchApp = join(homedir(), "Applications", `${identifier}.launch.app`);
let launchParent;
if (process.argv.includes("--background-settings")) {
  await run("swiftc", [join(fixtureRoot, "BackgroundMonitor.swift"), "-o", backgroundMonitor]);
  launchParent = await mkdir(join(homedir(), "Applications"), { recursive: true });
  await mkdir(join(launchApp, "Contents/MacOS"), { recursive: true });
  await copyFile(
    join(fixtureApp, "Contents/MacOS/fixture"),
    join(launchApp, "Contents/MacOS/fixture"),
  );
  const plist = await readFile(join(fixtureApp, "Contents/Info.plist"), "utf8");
  await writeFile(
    join(launchApp, "Contents/Info.plist"),
    plist
      .replace(fixtureBundle, launchBundle)
      .replace("</dict>", "<key>CFBundleVersion</key><string>1</string></dict>"),
  );
  await run("/usr/bin/codesign", ["--force", "--sign", "-", launchApp]);
  await run(
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    ["-f", launchApp],
  );
}
const dist = join(temp, "dist");
await mkdir(dist, { recursive: true });
await writeFile(
  join(dist, "index.html"),
  '<meta charset="utf-8"><h1>Skydive 原生验收</h1><p id="status">正在安装插件并验证…</p><label>Public capture field<input id="capture-public"></label><label>Secret capture field<input type="password" value="OWNED_LUMO_SECRET"></label><script src="test.js"></script>',
);
const agent = {
  id: "codex",
  name: "Skydive QA",
  command: process.execPath,
  args: [join(fixtureRoot, "fixtures/peer.mjs")],
  protocol: "codex",
  env: {
    SKYDIVE_QA_SNAPSHOT_SAMPLES: process.env.SKYDIVE_QA_SNAPSHOT_SAMPLES || "40",
    SKYDIVE_QA_COMPAT_BUNDLES: process.env.SKYDIVE_QA_COMPAT_BUNDLES || "[]",
    SKYDIVE_QA_CHROME_BUNDLE: process.env.SKYDIVE_QA_CHROME ? "studio.lumo.qa.skydive-chrome" : "",
    SKYDIVE_QA_BUNDLE: fixtureBundle,
    SKYDIVE_QA_OTHER_BUNDLE: otherBundle,
    SKYDIVE_QA_STATE: state,
    SKYDIVE_QA_ENDPOINT: endpoint,
    SKYDIVE_FIXTURE_PROOF: proof,
    SKYDIVE_QA_CANDIDATE: process.env.SKYDIVE_QA_CANDIDATE || "0",
    SKYDIVE_QA_ACTIVATION_ROUNDS: process.env.SKYDIVE_QA_ACTIVATION_ROUNDS || "12",
  },
};
const workspace = join(temp, "primary-workspace");
const rivalWorkspace = join(temp, "rival-workspace");
await Promise.all([
  mkdir(workspace, { recursive: true }),
  mkdir(rivalWorkspace, { recursive: true }),
]);
const source = `(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const endpoint = ${JSON.stringify(endpoint)};
  const workspace = ${JSON.stringify(workspace)};
  const rivalWorkspace = ${JSON.stringify(rivalWorkspace)};
  const agent = ${JSON.stringify(agent)};
  const post = (route, value) => fetch(endpoint + route, { method: 'POST', body: JSON.stringify(value) });
  const failure = (error) => ({ passed: false, error: String(error.stack || error) });
  try {
    const plugin = await invoke('install_plugin', { directory: ${JSON.stringify(resolve("plugins/skydive"))} });
    plugin.enabled = true;
    const plugins = [plugin];
    ${
      process.env.SKYDIVE_QA_WITH_TOOLS_PLUGIN
        ? `
    const other = await invoke('install_plugin', { directory: ${JSON.stringify(resolve("plugins/figma"))} });
    other.enabled = true;
    plugins.push(other);`
        : ""
    }
    const session = { id: 'qa', name: 'Skydive QA', workspaceId: 'qa', agentId: 'codex', messages: [],
      status: 'idle', permissionMode: 'full', created: Date.now() };
    const snapshot = { version: 1, resources: [], plugins, workspaces: [
      { id: 'qa', name: 'Skydive QA', path: workspace },
      { id: 'rival', name: 'Skydive rival', path: rivalWorkspace },
    ], sessions: [session, { ...session, id: 'rival', name: 'Skydive rival', workspaceId: 'rival' }],
      agents: [agent], roles: [], profiles: [] };
    await invoke('save_state', { snapshot });
    await invoke('run_agent', { request: { runId: 'skydive-native-qa', sessionId: 'qa', cwd: workspace,
      prompt: '验证 Skydive 插件与 Computer Use 对照', agent, permissionMode: 'full' } });
    document.querySelector('#status').textContent = '正在通过真实 MCP 执行对照测试…';
    setInterval(async () => {
      const action = await (await fetch(endpoint + '/host-action')).json();
      if (action.capture) {
        document.querySelector('input[type=password]').style.display = action.capture.password ? '' : 'none';
        document.querySelector('#capture-public').focus();
        await new Promise(requestAnimationFrame);
        await post('/host-capture-ready', { ready: document.activeElement.id === 'capture-public' });
      }
      if (action.rival) {
        // The host reserves each project's working directory independently of desktop input ownership.
        const rivalAgent = { ...agent, env: { ...agent.env, SKYDIVE_QA_RIVAL: '1' } };
        try {
          await invoke('run_agent', { request: { runId: 'skydive-rival-qa', sessionId: 'rival', cwd: rivalWorkspace,
            prompt: '验证电脑输入互斥', agent: rivalAgent, permissionMode: 'full' } });
        } catch (error) {
          await post('/rival-result', failure(error));
        }
      }
    }, 100);
  } catch (error) {
    await post('/result', failure(error));
  }
})();`;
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
let native, fixture, distractor;
try {
  await run(process.execPath, [resolve("plugins/skydive/build.mjs")]);
  if (process.env.SKYDIVE_QA_WITH_TOOLS_PLUGIN)
    await run(process.execPath, [resolve("plugins/figma/build.mjs")]);
  if (!replay)
    await run(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        ...(profile === "debug" ? ["--debug"] : []),
        "--no-bundle",
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop") },
    );
  const binary = replay?.binary || join(output, "lumo-skydive-qa");
  if (!replay) await copyFile(join(targetDirectory, profile, "lumo"), binary);
  // NSWorkspace cannot reliably identify an unbundled executable as an app.
  // Give the isolated host the same bundle identity used by this QA instance.
  const hostApp = join(temp, "Lumo Skydive QA.app");
  const hostBinary = join(hostApp, "Contents/MacOS/lumo");
  await mkdir(join(hostApp, "Contents/MacOS"), { recursive: true });
  await copyFile(binary, hostBinary);
  await writeFile(
    join(hostApp, "Contents/Info.plist"),
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>lumo</string><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleName</key><string>Lumo Skydive QA</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
  );
  await writeFile(
    join(output, "replay.json"),
    JSON.stringify(
      { temp, identifier, endpoint, binary, profile: replay?.profile || profile },
      null,
      2,
    ) + "\n",
  );
  // A replay launches new fixture processes; their callback counters start at zero.
  for (const path of [
    proof,
    proof + ".window.json",
    proof + ".control.json",
    proof + ".control.json.receipt.json",
    control,
    control + ".receipt.json",
  ])
    await rm(path, { force: true });
  fixture = spawn(join(fixtureApp, "Contents/MacOS/fixture"), [], {
    env: {
      ...process.env,
      SKYDIVE_FIXTURE_PROOF: proof,
      SKYDIVE_QA_STATE: state,
      SKYDIVE_FIXTURE_CONTROL: proof + ".control.json",
      SKYDIVE_QA_CANDIDATE: process.env.SKYDIVE_QA_CANDIDATE || "0",
    },
    stdio: "inherit",
  });
  fixture.on("exit", (code, signal) => console.error("FIXTURE_EXIT", code, signal));
  const distractorApp = join(temp, "Skydive Other.app");
  await mkdir(join(distractorApp, "Contents/MacOS"), { recursive: true });
  await copyFile(
    join(fixtureApp, "Contents/MacOS/fixture"),
    join(distractorApp, "Contents/MacOS/fixture"),
  );
  await writeFile(
    join(distractorApp, "Contents/Info.plist"),
    (await readFile(join(fixtureApp, "Contents/Info.plist"), "utf8")).replace(
      fixtureBundle,
      otherBundle,
    ),
  );
  distractor = spawn(join(distractorApp, "Contents/MacOS/fixture"), [], {
    stdio: "inherit",
    env: { ...process.env, SKYDIVE_FIXTURE_CONTROL: control },
  });
  distractor.on("exit", (code, signal) => console.error("OTHER_EXIT", code, signal));
  if (process.env.SKYDIVE_QA_CHROME) {
    chrome = await chromium.launchPersistentContext(join(temp, "chrome-profile"), {
      executablePath: process.env.SKYDIVE_QA_CHROME,
      headless: false,
      args: ["--force-renderer-accessibility", "--no-proxy-server"],
    });
    chromePage = chrome.pages()[0];
    await chromePage.goto(endpoint + "/chrome-fixture");
  }
  native = spawn(hostBinary, [], { stdio: "inherit" });
  let timer;
  const result = await Promise.race([
    done,
    new Promise((_, fail) => {
      timer = setTimeout(() => fail(Error("Native acceptance timeout")), 480000);
    }),
  ]).finally(() => clearTimeout(timer));
  // Release binaries embed their initial Agent environment. Replay options
  // travel through the fixture file so an added browser cannot silently skip.
  if (
    process.env.SKYDIVE_QA_CHROME &&
    !process.argv.includes("--snapshots-only") &&
    !process.argv.includes("--screenshots-only") &&
    !process.argv.includes("--performance-only") &&
    !process.argv.includes("--background-settings") &&
    !process.argv.includes("--capture-scope-only")
  ) {
    try {
      if (!process.argv.includes("--browser-safety-only")) {
        assert(result.chrome?.samples?.length > 0, "Chrome replay did not execute browser samples");
        assert.equal(
          result.chrome?.workflows?.length,
          8,
          "Chrome replay missed DOM-verified workflows",
        );
      }
      if (process.argv.includes("--latest-safety"))
        assert.equal(
          result.browserPasswordScreenshots?.length,
          2,
          "Chrome password checks were skipped",
        );
    } catch (error) {
      result.passed = false;
      result.harnessError = String(error.stack || error);
    }
  }
  result.buildProfile = replay?.profile || profile;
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
  await chrome?.close();
  native?.kill();
  fixture?.kill();
  distractor?.kill();
  if (process.argv.includes("--background-settings")) {
    const executable = join(launchApp, "Contents/MacOS/fixture");
    const pattern = "^" + executable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$";
    await run("/usr/bin/pkill", ["-f", pattern]).catch(() => {});
    await run(
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
      ["-u", launchApp],
    ).catch(() => {});
    await rm(launchApp, { recursive: true, force: true });
    if (launchParent) await rmdir(launchParent).catch(() => {});
  }
  server.close();
  await rm(state, { recursive: true, force: true });
}
