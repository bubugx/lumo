// Isolated real Tauri host acceptance for editable logical projects.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, copyFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { build } from "vite";

const execute = promisify(execFile);
const output = resolve(process.env.LUMO_PROJECTS_QA_OUTPUT || "work/qa/projects");
await mkdir(output, { recursive: true });
const scratch = process.env.LUMO_QA_TEMP_ROOT || tmpdir();
await mkdir(scratch, { recursive: true });
const temp = await realpath(await mkdtemp(join(scratch, "projects-native-")));
const frontend = join(temp, "frontend");
const identifier = "studio.lumo.qa.projects." + Date.now();
const web = join(temp, "web");
const api = join(temp, "api");
const extra = [];
for (let index = 0; index < 11; index++) {
  const directory = join(temp, "extra-" + index);
  await mkdir(directory);
  extra.push(directory);
}
for (const directory of [web, api]) {
  await mkdir(directory);
  await writeFile(join(directory, "seed.txt"), directory === web ? "WEB_SEED" : "API_SEED");
  await execute("git", ["init", "-q", directory]);
  await execute("git", ["-C", directory, "add", "."]);
  await execute("git", [
    "-C",
    directory,
    "-c",
    "user.name=Lumo QA",
    "-c",
    "user.email=qa@local.invalid",
    "commit",
    "-qm",
    "baseline",
  ]);
}
const log = join(temp, "peer.jsonl");
await writeFile(log, "");
let native;
let recording;
const recorder = join(temp, "window-recorder");
let finish;
const result = new Promise((done) => {
  finish = done;
});
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", "application/json");
  try {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body || "{}");
    if (req.url === "/result") {
      finish(data);
    } else if (req.url === "/activate") {
      await execute(
        "swift",
        [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--activate"],
        { timeout: 20000 },
      );
    } else if (req.url === "/record/start") {
      assert(!recording);
      recording = spawn(recorder, [String(native.pid), join(output, "project-import.mov")], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      const current = recording;
      await new Promise((done, reject) => {
        const timeout = setTimeout(() => reject(Error("Window recorder did not start")), 15000);
        let text = "";
        current.stdout.on("data", (chunk) => {
          text += chunk;
          if (text.includes("READY")) {
            clearTimeout(timeout);
            done();
          }
        });
        current.once("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        current.once("exit", (code) => {
          clearTimeout(timeout);
          if (code) reject(Error("Window recorder exited: " + code));
        });
      });
    } else if (req.url === "/record/stop") {
      const current = recording;
      assert(current);
      recording = undefined;
      const stopped = new Promise((done, reject) =>
        current.once("exit", (code) =>
          code === 0 ? done() : reject(Error("Window recording failed: " + code)),
        ),
      );
      current.stdin.end("stop\n");
      await stopped;
    } else if (req.url === "/pick") {
      assert(data.path.startsWith(temp + "/"));
      await execute(
        "swift",
        [
          resolve("scripts/fixtures/task-board-input.swift"),
          String(native.pid),
          "--choose-file",
          data.path,
        ],
        { timeout: 20000 },
      );
    } else if (req.url === "/drop") {
      assert(data.paths.every((path) => path.startsWith(temp + "/")));
      await execute(
        "swift",
        [
          resolve("scripts/fixtures/project-file-drop.swift"),
          String(data.x),
          String(data.y),
          "0.8",
          ...data.paths,
        ],
        { timeout: 30000 },
      );
    } else if (req.url === "/capture") {
      assert(/^[a-z0-9-]+$/.test(data.name));
      let captureError;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const { stdout } = await execute(
            "swift",
            [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--window"],
            { timeout: 20000 },
          );
          assert(/^\d+$/.test(stdout.trim()), "Native QA window not found");
          await execute(
            "screencapture",
            ["-x", "-o", "-l", stdout.trim(), join(output, data.name + ".png")],
            { timeout: 10000 },
          );
          captureError = undefined;
          break;
        } catch (error) {
          captureError = error;
          await new Promise((done) => setTimeout(done, 250));
        }
      }
      if (captureError) throw captureError;
      await writeFile(join(output, data.name + ".dom.html"), data.html);
    } else throw Error("Unknown QA request");
    res.end("{}");
  } catch (error) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(error) }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
try {
  await execute(
    "swiftc",
    ["-parse-as-library", resolve("scripts/fixtures/task-window-record.swift"), "-o", recorder],
    { timeout: 60000 },
  );
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: frontend, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "project-native-acceptance",
        enforce: "pre",
        transform(_code, id) {
          if (id === resolve("apps/desktop/src/main.tsx"))
            return `import ${JSON.stringify(resolve("scripts/fixtures/projects-main.tsx"))};`;
        },
      },
    ],
    define: {
      __PROJECTS_QA__: JSON.stringify({
        endpoint: "http://127.0.0.1:" + server.address().port,
        web,
        api,
        extra,
        agent: {
          id: "codex",
          name: "项目验收执行器",
          command: process.execPath,
          args: [resolve("apps/desktop/tests/fixtures/projects-peer.mjs")],
          protocol: "codex",
          env: { LUMO_PROJECTS_QA_LOG: log },
          color: "#747474",
          description: "受控协议执行器",
        },
      }),
    },
    logLevel: "warn",
  });
  const config = join(temp, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: frontend },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo 项目验收",
            width: 1440,
            height: 940,
            minWidth: 1050,
            minHeight: 700,
          },
        ],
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
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? done() : reject(Error("Native build failed: " + code)),
    );
  });
  const bundle = join(temp, "Lumo Projects QA.app");
  const executable = join(bundle, "Contents/MacOS/lumo");
  await mkdir(join(bundle, "Contents/MacOS"), { recursive: true });
  await copyFile(resolve("apps/desktop/src-tauri/target/debug/lumo"), executable);
  await writeFile(
    join(bundle, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleName</key><string>Lumo Projects QA</string><key>CFBundleExecutable</key><string>lumo</string><key>CFBundlePackageType</key><string>APPL</string><key>NSHighResolutionCapable</key><true/></dict></plist>`,
  );
  native = spawn(executable, [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let timeout;
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error("Project native acceptance timed out")), 240000);
    }),
  ]).finally(() => clearTimeout(timeout));
  const events = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  await writeFile(
    join(output, "native-result.json"),
    JSON.stringify({ ...report, identifier }, null, 2),
  );
  await writeFile(join(output, "execution-evidence.json"), JSON.stringify(events, null, 2));
  assert(report.passed, JSON.stringify(report));
  for (const directory of [web, api])
    assert(
      (await readFile(join(directory, "project-proof.txt"), "utf8")).includes("PROJECTS_NATIVE_OK"),
    );
  assert(
    events.filter((event) => event.kind === "turn" && event.inspected.length === 2).length >= 3,
    "Ordinary conversation, task and rework must all use two real directories",
  );
  assert(
    events
      .filter((event) => event.kind === "turn")
      .every((event) => event.output.startsWith(report.homePath)),
    "Output left the stable project home",
  );
  console.log(JSON.stringify({ passed: true, checks: report.checks.length, output }));
} finally {
  recording?.stdin.end("stop\n");
  native?.kill("SIGTERM");
  server.close();
}
