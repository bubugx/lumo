import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, rm, copyFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/team-visual-native");
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-visual-team-")),
  project = join(temp, "project"),
  log = join(temp, "turns.jsonl");
await mkdir(project);
await writeFile(log, "");
const identifier = "studio.lumo.qa.visual-team." + Date.now(),
  qaRoot = join(homedir(), ".lumo/instances", identifier);
let finish, native;
const done = new Promise((r) => (finish = r));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(raw));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
const agent = {
  id: "codex",
  name: "本地视觉链路验收",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/team-peer.mjs")],
  protocol: "codex",
  env: { LUMO_QA_TEAM_PROJECT: project, LUMO_QA_TEAM_LOG: log },
  color: "#777",
};
const source = (await readFile("scripts/fixtures/team-visual-main.tsx", "utf8")).replace(
  "__QA_CONFIG__",
  JSON.stringify({ agent, project, endpoint }),
);
// The alternate entry keeps its own relative import base.
const entry = resolve("scripts/fixtures/team-visual-main.tsx");
let timer;
try {
  await build({
    logLevel: "warn",
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: false },
    plugins: [
      {
        name: "visual-team-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return "import '" + entry + "';";
          if (id === entry) return source;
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
      app: { windows: [{ label: "main", title: "Lumo 视觉协作验收", width: 1200, height: 850 }] },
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
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), join(output, "native-lumo"));
  native = spawn(join(output, "native-lumo"), [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "localhost,127.0.0.1,::1" },
  });
  const report = await Promise.race([
    done,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(() => reject(Error("visual chain native timeout")), 120000)),
    ),
  ]);
  await writeFile(join(output, "host-result.json"), JSON.stringify(report, null, 2));
  assert(report.passed, JSON.stringify(report));
  const browserReport = JSON.parse(await readFile(join(project, "visual-report.json"), "utf8"));
  assert(browserReport.passed && browserReport.actualBrowser);
  for (const file of [
    "visual-design.json",
    "visual-design.svg",
    "visual-index.html",
    "visual-desktop.png",
    "visual-mobile.png",
    "visual-report.json",
    "VISUAL-RUN.md",
  ])
    await copyFile(join(project, file), join(output, file));
  const events = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((s) => JSON.parse(s));
  const turns = events
    .filter((e) => e.kind === "turn")
    .map(({ caseName, task, at }) => ({ caseName, task, at }));
  const workers = turns.filter((t) => ["DESIGN", "CONTRACT", "UI", "VISUAL"].includes(t.task));
  assert.deepEqual(
    workers.map((t) => t.task),
    ["DESIGN", "CONTRACT", "UI", "VISUAL"],
  );
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      { ...report, browserReport, turns, checkedAt: new Date().toISOString() },
      null,
      2,
    ),
  );
  console.log(
    "PASS visual design → intermediate contract → implementation → browser visual review → independent final review → delivery",
  );
} finally {
  clearTimeout(timer);
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
  await rm(qaRoot, { recursive: true, force: true });
}
