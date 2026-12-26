// Real Tauri host, SQLite task lifecycle, production TaskInboxPage/Conversation,
// and a controlled stdio agent. No model account or daily workspace is used.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execute = promisify(execFile);

const fileActionsRun = process.argv.includes("--file-actions");
const automationRun = process.argv.includes("--automation");
const dispatchRecoveryOnly = automationRun && process.argv.includes("--dispatch-recovery-only");
const columnsDragOnly = process.argv.includes("--columns-drag-only");
const columnsOnly = process.argv.includes("--columns-only") || columnsDragOnly;
const workspacesOnly = process.argv.includes("--workspaces-only");
const showcaseOnly = process.argv.includes("--showcase-only");
const emptyOnly = process.argv.includes("--empty-only");
const sessionLinksRun = process.argv.includes("--session-links");
const connectionsRun = process.argv.includes("--connections") || sessionLinksRun;
const statusSyncRun = process.argv.includes("--status-sync");
const taskFixesRun = process.argv.includes("--task-fixes");
const editingRun = process.argv.includes("--editing") || taskFixesRun;
const refinementsRun = process.argv.includes("--refinements");
const formsRun = process.argv.includes("--forms");
const composerRun =
  process.argv.includes("--composer") || refinementsRun || formsRun || fileActionsRun;
const summaryRun = process.argv.includes("--summary");
const output = resolve(
  process.env.LUMO_TASK_BOARD_QA_OUTPUT ||
    (automationRun
      ? "work/qa/task-automation"
      : summaryRun
        ? "work/qa/task-summary"
        : composerRun
          ? "work/qa/task-composer"
          : editingRun
            ? "work/qa/task-editing"
            : statusSyncRun
              ? "work/qa/task-status-sync"
              : connectionsRun
                ? "work/qa/task-connections"
                : emptyOnly
                  ? "work/qa/task-board-empty"
                  : "work/qa/task-board"),
);
const buildRoot = resolve(process.env.LUMO_QA_BUILD_ROOT || output);
const identifier = columnsOnly
  ? "studio.lumo.qa.task-columns." + Date.now()
  : fileActionsRun
    ? "studio.lumo.qa.task-file-actions"
    : automationRun
      ? `studio.lumo.qa.task-${dispatchRecoveryOnly ? "dispatch-recovery" : "automation"}`
      : summaryRun
        ? "studio.lumo.qa.task-summary"
        : composerRun
          ? "studio.lumo.qa.task-composer"
          : editingRun
            ? "studio.lumo.qa.task-editing"
            : statusSyncRun
              ? "studio.lumo.qa.task-status-sync"
              : connectionsRun
                ? "studio.lumo.qa.task-connections"
                : emptyOnly
                  ? "studio.lumo.qa.task-board-empty"
                  : "studio.lumo.qa.task-board";
const applicationName = fileActionsRun
  ? "Lumo Task Files QA"
  : automationRun
    ? "Lumo Task Automation QA"
    : summaryRun
      ? "Lumo Task Summary QA"
      : composerRun
        ? "Lumo Task Composer QA"
        : editingRun
          ? "Lumo Task Editing QA"
          : statusSyncRun
            ? "Lumo Task Status Sync QA"
            : connectionsRun
              ? "Lumo Task Connections QA"
              : emptyOnly
                ? "Lumo Task Board Empty QA"
                : "Lumo Task Board QA";
