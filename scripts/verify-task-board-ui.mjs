// Real Tauri host, SQLite task lifecycle, production TaskInboxPage/Conversation,
// and a controlled stdio agent. No model account or daily workspace is used.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const emptyOnly = process.argv.includes("--empty-only");
const connectionsRun = process.argv.includes("--connections");
const output = resolve(
  connectionsRun
    ? "work/qa/task-connections"
    : emptyOnly
      ? "work/qa/task-board-empty"
      : "work/qa/task-board",
);
const identifier = connectionsRun
  ? "studio.lumo.qa.task-connections"
  : emptyOnly
    ? "studio.lumo.qa.task-board-empty"
    : "studio.lumo.qa.task-board";
const applicationName = connectionsRun
  ? "Lumo Task Connections QA"
  : emptyOnly
    ? "Lumo Task Board Empty QA"
    : "Lumo Task Board QA";
const qaBundle = join(output, applicationName + ".app");
const qaExecutable = join(qaBundle, "Contents/MacOS/lumo");
const instance = join(homedir(), ".lumo/instances", identifier);
const temp = await mkdtemp(join(tmpdir(), "lumo-task-board-"));
const project = join(temp, "project");
await mkdir(project, { recursive: true });
await mkdir(output, { recursive: true });
const log = join(output, "turns.jsonl");
const pending = [];
const receipts = new Map();
let ready = false;
let failure = "";
let native;
const checks = [];
const broker = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  const path = new URL(req.url, "http://local").pathname;
  if (path.startsWith("/capture/")) {
    const name = path.slice(9).replace(/[^a-zA-Z0-9_-]/g, "");
    const state = JSON.parse(body);
    await writeFile(join(output, name + ".dom.html"), state.html || "");
    await writeFile(
      join(output, name + ".layout.json"),
      JSON.stringify({ ...state, html: undefined }, null, 2),
    );
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        skipped: true,
        reason: "DOM evidence saved; native window visual inspection is separate",
      }),
    );
    return;
  }
  if (path === "/bootstrap") {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        agent: {
          id: "codex",
          name: "Codex",
          command: process.execPath,
          args: [resolve("apps/desktop/tests/fixtures/task-board-peer.mjs")],
          protocol: "codex",
          env: { LUMO_QA_BOARD_LOG: log, LUMO_QA_BOARD_PROJECT: project },
          description: "Controlled protocol fixture; no model billing",
          color: "#777777",
        },
        project,
      }),
    );
    return;
  }
  if (path === "/ready") ready = true;
  else if (path === "/error") failure = body;
  else if (path === "/progress") console.log("PROGRESS", body);
  else if (path === "/poll") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(pending.splice(0)));
    return;
  } else if (path.startsWith("/reply/")) {
    const id = path.slice(7);
    const done = receipts.get(id);
    if (done) {
      receipts.delete(id);
      done(JSON.parse(body));
    }
  }
  res.end("ok");
});
await new Promise((done) => broker.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${broker.address().port}`;
const until = async (fn, label, timeout = 45000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (failure) throw Error(failure);
    const value = await fn();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw Error("等待超时：" + label);
};
const rpc = (kind, args = {}, timeout = 90000) =>
  new Promise((done, reject) => {
    const id = randomUUID();
    pending.push({ id, kind, args });
    const timer = setTimeout(() => {
      receipts.delete(id);
      reject(Error("Task board QA RPC timeout: " + kind));
    }, timeout);
    receipts.set(id, (value) => {
      clearTimeout(timer);
      if (value.error) reject(Error(value.error));
      else done(value.result);
    });
  });
const launch = () => {
  const child = spawn(qaExecutable, [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  child.on("exit", (code) => {
    if (code && !ready) failure = "Task board native host exited: " + code;
  });
  return child;
};
const stop = async () => {
  const child = native;
  native = undefined;
  if (!child || child.exitCode !== null) return;
  await new Promise((done) => {
    child.once("exit", done);
    child.kill();
  });
};
const pass = (name, details) => {
  checks.push({ name, ...(details || {}) });
  console.log("PASS", name);
};

try {
  if (!process.argv.includes("--skip-build")) {
    await rm(instance, { recursive: true, force: true });
    await writeFile(log, "");
    await build({
      root: resolve("apps/desktop"),
      configFile: resolve("apps/desktop/vite.config.ts"),
      define: { __TASK_BOARD_QA_ENDPOINT__: JSON.stringify(endpoint) },
      build: { outDir: join(output, "desktop"), emptyOutDir: true, reportCompressedSize: false },
      plugins: [
        {
          name: "task-board-native-qa",
          enforce: "pre",
          transform(code, id) {
            if (id === resolve("apps/desktop/src/main.tsx"))
              return `import ${JSON.stringify(resolve("scripts/fixtures/task-board-main.tsx"))};`;
          },
        },
      ],
    });
    const config = join(output, "tauri.qa.json");
    await writeFile(
      config,
      JSON.stringify(
        {
          identifier,
          build: { beforeBuildCommand: "", frontendDist: join(output, "desktop") },
          bundle: { active: false, createUpdaterArtifacts: false },
          app: {
            windows: [
              {
                label: "main",
                title: emptyOnly ? "Lumo 任务空状态验收" : "Lumo 任务看板隔离验收",
                width: 1440,
                height: 940,
                minWidth: 1050,
                minHeight: 700,
                backgroundThrottling: "disabled",
              },
            ],
          },
        },
        null,
        2,
      ),
    );
    if (process.argv.includes("--prepare-only")) {
      console.log("Prepared real task board QA frontend and native config:", config);
      console.log(
        "Run this script without --prepare-only to build and execute the isolated native checks.",
      );
    } else {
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
        child.on("exit", (code) =>
          code === 0 ? done() : reject(Error("Native build failed: " + code)),
        );
      });
      await copyFile(
        resolve("apps/desktop/src-tauri/target/debug/lumo"),
        join(output, "native-lumo"),
      );
      await mkdir(join(qaBundle, "Contents/MacOS"), { recursive: true });
      await copyFile(join(output, "native-lumo"), qaExecutable);
      await writeFile(
        join(qaBundle, "Contents/Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleName</key><string>${applicationName}</string><key>CFBundleDisplayName</key><string>${applicationName}</string><key>CFBundleExecutable</key><string>lumo</string><key>CFBundlePackageType</key><string>APPL</string><key>NSHighResolutionCapable</key><true/></dict></plist>`,
      );
    }
  } else {
    throw Error(
      "--skip-build is unsupported: the embedded QA broker endpoint must match this run. Use the normal command to reuse Cargo's incremental cache safely.",
    );
  }
  if (!process.argv.includes("--prepare-only")) {
    native = launch();
    await until(() => ready, "isolated native host", 90000);
    if (emptyOnly) {
      pass("五列空状态、动态空状态、阶段新增与筛选恢复", await rpc("emptyState"));
    } else {
      const seed = await rpc("seed");
      pass("真实SQLite创建提案、受控stdio执行完成，准备五列任务", seed);
      pass("49px header、仅真实已发起项目分组、272px列与横向滚动", await rpc("layout"));
      pass(
        "模型选择、彩色徽标、统一可调宽度、会话缓存、Markdown 与流程图、弹窗位置",
        await rpc("regressions"),
      );
      pass("五列新增按阶段落库；手动交付登记不伪造执行", await rpc("creation"));
      const ordering = await rpc("drag");
      pass("合法拖拽启动真实执行，禁止伪造审核，列内排序写入SQLite", ordering);
      pass("真实Conversation在任务页审批、回答、补充要求且保持原会话", await rpc("conversation"));
      pass("同任务审核退回、原会话再执行、通过完成并保留审核记录", await rpc("review"));
      pass(
        "原生插件成果在任务页读取准确会话与文档，返回输入框不丢草稿",
        await rpc("pluginDelivery"),
      );
      const connected = await rpc("connections");
      const resourceTurn = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .find((entry) => entry.kind === "turn" && entry.prompt.includes(connected.resourceRun));
      assert(
        resourceTurn?.prompt.includes("任务关联资源") &&
          resourceTurn.prompt.includes(connected.resource) &&
          resourceTurn.prompt.includes(connected.longResource),
        "Attached resource references did not reach actual executor request",
      );
      pass("会话与消息创建任务、焦点恢复、资源挂载与真实执行、原会话续跑", connected);
      const deletion = await rpc("delete");
      const deletionLog = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const deletedRun = "inbox-run-" + deletion.stoppedSession.slice("inbox-thread-".length);
      const deletedProcess = deletionLog.findLast(
        (entry) =>
          entry.kind === "turn" && entry.mode === "HOLD" && entry.prompt.includes(deletedRun),
      );
      assert(deletedProcess, "Bulk deletion must cover an executor that actually started");
      await until(
        () => {
          try {
            process.kill(deletedProcess.pid, 0);
            return false;
          } catch (error) {
            if (error.code === "ESRCH") return true;
            throw error;
          }
        },
        "executor process exited before deleting task",
        5000,
      );
      pass("永久批删真正移除记录，取消确认保留任务", {
        ...deletion,
        stoppedProcessId: deletedProcess.pid,
        processExited: true,
      });
      pass("接入与测试四标签、草稿与键盘切换保持可用", await rpc("integration"));
      pass(
        "Cursor、CodeBuddy 目标连续执行与循环间隔由宿主接续",
        await rpc("continuous", {
          command: process.execPath,
          peer: resolve("apps/desktop/tests/fixtures/continuous-acp-peer.mjs"),
          log: join(output, "continuous.jsonl"),
        }),
      );
      const beforeRestart = await rpc("snapshot");
      const turnsBefore = (await readFile(log, "utf8"))
        .split("\n")
        .filter((line) => line.includes('"kind":"turn"')).length;
      await stop();
      ready = false;
      native = launch();
      await until(() => ready, "native restart", 90000);
      const persisted = await rpc("persistence", beforeRestart);
      const turnsAfter = (await readFile(log, "utf8"))
        .split("\n")
        .filter((line) => line.includes('"kind":"turn"')).length;
      assert.equal(turnsAfter, turnsBefore, "Restart must not execute another agent turn");
      pass("重启保留任务状态、排序、审核记录与删除结果，不重复执行", persisted);
      const fixtureLog = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      assert(
        fixtureLog.some(
          (entry) => entry.kind === "approval" && entry.result?.decision === "accept",
        ),
      );
      assert(fixtureLog.some((entry) => entry.kind === "question"));
      assert(fixtureLog.some((entry) => entry.kind === "turn" && entry.mode === "HOLD"));
      assert(
        fixtureLog.some(
          (entry) =>
            entry.kind === "turn" && entry.prompt.replace(/\\+_/g, "_").includes("BOARD_RELEASE"),
        ),
      );
      assert.match(
        await readFile(join(project, "approval-evidence.txt"), "utf8"),
        /approved in task board/,
      );
    }
    const result = {
      passed: true,
      identifier,
      instance,
      project,
      checks,
      checkedAt: new Date().toISOString(),
    };
    await writeFile(join(output, "result.json"), JSON.stringify(result, null, 2));
    await rm(join(output, "failure.json"), { force: true });
    console.log("PASS task board native integration", result);
    if (process.argv.includes("--keep-open")) {
      console.log("Native QA remains open for inspection. Press Ctrl+C to close it.");
      await new Promise((done) => process.once("SIGINT", done));
    }
  }
} catch (error) {
  const result = {
    passed: false,
    error: error.stack || String(error),
    checks,
    identifier,
    instance,
    project,
  };
  await writeFile(join(output, "failure.json"), JSON.stringify(result, null, 2));
  console.error(result);
  process.exitCode = 1;
  if (native && process.argv.includes("--keep-open")) {
    console.log("Failed QA remains open for inspection. Press Ctrl+C to close it.");
    await new Promise((done) => process.once("SIGINT", done));
  }
} finally {
  await stop();
  for (const [, done] of receipts) done({ error: "Native QA stopped" });
  await new Promise((done) => broker.close(done));
}
