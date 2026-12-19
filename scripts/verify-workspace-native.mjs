// Real workbench, Tauri services, disk and process restarts. All QA state is synthetic.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { build as esbuild } from "./lib/build-frontend.mjs";
import { historySessions } from "./fixtures/history-shape.mjs";
import { historyMessages } from "./lib/history-messages.mjs";
import { exerciseWorkspace } from "./fixtures/workspace-ui.mjs";

const release = process.env.LUMO_STARTUP_RELEASE === "1";
const rounds = Number(process.env.LUMO_WORKSPACE_ROUNDS || 3);
const cycles = Number(process.env.LUMO_WORKSPACE_CYCLES || 3);
assert(Number.isSafeInteger(rounds) && rounds >= 2 && rounds <= 100);
assert(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 100);
const count = process.env.LUMO_STORAGE_QA_LIGHT === "1" ? 6 : 64;
const output = resolve(process.env.LUMO_WORKSPACE_QA_OUTPUT || "work/qa/workspace");
const target = resolve(process.env.CARGO_TARGET_DIR || "apps/desktop/src-tauri/target");
const identifier = "studio.lumo.qa.workspace-" + randomUUID();
const data = join(homedir(), ".lumo/instances", identifier);
const file = join(data, "workspace.json");
const tmp = await mkdtemp(join(process.env.LUMO_QA_TEMP || tmpdir(), "workspace-ui-"));
const dist = join(tmp, "dist");
const result = {
  engine: "Production workbench + Tauri WKWebView, isolated synthetic history",
  release,
  cycles,
  samples: [],
};
let round = 0,
  finish;

async function seed() {
  const bundle = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      contents: "export {initial} from './apps/desktop/src/lib/hub-defaults'",
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  const { initial } = await import(
    "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64")
  );
  const sessions = historySessions(count);
  for (const s of sessions) {
    for (const m of s.messages) {
      for (const block of m.blocks) {
        if (block.type === "tool") block.text = block.text.replace("synthetic command", block.id);
      }
    }
  }
  sessions.at(-1).messages.at(-1).blocks.at(-1).text += " orchidwitness901";
  sessions.unshift({
    ...sessions[0],
    id: "scroll",
    name: "滚动验收 0",
    messages: Array.from({ length: 240 }, (_, i) => ({
      id: "scroll-" + i,
      role: i % 2 ? "assistant" : "user",
      name: i % 2 ? "Agent" : "用户",
      status: "completed",
      time: i + 1,
      blocks: [
        {
          id: "text-" + i,
          type: "text",
          text:
            "历史消息 " +
            i +
            "\n\n" +
            "用于验收长会话切换、快速滚动与重新启动后历史记录的完整性。\n\n".repeat(7),
        },
      ],
    })),
  });
  const raw = Buffer.from(JSON.stringify({ ...initial, sessions, activeSession: "scroll" }));
  await writeFile(file, raw, { flag: "wx", mode: 0o600 });
  result.v1Bytes = raw.length;
  result.sessions = sessions.length;
  result.messages = sessions.reduce((n, s) => n + s.messages.length, 0);
  return { sessions: JSON.parse(raw).sessions, raw };
}

async function verifyDisk({ sessions, raw }) {
  const index = await readFile(file);
  const disk = JSON.parse(index);
  assert.equal(disk.version, 2);
  assert.equal(disk.sessions.length, sessions.length);
  assert.equal(disk.sessions.find((s) => s.id === "scroll").name, "滚动验收 " + (round + 1));
  let verified = 0;
  for (const expected of sessions) {
    const saved = disk.sessions.find((s) => s.id === expected.id);
    assert.equal(saved.messages.length, expected.messages.length);
    for (const [i, message] of Array.from(historyMessages(data, saved.messages)).entries()) {
      const original = expected.messages[i];
      assert.equal(message.id, original.id);
      assert.equal(message.role, original.role);
      assert.deepEqual(message.blocks, original.blocks);
      verified++;
    }
  }
  assert.equal(verified, result.messages);
  const backup = await readFile(join(data, "workspace.before-history-v2.json"));
  assert(backup.equals(raw), "initial v1 backup mismatch");
  return {
    verified,
    backupBytes: backup.length,
    indexBytes: index.length,
    dbBytes: (await stat(join(data, "workspace-history.sqlite"))).size,
  };
}