const qaBundle = join(buildRoot, applicationName + ".app");
const qaExecutable = join(qaBundle, "Contents/MacOS/lumo");
const instance = join(homedir(), ".lumo/instances", identifier);
const scratchRoot = process.env.LUMO_QA_TEMP_ROOT || tmpdir();
await mkdir(scratchRoot, { recursive: true });
const temp = await mkdtemp(join(scratchRoot, "lumo-task-board-"));
const project = join(await realpath(temp), "project");
const otherProject = join(await realpath(temp), "另一个普通项目 with spaces");
const otherGit = join(await realpath(temp), "another git project");
if (fileActionsRun) {
  await mkdir(otherProject, { recursive: true });
  await writeFile(join(otherProject, "original.txt"), "USER_ORIGINAL");
  await mkdir(otherGit, { recursive: true });
  await execute("git", ["init", "-q", otherGit]);
  await writeFile(join(otherGit, ".gitignore"), ".lumo/\n");
  await writeFile(join(otherGit, "baseline.txt"), "SECOND_PROJECT_BASELINE");
  await execute("git", ["-C", otherGit, "add", "."]);
  await execute("git", [
    "-C",
    otherGit,
    "-c",
    "user.name=Lumo QA",
    "-c",
    "user.email=qa@local.invalid",
    "commit",
    "-qm",
    "baseline",
  ]);
}
const customWorkspace = join(await realpath(temp), "用户指定 workspace");
const customProjectWorkspace = join(await realpath(temp), "selected project worktree");
if (workspacesOnly) {
  await mkdir(customWorkspace, { recursive: true });
  await writeFile(join(customWorkspace, "existing.txt"), "USER_OWNED_ORIGINAL");
}
await mkdir(project, { recursive: true });
await execute("git", ["init", "-q", project]);
await writeFile(join(project, ".gitignore"), ".lumo/\n");
await writeFile(join(project, "baseline.txt"), "original project baseline\n");
await execute("git", ["-C", project, "add", "."]);
await execute("git", [
  "-C",
  project,
  "-c",
  "user.name=Lumo QA",
  "-c",
  "user.email=qa@local.invalid",
  "commit",
  "-qm",
  "QA baseline",
]);
if (composerRun) {
  await mkdir(join(project, ".lumo/skills/task-composer-skill"), { recursive: true });
  await mkdir(join(project, ".lumo/mcp"), { recursive: true });
  await writeFile(
    join(project, ".lumo/skills/task-composer-skill/SKILL.md"),
    "---\nname: task-composer-skill\ndescription: Task supplementary input acceptance\n---\nTASK_COMPOSER_SKILL_CONTENT\n",
  );
  await writeFile(
    join(project, ".lumo/mcp/task-composer-mcp.json"),
    JSON.stringify({
      mcpServers: {
        "task-composer-qa": {
          command: process.execPath,
          args: [resolve("apps/desktop/tests/fixtures/mcp-inventory-peer.mjs")],
        },
      },
    }),
  );
  await writeFile(join(project, "task-file.txt"), "TASK_COMPOSER_FILE_CONTENT");
}
await mkdir(output, { recursive: true });
await mkdir(buildRoot, { recursive: true });
const log = join(output, "turns.jsonl");
const pending = [];
const receipts = new Map();
let ready = false;
let failure = "";
let native;
let recording;
const checks = [];
const broker = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  const path = new URL(req.url, "http://local").pathname;
  if (path === "/record/start" && native) {
    assert(!recording, "A QA recording is already active");
    const name = JSON.parse(body).name.replace(/[^a-zA-Z0-9_-]/g, "");
    const movie = join(output, name + ".mov");
    await rm(movie, { force: true });
    await rm(movie, { force: true });
    recording = spawn(join(buildRoot, "window-recorder"), [String(native.pid), movie], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const capture = recording;
    await new Promise((done, reject) => {
      let text = "";
      capture.stdout.on("data", (data) => {
        text += data;
        if (text.includes("READY")) done();
      });
      capture.stderr.on("data", (data) => {
        text += data;
      });
      capture.once("exit", (code) => reject(Error("Window recorder exited: " + code + " " + text)));
      capture.once("error", reject);
    });
    recording.on("error", (error) => {
      failure = String(error);
    });
    res.end("ok");
    return;
  }
  if (path === "/record/stop" && recording) {
    const current = recording;
    recording = undefined;
    const code = await new Promise((done) => {
      current.once("exit", done);
      current.stdin.end("stop\n");
    });
    if (code !== 0) {
      res.statusCode = 500;
      res.end("Window recording failed: " + code);
    } else res.end("ok");
    return;
  }
  if (path === "/role-selection-started" && automationRun) {
    const { title } = JSON.parse(body);
    const entries = (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify(
        entries.some((entry) => entry.kind === "role-selection" && entry.task === title),
      ),
    );
    return;
  }
  if (path === "/activate" && native) {
    try {
      await execute(
        "swift",
        [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--activate"],
        { timeout: 20000 },
      );
      res.end("ok");
    } catch (error) {
      res.statusCode = 500;
      res.end(String(error));
    }
    return;
  }
  if ((editingRun || composerRun || summaryRun || automationRun) && path === "/inspect") {
    try {
      const request = JSON.parse(body);
      const result = await rpc(request.kind, request.args || {});
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result }));
    } catch (error) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: String(error) }));
    }
    return;
  }
  if (path.startsWith("/capture/")) {
    const name = path.slice(9).replace(/[^a-zA-Z0-9_-]/g, "");
    const state = JSON.parse(body);
    await writeFile(join(output, name + ".dom.html"), state.html || "");
    await writeFile(
      join(output, name + ".layout.json"),
      JSON.stringify({ ...state, html: undefined }, null, 2),
    );
    if ((editingRun || composerRun || summaryRun || automationRun || sessionLinksRun) && native) {
      try {
        const { stdout } = await execute(
          "swift",
          [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--window"],
          { timeout: 20000 },
        );
        const id = stdout.trim();
        assert(/^\d+$/.test(id), "Isolated QA window not found");
        const path = join(output, name + ".png");
        await execute("screencapture", ["-x", "-o", "-l", id, path], { timeout: 10000 });
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ path }));
        return;
      } catch (error) {
        console.log("Native screenshot unavailable:", String(error));
      }
    }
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
        automation: automationRun,
        agent: {
          id: "codex",
          name: "Codex",
          command: process.execPath,
          args: [
            resolve(
              automationRun
                ? "apps/desktop/tests/fixtures/task-automation-peer.mjs"
                : "apps/desktop/tests/fixtures/task-board-peer.mjs",
            ),
          ],
          protocol: "codex",
          env: {
            LUMO_QA_BOARD_LOG: log,
            LUMO_QA_BOARD_PROJECT: project,
            ...(summaryRun ? { LUMO_QA_SLOW_SUMMARIES: "1" } : {}),
          },
          description: "Controlled protocol fixture; no model billing",
          color: "#777777",
        },
        project,
        otherProject,
        otherGit,
        fileActionsRun,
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
    if (taskFixesRun) {
      const skill = join(instance, "skills/task-fixes-shared");
      await mkdir(skill, { recursive: true });
      await writeFile(
        join(skill, "SKILL.md"),
        "---\nname: task-fixes-shared\ndescription: Shared resource execution acceptance\n---\nTASK_FIXES_SHARED_SKILL\n",
      );
    }
    await writeFile(log, "");
    await build({
      root: resolve("apps/desktop"),
      configFile: resolve("apps/desktop/vite.config.ts"),
      define: { __TASK_BOARD_QA_ENDPOINT__: JSON.stringify(endpoint) },
      build: { outDir: join(buildRoot, "desktop"), emptyOutDir: true, reportCompressedSize: false },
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
    const config = join(buildRoot, "tauri.qa.json");
    await writeFile(
      config,
      JSON.stringify(
        {
          identifier,
          build: { beforeBuildCommand: "", frontendDist: join(buildRoot, "desktop") },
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
        join(buildRoot, "native-lumo"),
      );
      await mkdir(join(qaBundle, "Contents/MacOS"), { recursive: true });
      await copyFile(join(buildRoot, "native-lumo"), qaExecutable);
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
    if (columnsOnly)
      await execute(
        "swift",
        [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--activate"],
        { timeout: 30000 },
      );
    if (fileActionsRun) {
      const { runTaskFileActionsQA } = await import("./lib/verify-task-file-actions.mjs");
      await runTaskFileActionsQA({
        rpc,
        execute,
        native,
        pass,
        output,
        buildRoot,
        endpoint,
        project,
        otherProject,
        otherGit,
        log,
      });
    } else if (taskFixesRun) {
      await execute(
        "swiftc",
        [
          "-parse-as-library",
          resolve("scripts/fixtures/task-window-record.swift"),
          "-o",
          join(buildRoot, "window-recorder"),
        ],
        { timeout: 60000 },
      );
      pass("准备可引用的共享 Skill 与待执行任务", await rpc("taskFixesPrepare"));
      for (const scenario of ["ready-running", "unavailable-running", "missing-ready"]) {
        const drag = await rpc("prepareNativeDrag", { scenario });
        if (scenario === "ready-running")
          await fetch(endpoint + "/record/start", {
            method: "POST",
            body: JSON.stringify({ name: "task-fixes-drag-execution" }),
          });
        try {
          await execute(
            "swift",
            [
              resolve("scripts/fixtures/task-board-input.swift"),
              String(native.pid),
              ...drag.coordinates.map(String),
            ],
            { timeout: 30000 },
          );
          pass(
            "真实鼠标跨列拖动：" + scenario,
            await rpc("checkNativeDrag", { ...drag, scenario }),
          );
        } finally {
          if (scenario === "ready-running")
            await fetch(endpoint + "/record/stop", { method: "POST" });
        }
      }
      const entries = (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      assert(
        entries.some((entry) => entry.kind === "thread/start" && entry.sharedSkill),
        "Selected shared Skill did not reach the native executor",
      );
      assert.equal(
        entries.filter(
          (entry) => entry.kind === "turn" && entry.prompt.includes("TASK_FIXES_NATIVE"),
        ).length,
        1,
      );
      pass("共享 Skill 到达真实执行子进程，拖动仅派发一次", { executions: 1 });
      for (const scenario of [
        { theme: "light", width: 1440 },
        { theme: "dark", width: 1440 },
        { theme: "light", width: 1050 },
      ])
        pass("接入入口透明背景、无边框与窗口布局", await rpc("taskFixesLayout", scenario));
      pass("接入与测试四标签与草稿保留", await rpc("integration"));
    } else if (dispatchRecoveryOnly) {
      // A saved goal may reference work that cannot be loaded. Leave the
      // failure present while the separate task queue is executing.
      await execute("sqlite3", [
        "-cmd",
        ".timeout 5000",
        join(instance, "host-runtime", "host.sqlite"),
        `INSERT INTO lumo_goals VALUES(
          'qa-stale-goal','qa-parent','active',1,'{"sessionId":"qa-parent"}',1
        );
        INSERT INTO lumo_steps VALUES(
          'qa-stale-goal','step','qa-missing-task','qa-fingerprint','[]'
        );`,
      ]);
      const recovery = await rpc("automationDispatchRecovery");
      pass("管家目标引用的任务缺失时，普通队列仍能派发、接续并在验收后解锁依赖", recovery);
      // Update the isolated database without sending a host event. An idle
      // dispatcher must leave the work untouched until startup recovery.
      assert.match(recovery.idle, /^[\da-f-]{36}$/i);
      await new Promise((done) => setTimeout(done, 1000));
      await execute("sqlite3", [
        "-cmd",
        ".timeout 5000",
        join(instance, "host-runtime", "host.sqlite"),
        `UPDATE task_inbox SET document=json_set(document,'$.clarificationRequired',json('false'))
          WHERE id='${recovery.idle}';`,
      ]);
      await new Promise((done) => setTimeout(done, 2600));
      pass("空闲时没有定期扫队列", await rpc("automationIdleDispatch", { id: recovery.idle }));
      await stop();
      ready = false;
      native = launch();
      await until(() => ready, "native host restart with eligible tasks", 90000);
      pass(
        "宿主启动恢复后自动派发一次",
        await rpc("automationIdleDispatch", { id: recovery.idle, afterRestart: true }),
      );
      const acceptedAt = Date.now() - 86_400_000 + 4500;
      await execute("sqlite3", [
        "-cmd",
        ".timeout 5000",
        join(instance, "host-runtime", "host.sqlite"),
        `UPDATE task_inbox SET document=json_set(document,'$.reviews[#-1].at',${acceptedAt})
          WHERE id='${recovery.idle}';`,
      ]);
      pass(
        "现场保留期按到期时间触发清理",
        await rpc("automationRetentionDeadline", { id: recovery.idle }),
      );
    } else if (
      automationRun &&
      (process.argv.includes("--queues-only") ||
        process.argv.includes("--admission-only") ||
        columnsOnly)
    ) {
      await execute(
        "swiftc",
        [
          "-parse-as-library",
          resolve("scripts/fixtures/task-window-record.swift"),
          "-o",
          join(buildRoot, "window-recorder"),
        ],
        { timeout: 60000 },
      );
      pass(
        columnsOnly
          ? columnsDragOnly
            ? "准备列头交互验收数据"
            : "看板列折叠、展开、实时数量、筛选、偏好与布局"
          : process.argv.includes("--admission-only")
            ? "保存并执行、同目录真实并行、返工与自动调度、总并发限制"
            : "业务队列创建、空队列可见、排序保存、全局派发、自动接续与原生界面",
        await rpc(
          columnsOnly
            ? columnsDragOnly
              ? "prepareColumnInteractions"
              : "automationCollapsedColumns"
            : process.argv.includes("--admission-only")
              ? "automationAdmission"
              : "automationQueues",
          {},
          150000,
        ),
      );
      if (columnsOnly) {
        await fetch(endpoint + "/record/start", {
          method: "POST",
          body: JSON.stringify({ name: "column-order" }),
        });
        try {
          for (const cancelled of [false, true]) {
            await execute(
              "swift",
              [
                resolve("scripts/fixtures/task-board-input.swift"),
                String(native.pid),
                "--activate",
              ],
              { timeout: 30000 },
            );
            const drag = await rpc(
              "prepareColumnDrag",
              cancelled ? { from: "clarify", to: "ready" } : { from: "ready", to: "running" },
            );
            await execute(
              "swift",
              [
                resolve("scripts/fixtures/task-board-input.swift"),
                String(native.pid),
                ...drag.coordinates.map(String),
                ...(cancelled ? ["--cancel"] : []),
              ],
              { timeout: 30000 },
            );
            pass(
              cancelled ? "原生列头拖拽按 Escape 取消" : "原生列头拖拽排序与菜单排序",
              await rpc("checkColumnDrag", { ...drag, cancelled }),
            );
          }
          const cardDrag = await rpc("prepareColumnCardDrag");
          await execute(
            "swift",
            [
              resolve("scripts/fixtures/task-board-input.swift"),
              String(native.pid),
              ...cardDrag.coordinates.map(String),
            ],
            { timeout: 30000 },
          );
          pass("列头排序后原有任务卡片拖拽仍可用", await rpc("checkColumnCardDrag", cardDrag));
          const collapsedDrop = await rpc("prepareCollapsedTaskDrop");
          await execute(
            "swift",
            [
              resolve("scripts/fixtures/task-board-input.swift"),
              String(native.pid),
              ...collapsedDrop.coordinates.map(String),
            ],
            { timeout: 30000 },
          );
          pass(
            "任务卡片可放入折叠列且保持折叠",
            await rpc("checkCollapsedTaskDrop", collapsedDrop),
          );
        } finally {
          await fetch(endpoint + "/record/stop", { method: "POST" });
        }
      }
      if (process.argv.includes("--queues-only") || columnsOnly) {
        await stop();
        ready = false;
        native = launch();
        await until(() => ready, "native host restart with saved queues", 90000);
        pass(
          columnsOnly ? "重启原生宿主后恢复折叠列与任务" : "重启原生宿主后恢复队列顺序及空队列",
          await rpc(columnsOnly ? "automationCollapsedColumnsReload" : "automationQueuesReload"),
        );
      }
    } else if (automationRun && showcaseOnly) {
      await execute(
        "swiftc",
        [
          "-parse-as-library",
          resolve("scripts/fixtures/task-window-record.swift"),
          "-o",
          join(buildRoot, "window-recorder"),
        ],
        { timeout: 60000 },
      );
      for (const reduced of [false, true])
        pass(
          "角色堆叠与真实任务状态流转 " + (reduced ? "减少动态" : "常规"),
          await rpc("automationShowcase", { reduced }, 150000),
        );
      pass("并发预设、自定义输入校验与原生保存", await rpc("automationConcurrencySettings"));
    } else if (automationRun && workspacesOnly) {
      pass(
        "项目与 worktree 自动确定目录、模式切换清除路径、真实表单保存与执行",
        await rpc("automationExecutionLocations", {}, 150000),
      );
      const workspace = await rpc(
        "automationWorkspaces",
        {
          customPath: customWorkspace,
          projectPath: customProjectWorkspace,
        },
        150000,
      );
      pass("自定义目录必填、原生执行路径、默认创建、保存回显与用户文件保留", workspace);
      for (const scenario of [
        { theme: "light", width: 1440, height: 940 },
        { theme: "dark", width: 1440, height: 940 },
        { theme: "dark", width: 1050, height: 700 },
      ]) {
        pass(
          "工作目录界面 " + scenario.theme + " " + scenario.width,
          await rpc("automationWorkspaceLayout", { ...scenario, ...workspace }),
        );
      }
      const turnsBefore = (await readFile(log, "utf8"))
        .split("\n")
        .filter((line) => line.includes('"kind":"turn"')).length;
      await stop();
      ready = false;
      native = launch();
      await until(() => ready, "workspace restart", 90000);
      pass(
        "工作目录重启保持、清理保护与删除后用户文件保留",
        await rpc("automationWorkspaceRestart", workspace),
      );
      assert.equal(
        await readFile(join(customWorkspace, "existing.txt"), "utf8"),
        "USER_OWNED_ORIGINAL",
      );
      assert.match(
        await readFile(join(customWorkspace, "automation-delivery.txt"), "utf8"),
        /QUICK/,
      );
      const entries = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      assert.equal(entries.filter((entry) => entry.kind === "turn").length, turnsBefore);
      for (const cwd of [customWorkspace, customProjectWorkspace, workspace.autoPath]) {
        assert(
          entries.some((entry) => entry.kind === "turn" && entry.cwd === cwd),
          "Actual executor did not use " + cwd,
        );
      }
    } else if (automationRun) {
      const settingsOnly = process.argv.includes("--settings-only");
      if (!settingsOnly) {
        pass(
          "真实宿主：等待切换、两次授权、原现场恢复、依赖验收",
          await rpc("automationLoop", {}, 150000),
        );
        pass(
          "角色自动选择、指定、直接回退、有限接续与阻塞",
          await rpc("automationPolicies", {}, 150000),
        );
        const management = await rpc("automationManagement", {}, 150000);
        await assert.rejects(access(management.deletedPath));
        pass("批量预检、自定义队列归属、归档恢复与清理", management);
      }
      pass("并发预设、自定义输入校验与原生保存", await rpc("automationConcurrencySettings"));
      for (const scenario of [
        { theme: "light", width: 1440, height: 940 },
        { theme: "dark", width: 1440, height: 940 },
        { theme: "dark", width: 1050, height: 700 },
      ])
        pass(
          "自动调度界面 " + scenario.theme + " " + scenario.width,
          await rpc("automationLayout", scenario),
        );
      await rpc("automationKeyboardPrepare");
      await execute(
        "swift",
        [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--key-enter"],
        { timeout: 20000 },
      );
      const keyboard = await rpc("automationKeyboardOpened");
      await execute(
        "swift",
        [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--key-escape"],
        { timeout: 20000 },
      );
      pass("原生键盘、弹窗焦点恢复与减少动态", {
        ...keyboard,
        ...(await rpc("automationKeyboardClosed")),
      });
      const before = await rpc("automationBeforeRestart");
      const turnsBefore = (await readFile(log, "utf8"))
        .split("\n")
        .filter((line) => line.includes('"kind":"turn"')).length;
      await stop();
      ready = false;
      native = launch();
      await until(() => ready, "automation restart", 90000);
      pass("重启持久化与防重复执行", await rpc("automationAfterRestart", before));
      const entries = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      assert.equal(entries.filter((entry) => entry.kind === "turn").length, turnsBefore);
      if (!settingsOnly) {
        assert(entries.some((entry) => entry.kind === "role-selection"));
        assert(
          entries.some(
            (entry) => entry.kind === "turn" && entry.instructions.includes("AUTOMATION_RULE_V1"),
          ),
        );
        assert(
          entries.some(
            (entry) => entry.kind === "turn" && entry.instructions.includes("AUTOMATION_RULE_V2"),
          ),
        );
        const approvals = entries.filter((entry) => entry.kind === "approval-response");
        assert.equal(approvals.length, 2);
        assert.deepEqual(
          approvals.map((entry) => entry.index),
          [1, 2],
        );
        assert(approvals.every((entry) => entry.cwd.includes("task-workspaces")));
        assert.equal(
          await readFile(join(project, "baseline.txt"), "utf8"),
          "original project baseline\n",
        );
        pass("子进程证据：规则快照、独立现场、两次授权且原项目不被修改", {
          processes: new Set(entries.map((entry) => entry.pid)).size,
          approvals: approvals.length,
        });
      }
    } else if (summaryRun) {
      const prepared = await rpc("summaryPrepare");
      await execute(
        "swift",
        [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--key-enter"],
        { timeout: 20000 },
      );
      pass("原生键盘关闭弹窗并切换页面，进度融入会话概览且不创建任务", {
        ...prepared,
        ...(await rpc("summaryBackground")),
      });
      pass("完成主动提醒、审查编辑保留、确认后只创建一次", await rpc("summaryReview"));
      pass("宿主注册幂等、来源冲突拒绝、16份草稿上限与关闭清理", await rpc("summaryRegistry"));
      const concurrent = await rpc("summaryConcurrent");
      pass("并发整理按来源隔离，超过两个排队，排队可停止", concurrent);
      ready = false;
      await rpc("summaryReload");
      await until(() => ready, "summary WebView reload", 45000);
      pass("页面重载恢复宿主草稿，来源和结果不串线", await rpc("summaryRecovered", concurrent));
      pass("生成失败可重新生成或手动填写，停止后不被晚到结果恢复", await rpc("summaryRecovery"));
      for (const scenario of [
        { theme: "light", width: 1440, height: 940 },
        { theme: "dark", width: 1440, height: 940 },
        { theme: "dark", width: 1050, height: 700 },
      ])
        pass(
          "后台草稿与审查布局 " + scenario.theme + " " + scenario.width,
          await rpc("summaryLayout", scenario),
        );
      pass("减少动态效果、概览隐藏后继续生成与原入口审查状态恢复", await rpc("summaryMotion"));
      const logEntries = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const drafts = logEntries.filter((entry) => entry.kind === "summary");
      assert(drafts.length >= 6);
      for (const entry of drafts) {
        const data = JSON.parse(entry.prompt);
        assert(data.conversation.every((message) => !message.text.includes("WRONG_SOURCE")));
      }
      pass("真实 Agent 子进程草稿输入与新原生会话记录", {
        drafts: drafts.length,
        processes: new Set(drafts.map((entry) => entry.pid)).size,
        nativeSessions: new Set(drafts.map((entry) => entry.thread)).size,
      });
    } else if (formsRun) {
      const form = await rpc("refinedTaskForm");
      pass("新建表单间距、背景、无外框焦点、单一折叠权限及保存恢复", form);
      for (const scenario of [
        { theme: "light", width: 1440 },
        { theme: "dark", width: 1440 },
        { theme: "light", width: 1050 },
        { theme: "dark", width: 1050 },
      ])
        pass(
          "新建与编辑表单布局：" + JSON.stringify(scenario),
          await rpc("refinedTaskFormLayout", { ...scenario, id: form.taskId }),
        );
    } else if (composerRun) {
      if (refinementsRun)
        pass(
          "新建任务精简表单、单一权限、框内附件入口与澄清阶段保存",
          await rpc("refinedTaskForm"),
        );
      const prepared = await rpc("composerPrepare");
      await execute(
        "swift",
        [
          resolve("scripts/fixtures/task-board-input.swift"),
          String(native.pid),
          "--choose-file",
          prepared.path,
        ],
        { timeout: 20000 },
      );
      const inputs = await rpc("composerExecute", prepared);
      const turns = (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.kind === "turn");
      const first = turns.find((entry) => entry.prompt.includes(inputs.marker));
      assert(
        first?.input?.some((block) => block.type === "localImage"),
        "Task image did not reach native Codex input",
      );
      assert(
        first?.prompt.includes("TASK_COMPOSER_FILE_CONTENT"),
        "Task file did not reach native executor",
      );
      const configuration = (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .find((entry) => entry.kind === "thread/start" && entry.selectedSkill);
      assert(
        configuration?.selectedMcp,
        "Selected task skill and MCP did not reach native configuration",
      );
      pass("任务补充说明资源引用、粘贴拖入、保存恢复和真实执行", inputs);
      for (const scenario of [
        { theme: "light", width: 1440 },
        { theme: "dark", width: 1440 },
        { theme: "light", width: 1050 },
      ])
        pass(
          "补充说明布局与附件预览：" + JSON.stringify(scenario),
          await rpc("composerLayout", { ...scenario, id: inputs.id }),
        );
      if (refinementsRun) {
        for (const scenario of [
          "clarify-ready",
          "ready-running",
          "cancel",
          "invalid-review",
          "missing-ready",
        ]) {
          const drag = await rpc("prepareDragFeedback", { scenario });
          const pointer = execute(
            "swift",
            [
              resolve("scripts/fixtures/task-board-input.swift"),
              String(native.pid),
              ...drag.coordinates.map(String),
              scenario === "cancel" ? "--hold-cancel" : "--hold",
            ],
            { timeout: 30000 },
          );
          const inspection = rpc("inspectDragFeedback", { ...drag, scenario });
          const results = await Promise.allSettled([pointer, inspection]);
          for (const result of results) if (result.status === "rejected") throw result.reason;
          pass("真实鼠标拖动卡片跟随：" + scenario, results[1].value);
          if (scenario === "cancel") drag.target = "clarify";
          pass(
            "松手或取消后预览清理及真实状态：" + scenario,
            await rpc("checkNativeDrag", { ...drag, scenario }),
          );
        }
      }
    } else if (editingRun) {
      pass("澄清任务保存、必填提示、明确确认与直接启动", await rpc("editing"));
      for (const scenario of ["clarify-ready", "ready-running", "missing-ready", "cancel"]) {
        const drag = await rpc("prepareNativeDrag", { scenario });
        if (scenario === "cancel") drag.target = "clarify";
        await writeFile(join(output, "drag-" + scenario + ".json"), JSON.stringify(drag, null, 2));
        await new Promise((done, reject) => {
          const child = spawn(
            "swift",
            [
              resolve("scripts/fixtures/task-board-input.swift"),
              String(native.pid),
              ...drag.coordinates.map(String),
              ...(scenario === "cancel" ? ["--cancel"] : []),
            ],
            { stdio: "inherit" },
          );
          child.on("error", reject);
          child.on("exit", (code) =>
            code === 0 ? done() : reject(Error("Native pointer drag failed: " + code)),
          );
        });
        pass("真实鼠标跨列拖动：" + scenario, await rpc("checkNativeDrag", { ...drag, scenario }));
      }
      pass("会话续跑状态自动同步回归", await rpc("statusSync"));
      let visual;
      for (const scenario of [
        { theme: "light", width: 1440, incomplete: true },
        { theme: "dark", width: 1440 },
        { theme: "light", width: 1050 },
      ]) {
        visual = await rpc("inspectEditing", scenario);
        pass("澄清任务操作可见与布局：" + JSON.stringify(scenario), visual);
      }
      await execute(
        "swift",
        [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--key-enter"],
        { timeout: 20000 },
      );
      pass("原生键盘 Enter 确认并执行", await rpc("checkKeyboardExecution", { id: visual.taskId }));
    } else if (sessionLinksRun) {
      await execute(
        "swiftc",
        [
          "-parse-as-library",
          resolve("scripts/fixtures/task-window-record.swift"),
          "-o",
          join(buildRoot, "window-recorder"),
        ],
        { timeout: 60000 },
      );
      const prepared = await rpc("sessionLinksPrepare", {}, 90000);
      const entriesBefore = (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      assert.equal(entriesBefore.filter((entry) => entry.kind === "turn").length, 1);
      await execute(
        "swift",
        [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--key-space"],
        { timeout: 20000 },
      );
      pass(
        "已有任务关联原会话、真实键盘确认、无新会话、状态投影与原会话返工",
        await rpc("sessionLinksVerify", prepared, 120000),
      );
    } else if (statusSyncRun) {
      pass("原会话续跑自动同步任务状态、卡片、详情与审核，不手动刷新", await rpc("statusSync"));
    } else if (emptyOnly) {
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
      pass("拖拽可启动真实执行或手工标记审核与完成，列内排序写入 SQLite", ordering);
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
      pass("永久批删直接移除记录并停止目标任务执行", {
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