const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const part of req) body += part;
  try {
    if (req.url === "/round") return res.end(JSON.stringify({ round, count, cycles }));
    if (req.url === "/done") finish(JSON.parse(body));
    if (req.url === "/saved") {
      // Do not poll and parse the old 100 MB snapshot while the first save is running.
      const start = Date.now();
      while (true) {
        if ((await stat(file)).size < result.v1Bytes / 2) {
          const value = JSON.parse(await readFile(file, "utf8"));
          if (
            value.version === 2 &&
            value.sessions.some((s) => s.id === "scroll" && s.name === "滚动验收 " + (round + 1))
          )
            break;
        }
        if (Date.now() - start > 90000) throw Error("workspace save was not published");
        await wait(60);
      }
    }
    res.end("{}");
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
});

async function build(cli, args) {
  const command = spawn(process.execPath, [...args], {
    cwd: resolve("apps/desktop"),
    stdio: "inherit",
    env: {
      ...process.env,
      CARGO_TARGET_DIR: target,
      CARGO_PROFILE_DEV_DEBUG: "0",
      CARGO_INCREMENTAL: "0",
    },
  });
  const [code] = await once(command, "exit");
  assert.equal(code, 0, cli + " build failed");
}
async function compile(endpoint) {
  // Let Vite release its module graph before starting Lumo or sampling its UI.
  await build("Vite", [
    "--input-type=module",
    "-e",
    `
    import {build} from "vite";
    import {resolve} from "node:path";
    await build({logLevel:"error",build:{outDir:${JSON.stringify(dist)},emptyOutDir:true,reportCompressedSize:false},plugins:[
      {name:"workspace-residency-probe", enforce:"pre",transform(source,id){
        if(id===resolve("src/lib/store.ts"))return source+"\\nwindow.__pendingMessages = () => useHub.getState().sessions.reduce((n,s)=>n+s.messages.filter(m=>Object.getOwnPropertyDescriptor(m,'blocks')?.get).length,0);";
      }}
    ]});
  `,
  ]);
  const path = join(dist, "index.html");
  const html = await readFile(path, "utf8");
  await writeFile(path, html.replace("</head>", '<script src="/exercise.js"></script></head>'));
  await writeFile(
    join(dist, "exercise.js"),
    "(" + exerciseWorkspace.toString() + ")(" + JSON.stringify(endpoint) + ");",
  );
  const config = join(tmp, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: dist },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            backgroundThrottling: "disabled",
            title: "Lumo Workspace QA",
            width: 1280,
            height: 880,
          },
        ],
      },
    }),
  );
  await build("Tauri", [
    resolve("node_modules/@tauri-apps/cli/tauri.js"),
    "build",
    ...(release ? [] : ["--debug"]),
    "--no-bundle",
    "--config",
    config,
  ]);
}

async function launch() {
  const report = new Promise((resolve) => {
    finish = resolve;
  });
  const start = Date.now();
  const child = spawn(
    join(target, release ? "release" : "debug", process.platform === "win32" ? "lumo.exe" : "lumo"),
    [],
    { stdio: "inherit" },
  );
  const exit = once(child, "exit");
  let timer;
  try {
    const row = await Promise.race([
      report,
      exit.then(([code]) => {
        throw Error("early Lumo exit " + code);
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("Lumo UI timeout")), 210000 + cycles * 5000);
      }),
    ]);
    result.samples.push(row);
    assert(row.passed, JSON.stringify(row).slice(-1000));
    row.launchToReadyMs = row.timeOrigin + row.readyMs - start;
    row.launchToContentMs = row.timeOrigin + row.firstContentMs - start;
  } finally {
    clearTimeout(timer);
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      const kill = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await exit;
      } finally {
        clearTimeout(kill);
      }
    }
  }
}

try {
  await mkdir(output, { recursive: true });
  await mkdir(data, { recursive: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  await compile("http://127.0.0.1:" + server.address().port);
  const original = await seed();
  for (; round < rounds; round++) {
    await launch();
    const row = result.samples.at(-1);
    row.disk = await verifyDisk(original);
    console.log(
      "WORKSPACE_UI",
      JSON.stringify({ ...row, scroll: row.scroll.length, phases: undefined }),
    );
  }
  result.passed = true;
} catch (error) {
  result.error = String(error);
  throw error;
} finally {
  server.close();
  await rm(tmp, { recursive: true, force: true });
  await rm(data, { recursive: true, force: true });
  await writeFile(join(output, "workspace-ui.json"), JSON.stringify(result, null, 2));
}
