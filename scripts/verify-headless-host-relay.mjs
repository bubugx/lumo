// Production relay and controller, with an isolated on-disk Host profile.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";
import { WebSocket } from "ws";
import { createApp } from "../apps/server/src/app.ts";
import { pairingLink } from "../packages/protocol/index.ts";

const { values } = parseArgs({
  options: {
    output: { type: "string" },
    port: { type: "string", default: "4545" },
    "timeout-scale": { type: "string", default: "1" },
  },
});
const repository = resolve(import.meta.dirname, "..");
const binary = resolve(
  process.env.LUMO_HEADLESS_BINARY || "apps/desktop/src-tauri/target/debug/lumo",
);
const realCodex = process.env.LUMO_REMOTE_REAL_CODEX;
const { outputFiles } = await build({
  entryPoints: [join(repository, "packages/protocol/device-channel.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const controllerModule = Buffer.from(outputFiles[0].contents).toString("base64");
const { DeviceChannel } = await import("data:text/javascript;base64," + controllerModule);
Error.prepareStackTrace = (error, stack) =>
  [
    String(error),
    ...stack.slice(0, 16).map((site) => {
      const file = site.getFileName();
      return file?.startsWith("data:")
        ? `    at DeviceChannel:${site.getLineNumber()}`
        : `    at ${site}`;
    }),
  ].join("\n");
const port = Number(values.port);
const timeoutScale = Number(values["timeout-scale"]);
assert(Number.isFinite(timeoutScale) && timeoutScale >= 1, "Timeout scale must be at least 1");
class TestDeviceChannel extends DeviceChannel {
  request(method, args, timeout = 30000) {
    return super.request(method, args, timeout * timeoutScale).catch((error) => {
      if (error?.code === "timeout") error.message = `${method}: ${error.message}`;
      throw error;
    });
  }
}
assert(
  Number.isInteger(port) && port > 0 && port <= 65535,
  "Use the loopback port configured in the QA build",
);
const temporary = await mkdtemp(join(tmpdir(), "lumo-headless-relay-"));
const root = join(temporary, "host");
const project = join(temporary, "project");
const endpoint = join(root, "host-runtime/endpoint.json");
const launches = join(temporary, "launches.jsonl");
const checkpointInstance = randomUUID();
const scheduleId = randomUUID();
const dueScheduleId = randomUUID();
let host, exited, api, webhookReceiver, spawnError;
const hookDeliveries = [];
const taskNoticeDeliveries = [];
let logs = "";
const env = { ...process.env, LUMO_HOST_DATA_ROOT: root, HOME: temporary, USERPROFILE: temporary };
const cli = (args) => promisify(execFile)(binary, args, { env, timeout: 30000 * timeoutScale });

const controllers = [];
const checks = [];
async function waitFor(label, check, timeout = 20000) {
  const deadline = Date.now() + timeout * timeoutScale;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (host?.exitCode != null || host?.signalCode != null)
      throw Error(`Host exited before ${label}: ${logs}`);
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw Error(`Timed out waiting for ${label}: ${logs}`);
}

async function credential(name, value) {
  const filename = createHash("sha256").update(name).digest("hex") + ".json";
  await writeFile(join(root, "credentials", filename), JSON.stringify({ version: 1, value }), {
    mode: 0o600,
  });
}

async function launch() {
  const display = { ...env, DISPLAY: "", WAYLAND_DISPLAY: "" };
  spawnError = undefined;
  host = spawn(binary, ["serve"], { cwd: repository, env: display });
  exited = once(host, "exit");
  void exited.catch(() => {});
  host.once("error", (error) => {
    spawnError = error;
  });
  host.stdout.on("data", (chunk) => (logs += chunk));
  host.stderr.on("data", (chunk) => (logs += chunk));
  await waitFor("RPC endpoint", async () => {
    const record = await readFile(endpoint, "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!record) return false;
    const pid = JSON.parse(record).pid;
    return process.platform === "win32" ? Number.isSafeInteger(pid) && pid > 0 : pid === host.pid;
  });
}

async function stop() {
  if (process.platform === "win32") await cli(["host", "stop"]);
  else host.kill("SIGTERM");
  const shutdownTimeout = process.platform === "win32" ? 20000 : 10000;
  const result = await Promise.race([exited, delay(shutdownTimeout, null, { ref: false })]);
  assert.deepEqual(result, [0, null], logs);
  await assert.rejects(readFile(endpoint), { code: "ENOENT" });
  host = undefined;
}

try {
  await mkdir(join(root, "credentials"), { recursive: true, mode: 0o700 });
  await mkdir(project);
  const checkpointAccount = join(root, "agent-state", "instances", checkpointInstance, "codex");
  await mkdir(checkpointAccount, { recursive: true });
  await writeFile(
    join(checkpointAccount, "auth.json"),
    JSON.stringify({
      auth_mode: "chatgpt",
      tokens: { account_id: "checkpoint-qa", access_token: "isolated-synthetic-token" },
    }),
    { mode: 0o600 },
  );
  await writeFile(join(project, "notes.md"), "HEADLESS_TEAM_NOTE\n");
  await mkdir(join(project, ".agents/commands"), { recursive: true });
  await writeFile(join(project, ".agents/commands/inspect.md"), "QA_COMMAND_EXPANDED $ARGUMENTS");
  await mkdir(join(project, ".lumo/skills/qa"), { recursive: true });
  await mkdir(join(project, ".lumo/mcp"), { recursive: true });
  const knowledgeDir = join(project, ".lumo", "knowledge");
  await mkdir(knowledgeDir, { recursive: true });
  const knowledgeResources = await Promise.all(
    ["PRIMARY", "ALTERNATE"].map(async (name) => {
      const path = join(knowledgeDir, `${name}.md`);
      const content = `# ${name}\n\n${name} lighthouse protocol`;
      await writeFile(path, content);
      return { id: `qa-knowledge-${name}`, kind: "knowledge", name, path, content, enabled: false };
    }),
  );
  await writeFile(join(project, ".lumo/skills/qa/SKILL.md"), "QA_SKILL_EXPLICIT");
  await writeFile(
    join(project, ".lumo/mcp/qa.json"),
    JSON.stringify({
      mcpServers: { qa_composer: { command: process.execPath, args: [] } },
    }),
  );
  await writeFile(
    join(root, "workspace.json"),
    JSON.stringify({
      version: 1,
      sessions: [],
      workspaces: [],
      providerInstances: [{ id: checkpointInstance, agentId: "codex", name: "Checkpoint fixture" }],
      profiles: [
        {
          id: "qa-profile",
          name: "QA saved model",
          protocol: "responses",
          baseUrl: "https://example.invalid/v1",
          model: "qa-saved-model",
          hasKey: true,
        },
      ],
      lumoSettings: { agentId: "assistant-fixture", confirmDispatch: false },
      roleCatalogVersion: 2,
      roles: [
        ...[
          ["role0", "产品负责人"],
          ["role1", "执行成员"],
          ["role3", "独立复核"],
        ].map(([id, name]) => ({
          id,
          name,
          identity: "Team verification",
          agentId: "team-fixture",
        })),
        { id: "qa-role", name: "QA reviewer", agentId: "fixture", identity: "QA_ROLE_IDENTITY" },
      ],
      resources: [
        ...knowledgeResources,
        {
          id: "qa-skill",
          kind: "skill",
          name: "QA skill",
          path: join(project, ".lumo/skills/qa/SKILL.md"),
          content: "QA_SKILL_EXPLICIT",
          enabled: false,
        },
        {
          id: "qa-mcp",
          kind: "mcp",
          name: "QA MCP",
          path: join(project, ".lumo/mcp/qa.json"),
          content: JSON.stringify({
            mcpServers: { qa_composer: { command: process.execPath, args: [] } },
          }),
          enabled: false,
        },
        {
          id: "qa-foreign",
          kind: "skill",
          name: "Other project's skill",
          path: join(temporary, "other-project/SKILL.md"),
          content: "QA_FOREIGN_SKILL",
          enabled: true,
        },
      ],
      plugins: [],
      hostEventCursor: 0,
      hostSessionRevision: 0,
      agents: [
        {
          id: "fixture",
          name: "Fixture",
          protocol: "codex",
          command: process.execPath,
          args: [join(repository, "apps/desktop/tests/fixtures/remote-availability-peer.mjs")],
          env: { LUMO_QA_RUN_LOG: launches, LUMO_QA_COMPOSER: "1" },
        },
        {
          id: "team-fixture",
          name: "Team",
          protocol: "codex",
          command: process.execPath,
          args: [join(repository, "apps/desktop/tests/fixtures/team-peer.mjs")],
          env: { LUMO_QA_TEAM_LOG: join(temporary, "team.jsonl"), LUMO_QA_TEAM_PROJECT: project },
        },
        {
          id: "codex",
          name: "Checkpoint fixture",
          protocol: "codex",
          command: process.execPath,
          args: [join(repository, "apps/desktop/tests/fixtures/checkpoint-peer.mjs")],
          env: {
            LUMO_CHECKPOINT_PROJECT: join(temporary, "Checkpoint project"),
            LUMO_CHECKPOINT_LOG: join(temporary, "checkpoint.jsonl"),
            LUMO_CHECKPOINT_HISTORY: join(temporary, "checkpoint-history.json"),
          },
        },
        {
          id: "assistant-fixture",
          name: "Assistant",
          protocol: "acp",
          command: process.execPath,
          args: [join(repository, "apps/desktop/tests/fixtures/acp-lumo-peer.mjs")],
        },
        ...(realCodex
          ? [{ id: "qa-codex", name: "Codex QA", protocol: "codex", command: realCodex, args: [] }]
          : []),
      ],
    }),
  );
  // A notification receiver runs independently from the relay. Keep its HTTP
  // response off the relay's event loop when exercising restart under emulation.
  webhookReceiver = new Worker(
    `const { parentPort } = require("node:worker_threads");
     const { createServer } = require("node:http");
     const server = createServer(async (request, response) => {
       if (request.method !== "POST" || request.url !== "/qa/schedule-notifications") {
         return response.writeHead(404).end();
       }
       if (request.headers.authorization !== "Bearer qa-notification-token") {
         return response.writeHead(401).end();
       }
       try {
         request.setEncoding("utf8");
         let body = "";
         for await (const chunk of request) body += chunk;
         parentPort.postMessage(JSON.parse(body));
         response.writeHead(204).end();
       } catch {
         response.writeHead(400).end();
       }
     });
     server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));`,
    { eval: true },
  );
  const [notificationPort] = await once(webhookReceiver, "message");
  webhookReceiver.on("message", (body) => hookDeliveries.push(body));
  const notificationURL = `http://127.0.0.1:${notificationPort}/qa/schedule-notifications`;
  api = await createApp({ database: join(temporary, "relay.sqlite") });
  api.post("/qa/task-notifications", async (request, reply) => {
    taskNoticeDeliveries.push(request.body);
    return reply.code(204).send();
  });
  await api.listen({ host: "127.0.0.1", port });
  const origin = `http://127.0.0.1:${api.server.address().port}`;
  await credential("remote:collaboration-enabled", "enabled-v1");
  await credential("model:qa-profile", "qa-model-fixture-key");
  const directChannels = [
    `desktop:${randomUUID()}`,
    `mobile:${randomUUID()}`,
    `mobile:${randomUUID()}`,
  ];
  await credential("device-controller:incoming-pairings", JSON.stringify(directChannels));
  const links = [];
  for (const channel of ["desktop", "mobile", ...directChannels]) {
    const response = await api.inject({ method: "POST", url: "/v1/pairings" });
    assert.equal(response.statusCode, 200);
    const pairing = {
      ...response.json(),
      server: origin,
      key: randomBytes(32).toString("base64"),
      trusted: true,
      scope: "collaboration",
    };
    await credential(
      channel === "desktop" ? "remote:pairing" : `remote:pairing:${channel}`,
      JSON.stringify(pairing),
    );
    links.push(pairingLink(origin, pairing.room, pairing.mobileToken, pairing.key));
    controllers.push(
      new TestDeviceChannel(
        {
          name: `QA ${channel}`,
          uuid: randomUUID,
          randomBytes,
          createSocket: (url) => new WebSocket(url),
          storage: {
            getItem: async () => null,
            setItem: async () => {},
            removeItem: async () => {},
          },
        },
        false,
      ),
    );
  }
  await launch();
  const connect = async () => {
    await Promise.all(controllers.map((controller, index) => controller.connect(links[index])));
    await waitFor("paired controllers", () =>
      controllers.every(
        (controller) => controller.state.status === "connected" && controller.state.availability,
      ),
    );
  };
  await waitFor(
    "Host startup",
    async () => JSON.parse((await cli(["host", "status", "--json"])).stdout).workbenchReady,
    60000,
  );
  const hostInfo = JSON.parse((await cli(["host", "status", "--json"])).stdout);
  const standalone = hostInfo.standalone === true;
  await connect();
  checks.push("The Host restores legacy and multiple direct desktop/mobile pairings");
  const [legacyDesktop, legacyPhone, desktop, phone, secondPhone] = controllers;
  if (standalone) {
    const file = join(temporary, "task-notification.json");
    await writeFile(
      file,
      JSON.stringify({
        id: "qa-task-hook",
        name: "QA Task webhook",
        kind: "webhook",
        enabled: true,
        config: { webhookUrl: origin + "/qa/task-notifications" },
      }),
      { mode: 0o600 },
    );
    await cli(["host", "notifications", "save", "--file", file, "--json"]);
    const settings = await desktop.request("task_automation_settings");
    await phone.request("task_automation_save", {
      settings: { ...settings, notificationChannelIds: ["qa-task-hook"] },
    });
  }
  for (const controller of controllers)
    assert.deepEqual(await controller.request("native_projects"), { projects: [] });
  const request = {
    requestId: randomUUID(),
    name: "Relay test project",
    path: project,
    includePath: true,
  };
  const created = await desktop.request("native_project_create", request);
  assert.deepEqual(created, { id: created.id, name: request.name });
  assert.deepEqual(await desktop.request("native_project_create", request), created);
  for (const controller of [legacyDesktop, legacyPhone, phone, secondPhone])
    assert.deepEqual(await controller.request("native_projects", { includePaths: true }), {
      projects: [created],
    });
  checks.push("Project creation is idempotent across controllers and returns no Host paths");
  const accepted = await phone.request("native_run", {
    requestId: randomUUID(),
    workspaceId: created.id,
    agentId: "fixture",
    text: "APPROVE_REMOTE",
  });
  const task = async () =>
    (await phone.request("native_tasks")).tasks.find(({ id }) => id === accepted.id);
  const waiting = await waitFor("agent approval", async () => {
    const value = await task();
    return value?.status === "approval" && value;
  });
  await phone.request("native_approval", {
    id: accepted.id,
    approvalId: waiting.approvals[0].id,
    allow: true,
  });
  phone.disconnect();
  await phone.connect(links[3]);
  await waitFor("controller reconnect", () => phone.state.status === "connected");
  const completed = await waitFor("queue completion", async () => {
    const value = await task();
    return value?.status === "completed" && value;
  });
  assert.equal(completed.result.status, "succeeded");
  assert.deepEqual(completed.project, created);
  assert.match(completed.result.text, /REMOTE_APPROVAL_ACCEPTED/);
  checks.push("Queued Agent executes and retains output when a controller reconnects");
  for (const controller of controllers) controller.disconnect();
  await stop();
  await launch();
  await connect();
  assert.equal((await task()).result.status, "succeeded");
  assert.deepEqual((await task()).project, created);
  assert.equal((await readFile(launches, "utf8")).trim().split("\n").length, 1);
  checks.push("Task survives graceful Host shutdown and restart with a single Agent launch");
  const scope = { workspaceId: created.id, agentId: "fixture" };
  const catalog = await phone.request("native_composer", scope);
  assert.deepEqual(
    catalog.commands.map((command) => command.name),
    ["inspect", "goal", "loop"],
  );
  assert.deepEqual(
    catalog.mentions.map(({ id }) => id).sort(),
    [
      "role0",
      "role1",
      "role3",
      "qa-role",
      "resource:qa-skill",
      "resource:qa-mcp",
      "resource:qa-knowledge-PRIMARY",
      "resource:qa-knowledge-ALTERNATE",
      "file:notes.md",
    ].sort(),
  );
  assert.doesNotMatch(JSON.stringify(catalog), /QA_COMMAND_EXPANDED|QA_SKILL_EXPLICIT|mcpServers/);
  await assert.rejects(
    phone.request("native_run", {
      ...scope,
      requestId: randomUUID(),
      text: "Verify",
      mentionIds: ["resource:qa-foreign"],
    }),
    /不属于当前项目/,
  );
  await assert.rejects(
    phone.request("native_run", {
      ...scope,
      requestId: randomUUID(),
      text: "Verify",
      mode: "unknown",
    }),
    /执行模式无效/,
  );
  checks.push(
    "Background composer exposes only in-scope metadata and rejects unsupported mode and foreign references",
  );
  const submission = await phone.request("native_run", {
    ...scope,
    requestId: randomUUID(),
    text: "/inspect ARGUMENT",
    mentionIds: ["qa-role", "resource:qa-skill", "resource:qa-mcp"],
  });
  await waitFor("background composer task", async () => {
    const { tasks } = await phone.request("native_tasks");
    return tasks.some(({ id, result }) => id === submission.id && result?.status === "succeeded");
  });
  const trace = async () =>
    JSON.parse((await readFile(launches, "utf8")).trim().split("\n").at(-1)).composer;
  const { expanded, skill, role, mcp } = await trace();
  assert.deepEqual(
    { expanded, skill, role, mcp },
    { expanded: true, skill: true, role: true, mcp: true },
  );
  checks.push(
    "Paired background task delivers project command, selected skill, saved role and MCP configuration to the Agent",
  );

  const listed = await cli([
    "host",
    "composer",
    "--workspace",
    created.id,
    "--agent",
    "fixture",
    "--json",
  ]);
  assert.deepEqual(JSON.parse(listed.stdout), catalog);
  await mkdir(join(project, ".lumo/skills/fresh"), { recursive: true });
  await writeFile(
    join(project, ".lumo/skills/fresh/SKILL.md"),
    "---\nname: fresh-test\ndescription: QA\n---\nFRESH",
  );
  const refreshed = await phone.request("native_composer", scope);
  assert.ok(refreshed.mentions.some((item) => item.name === "fresh-test"));
  await rm(join(project, ".lumo/skills/fresh"), { recursive: true });
  assert.ok(
    !(await phone.request("native_composer", scope)).mentions.some(
      (item) => item.name === "fresh-test",
    ),
  );
  await assert.rejects(
    phone.request("native_run", {
      ...scope,
      requestId: randomUUID(),
      text: "Read outside",
      mentionIds: ["file:../host/workspace.json"],
    }),
    /不属于当前项目/,
  );
  const reference = await phone.request("native_run", {
    ...scope,
    requestId: randomUUID(),
    text: "QA_FILE_CHECK",
    mentionIds: ["file:notes.md"],
  });
  await waitFor("project file reference", async () => {
    const { tasks } = await phone.request("native_tasks");
    return tasks.some((item) => item.id === reference.id && item.result?.status === "succeeded");
  });
  assert.equal((await trace()).attachmentText, "HEADLESS_TEAM_NOTE\n");
  checks.push(
    "Host refreshes disk resources, removes deleted entries and admits only in-project file references",
  );
  const uploadId = randomUUID();
  const fileData = Buffer.from("NATIVE_UPLOAD_TEST");
  const chunk = { uploadId, offset: 0, data: fileData.toString("base64") };
  await phone.request("native_upload_begin", {
    uploadId,
    name: "upload-qa.txt",
    size: fileData.length,
  });
  await assert.rejects(secondPhone.request("native_upload_finish", { uploadId }), /不存在/);
  assert.equal((await phone.request("native_upload_chunk", chunk)).received, fileData.length);
  assert.equal((await phone.request("native_upload_chunk", chunk)).received, fileData.length);
  const attachment = await phone.request("native_upload_finish", { uploadId });
  assert.equal(attachment.name, "upload-qa.txt");
  const uploaded = await phone.request("native_run", {
    ...scope,
    requestId: randomUUID(),
    text: "QA_UPLOAD_CHECK",
    uploadIds: [uploadId],
  });
  await phone.request("native_upload_remove", { uploadId });
  await waitFor("uploaded attachment execution", async () => {
    const task = (await phone.request("native_run_status", { runId: uploaded.runId })).tasks[0];
    return task?.status === "completed";
  });
  assert.equal((await trace()).attachmentText, "NATIVE_UPLOAD_TEST");
  const uploadedHistory = await phone.request("native_session_read", {
    sessionId: uploaded.sessionId,
  });
  assert.ok(
    uploadedHistory.messages.some((message) =>
      message.attachments?.some((file) => file.name === "upload-qa.txt"),
    ),
  );
  checks.push(
    "Room-scoped resumable upload is copied into the executing conversation and retained after staging removal",
  );

  const execution = await cli([
    "run",
    "--project",
    project,
    "--agent",
    "fixture",
    "--model",
    "qa-native-model",
    "--resource",
    "resource:qa-skill",
    "--json",
    "/inspect ARGUMENT",
  ]);
  const cliExecution = JSON.parse(execution.stdout);
  assert.equal(cliExecution.result.status, "succeeded");
  assert.equal(cliExecution.project.id, created.id);
  assert.deepEqual(await trace(), {
    expanded: true,
    skill: true,
    role: false,
    mcp: false,
    model: "qa-native-model",
  });
  checks.push(
    "Local CLI reads the same composer catalog and delivers a native model and resource selection",
  );
  const addressed = await cli([
    "run",
    "--project",
    project,
    "--agent",
    "fixture",
    "--role",
    "qa-role",
    "--json",
    "Verify role selection",
  ]);
  assert.equal(JSON.parse(addressed.stdout).result.status, "succeeded");
  assert.equal((await trace()).role, true);
  checks.push("CLI role selection passes the saved role instructions to the executing Agent");
  const modelCatalog = JSON.parse((await cli(["host", "catalog", "--json"])).stdout);
  assert.deepEqual(modelCatalog.profiles, [{ id: "qa-profile", name: "QA saved model" }]);
  const custom = await cli([
    "run",
    "--project",
    project,
    "--agent",
    "fixture",
    "--profile",
    "qa-profile",
    "--json",
    "Verify custom model selection",
  ]);
  const customResult = JSON.parse(custom.stdout).result;
  assert.equal(customResult.status, "succeeded", customResult.text);
  assert.equal((await trace()).model, "qa-saved-model");
  checks.push(
    "CLI resolves a saved model profile without publishing its endpoint or credentials in the catalog",
  );
  const followup = JSON.parse(
    (
      await cli([
        "run",
        "--session",
        JSON.parse(execution.stdout).sessionId,
        "--json",
        "Follow up on the earlier command",
      ])
    ).stdout,
  );
  assert.equal(followup.result.status, "succeeded");
  const history = JSON.parse((await cli(["host", "history", followup.sessionId, "--json"])).stdout);
  assert.ok(
    history.messages.some((m) => m.role === "user" && m.text.includes("/inspect ARGUMENT")),
  );
  assert.ok(history.messages.some((m) => m.role === "user" && m.text.includes("Follow up")));
  assert.equal(history.messages.filter((m) => m.role === "assistant").length, 2);
  const page = JSON.parse(
    (await cli(["host", "history", followup.sessionId, "--limit", "2", "--json"])).stdout,
  );
  const older = JSON.parse(
    (
      await cli([
        "host",
        "history",
        followup.sessionId,
        "--before",
        String(page.before),
        "--limit",
        "2",
        "--json",
      ])
    ).stdout,
  );
  assert.deepEqual(
    [...older.messages, ...page.messages].map((m) => m.id),
    history.messages.map((m) => m.id),
  );
  await assert.rejects(
    secondPhone.request("native_session_read", { sessionId: submission.sessionId }),
    /不属于/,
  );
  checks.push("Multi-turn CLI history retains both completed turns and room ownership is enforced");
  const remoteContinuation = await phone.request("native_run", {
    sessionId: submission.sessionId,
    requestId: randomUUID(),
    text: "Continue the earlier task",
  });
  const status = () => phone.request("native_run_status", { runId: remoteContinuation.runId });
  await waitFor(
    "remote continuation",
    async () => (await status()).tasks[0]?.status === "completed",
  );
  const remoteHistory = await phone.request("native_session_read", {
    sessionId: submission.sessionId,
  });
  assert.equal(remoteHistory.messages.filter((m) => m.role === "assistant").length, 2);
  checks.push("Paired phone can resume the same durable session and read previous results");
  const historyCatalog = await phone.request("native_composer", {
    ...scope,
    sessionId: submission.sessionId,
  });
  const historyReference = historyCatalog.mentions.find(
    (item) => item.kind === "message" && item.name.startsWith("/inspect ARGUMENT"),
  );
  assert.ok(historyReference);
  await assert.rejects(
    secondPhone.request("native_composer", { ...scope, sessionId: submission.sessionId }),
    /不属于/,
  );
  const quoted = await phone.request("native_run", {
    sessionId: submission.sessionId,
    requestId: randomUUID(),
    text: "QA_HISTORY_CHECK",
    mentionIds: [historyReference.id],
  });
  await waitFor(
    "quoted message execution",
    async () =>
      (await phone.request("native_run_status", { runId: quoted.runId })).tasks[0]?.status ===
      "completed",
  );
  assert.equal((await trace()).historyReference, true);
  checks.push(
    "History references are resolved from the owned conversation and included as quoted context",
  );
  const teamTask = await phone.request("native_run", {
    ...scope,
    requestId: randomUUID(),
    mode: "team",
    text: "CASE:simpletext inspect notes.md",
  });
  const teamResult = await waitFor(
    "native team completion",
    async () => {
      const value = (await phone.request("native_run_status", { runId: teamTask.runId })).tasks[0];
      if (value?.status === "error" || value?.status === "waiting" || value?.status === "paused")
        throw Error(JSON.stringify(value));
      return value?.status === "completed" && value;
    },
    90000,
  );
  assert.match(teamResult.result.text, /HEADLESS_TEAM_NOTE/);
  const teamHistory = await phone.request("native_session_read", { sessionId: teamTask.sessionId });
  assert.ok(
    teamHistory.messages.some(
      (message) => message.role === "assistant" && message.text.includes("HEADLESS_TEAM_NOTE"),
    ),
  );
  assert.ok(
    teamResult.team.tasks.some((task) => task.phase === "plan" && task.status === "completed"),
  );
  assert.ok(
    teamResult.team.tasks.some((task) => task.phase === "review" && task.status === "completed"),
  );
  checks.push(
    "Native team coordinator plans work, independent reviewer validates it and delivers the actual project result",
  );
  if (standalone) {
    const ordinaryAssistant = await desktop.request("lumo_open");
    assert.equal((await phone.request("lumo_open")).id, ordinaryAssistant.id);
    const send = {
      sessionId: ordinaryAssistant.id,
      clientMessageId: randomUUID(),
      text: "HEADLESS_ASSISTANT_ORDINARY_QA",
    };
    await phone.request("send_message", send);
    await waitFor("normal Assistant turn without a project", async () => {
      const snapshot = await desktop.request("snapshot", { sessionId: ordinaryAssistant.id });
      const parent = snapshot.sessions.find((session) => session.id === ordinaryAssistant.id);
      assert.equal(parent.kind, "lumo");
      assert.equal(parent.workspaceId, "");
      return parent.messages.some((item) =>
        item.text.includes("HEADLESS_ORDINARY_ASSISTANT_READY"),
      );
    });
    checks.push(
      "The regular Assistant opens without a project and answers through the same tool protocol",
    );
  }
  {
    const input = {
      ...scope,
      requestId: randomUUID(),
      mode: "assistant",
      text: "HEADLESS_ASSISTANT_QA",
    };
    const assistant = await phone.request("native_run", input);
    assert.equal((await phone.request("native_run", input)).runId, assistant.runId);
    await assert.rejects(
      secondPhone.request("native_assistant_work", { sessionId: assistant.sessionId }),
      /不属于/,
    );
    await waitFor(
      "assistant delegated work",
      async () => {
        const work = await phone.request("native_assistant_work", {
          sessionId: assistant.sessionId,
        });
        const parent = (await phone.request("native_run_status", { runId: assistant.runId }))
          .tasks[0];
        if (parent?.status === "error" || parent?.status === "failed")
          throw Error(JSON.stringify({ parent, work }));
        if (parent?.status === "approval") {
          for (const approval of parent.approvals) {
            await phone.request("native_approval", {
              id: assistant.id,
              runId: approval.runId,
              approvalId: approval.id,
              allow: true,
            });
          }
        }
        return work.items.some(
          (item) => item.title === "Headless child QA" && item.status === "succeeded",
        );
      },
      90000,
    );
    await waitFor(
      "Assistant receives the child result and continues",
      async () =>
        (
          await phone.request("native_session_read", { sessionId: assistant.sessionId })
        ).messages.some((message) => message.text.includes("HEADLESS_ASSISTANT_COMPLETE")),
      90000,
    );
    checks.push(
      "Assistant delegates a real child, receives the durable result, reuses the request receipt and rejects another pair's native read",
    );
  }
  const goal = JSON.parse(
    (await cli(["run", "--project", project, "--agent", "fixture", "--json", "QA_GOAL /goal"]))
      .stdout,
  );
  assert.equal(goal.status, "completed", JSON.stringify(goal));
  assert.match(goal.result.text, /QA_GOAL_COMPLETE/);
  const goalHistory = JSON.parse((await cli(["host", "history", goal.sessionId, "--json"])).stdout);
  assert.ok(
    goalHistory.messages.some(
      (message) => message.role === "assistant" && message.text.includes("QA_GOAL_COMPLETE"),
    ),
  );
  const loop = JSON.parse(
    (await cli(["run", "--project", project, "--agent", "fixture", "--json", "/loop 10s QA_LOOP"]))
      .stdout,
  );
  assert.equal(loop.conversation.executionKind, "loop");
  await waitFor("first loop turn", async () => {
    const status = JSON.parse((await cli(["host", "task-status", loop.runId, "--json"])).stdout);
    return status.execution?.iterations >= 1;
  });
  await cli(["host", "cancel", loop.id, "--json"]);
  assert.equal(
    JSON.parse((await cli(["host", "task-status", loop.runId, "--json"])).stdout).status,
    "paused",
  );
  await cli(["host", "resume", loop.id, "--json"]);
  await cli(["host", "end", loop.id, "--json"]);
  assert.equal(
    JSON.parse((await cli(["host", "task-status", loop.runId, "--json"])).stdout).status,
    "cancelled",
  );
  checks.push("Native /goal completes and /loop supports durable pause, resume and end");
  const chat = spawn(binary, ["chat", "--session", followup.sessionId], {
    env: { ...process.env, LUMO_HOST_DATA_ROOT: root },
  });
  let chatText = "";
  chat.stdout.on("data", (chunk) => (chatText += chunk));
  chat.stderr.on("data", (chunk) => (chatText += chunk));
  chat.stdin.end("/model default\nTerminal conversation follow-up\n/history\n/exit\n");
  assert.deepEqual(await once(chat, "exit"), [0, null], chatText);
  assert.match(chatText, /RECOVERY_COMPLETE/);
  assert.match(chatText, /Terminal conversation follow-up/);
  assert.equal((await trace()).model, undefined);
  checks.push(
    "Interactive CLI restores a session, resets model selection, sends another turn and displays history",
  );
  // Use the public conversation protocol from both controllers while the
  // execution machine keeps its workbench hidden.
  const ordinary = join(temporary, "Ordinary project");
  await mkdir(ordinary);
  const selected = await phone.request("select_project", { path: ordinary });
  assert.equal(selected.workspace.name, "Ordinary project");
  const file = join(ordinary, "notes.md");
  await writeFile(file, "Project selection fixture\n");
  const [fromPhone, fromDesktop] = await Promise.all([
    phone.request("select_project", { path: file }),
    desktop.request("select_project", { path: file }),
  ]);
  assert.deepEqual(fromPhone.workspace, fromDesktop.workspace);
  assert.notEqual(fromPhone.workspace.id, selected.workspace.id);
  assert.deepEqual(fromPhone.workspace, { id: fromPhone.workspace.id, name: "notes.md" });
  checks.push(
    "File and directory project selections retain distinct IDs and concurrent picks reuse the same file project",
  );
  const desktopView = await desktop.request("snapshot");
  assert.ok(desktopView.workspaces.some((workspace) => workspace.id === selected.workspace.id));
  assert.ok(desktopView.roles.some((role) => role.id === "qa-role"));
  assert.ok(desktopView.capabilities.includes(standalone ? "workbench_conversations_v1" : "lumo"));
  const standard = await phone.request("new_session", {
    clientSessionId: randomUUID(),
    workspaceId: selected.workspace.id,
    mode: "single",
    agentId: "fixture",
  });
  const normalMessageId = randomUUID();
  const normalMessage = {
    sessionId: standard.id,
    clientMessageId: normalMessageId,
    text: "Ordinary conversation in the background",
  };
  const receipt = await phone.request("send_message", normalMessage);
  if (standalone) {
    assert.match(receipt.runId, /^remote-run-.+/);
    assert.deepEqual(receipt, {
      ok: true,
      accepted: true,
      replayed: false,
      sessionId: standard.id,
      runId: receipt.runId,
      project: { id: selected.workspace.id, name: selected.workspace.name },
      roleId: null,
      roleName: null,
      roleExecution: null,
      lumoDispatchRoleId: null,
    });
    assert.deepEqual(await phone.request("send_message", normalMessage), {
      ...receipt,
      replayed: true,
    });
  } else {
    assert.deepEqual(receipt, { ok: true });
  }
  const view = async (controller) =>
    (await controller.request("snapshot", { sessionId: standard.id })).sessions.find(
      (session) => session.id === standard.id,
    );
  await waitFor("ordinary conversation from both devices", async () => {
    const states = await Promise.all([view(phone), view(desktop)]);
    return states.every((session) =>
      session?.messages.some(
        (message) => message.status === "completed" && message.text.includes("RECOVERY_COMPLETE"),
      ),
    );
  });
  const listedSessions = JSON.parse((await cli(["host", "sessions", "--json"])).stdout);
  assert.ok(listedSessions.sessions.some((session) => session.id === standard.id));
  const localHistory = JSON.parse((await cli(["host", "history", standard.id, "--json"])).stdout);
  assert.ok(localHistory.messages.some((message) => message.id === normalMessageId));
  await assert.rejects(phone.request("native_session_read", { sessionId: standard.id }), /不属于/);
  const continued = JSON.parse(
    (await cli(["run", "--session", standard.id, "--json", "Continue from the local CLI"])).stdout,
  );
  assert.equal(continued.sessionId, standard.id);
  assert.equal(continued.status, "completed");
  await waitFor("CLI turn in the same remote workbench conversation", async () => {
    const sessions = await Promise.all([view(phone), view(desktop)]);
    return sessions.every((session) =>
      session?.messages.some((message) => message.text.includes("Continue from the local CLI")),
    );
  });
  checks.push("The local CLI lists, reads and continues the same session used by both controllers");
  if (standalone) {
    for (const capability of [
      "session_agent",
      "session_reasoning",
      "session_permission",
      "session_mode",
    ]) {
      assert.ok(desktopView.capabilities.includes(capability));
    }
    const sessionId = standard.id;
    const catalog = await desktop.request("agent_models", {
      sessionId,
      agentId: "fixture",
      providerInstanceId: null,
      reasoningModel: null,
    });
    assert.ok(catalog.profiles.some(({ id }) => id === "qa-profile"));
    const projectlessCatalog = await desktop.request("agent_models", {
      agentId: "fixture",
      workspaceId: "",
      providerInstanceId: null,
    });
    assert.ok(projectlessCatalog.profiles.some(({ id }) => id === "qa-profile"));
    await desktop.request("set_session_agent", {
      sessionId,
      agentId: "fixture",
      providerInstanceId: null,
      profileId: "qa-profile",
      nativeModel: null,
      reasoningEffort: null,
    });
    assert.equal((await view(desktop)).profileId, "qa-profile");
    const model = { sessionId, agentId: "fixture", nativeModel: "qa-native-model" };
    await assert.rejects(
      phone.request("set_session_agent", {
        ...model,
        reasoningEffort: "unknown-effort",
      }),
      /思考深度/,
    );
    await assert.rejects(
      desktop.request("set_session_agent", {
        ...model,
        profileId: "qa-profile",
      }),
      /请选择一个模型/,
    );
    await assert.rejects(
      desktop.request("set_session_agent", {
        ...model,
        providerInstanceId: "other-provider-instance",
      }),
      /账号实例不可用/,
    );
    await assert.rejects(
      phone.request("set_session_permission", {
        sessionId,
        mode: "unsupported",
      }),
      /访问权限无效/,
    );
    await desktop.request("set_session_agent", { ...model, reasoningEffort: "high" });
    await phone.request("set_session_agent", model);
    await phone.request("set_session_permission", { sessionId, mode: "auto" });
    const settings = await view(desktop);
    assert.equal(settings.nativeModel, "qa-native-model");
    assert.equal(settings.reasoningEffort, "high");
    assert.equal(settings.permissionMode, "auto");
    const environment = await desktop.request("session_environment", { sessionId });
    assert.equal(environment.project.id, selected.workspace.id);
    assert.equal(environment.executor.model, "qa-native-model");
    assert.equal(environment.permissionMode, "auto");
    const result = JSON.parse(
      (await cli(["run", "--session", sessionId, "--json", "QA_SESSION_SETTINGS from CLI"])).stdout,
    );
    assert.equal(result.status, "completed", result.result?.text);
    assert.equal((await trace()).model, "qa-native-model");
    assert.equal((await trace()).effort, "high");
    assert.equal((await trace()).approvalPolicy, "on-request");
    const { text } = await phone.request("get_message", { sessionId, messageId: normalMessageId });
    assert.equal(text, "Ordinary conversation in the background");
    const reply = (await view(desktop)).messages.at(-1);
    const block = await desktop.request("get_message", {
      sessionId,
      messageId: reply.id,
      blockId: reply.blocks[0].id,
    });
    assert.deepEqual(
      { text: block.text, nextOffset: block.nextOffset },
      {
        text: "RECOVERY_COMPLETE",
        nextOffset: null,
      },
    );
    assert.deepEqual(await desktop.request("execution_state", { sessionId }), {
      busy: false,
      executionToken: result.runId,
      status: "completed",
    });
    await phone.request("configure_session", { sessionId, mode: "team", roleIds: ["qa-role"] });
    assert.equal((await view(desktop)).mode, "team");
    await desktop.request("configure_session", { sessionId, mode: "single" });
    assert.equal((await view(phone)).mode, "single");
    await phone.request("set_session_permission", { sessionId, mode: "ask" });
    checks.push(
      "Desktop and phone update the same model, effort and permissions, and CLI applies the selected settings to the actual Agent",
    );
  }
  await phone.request("send_message", {
    sessionId: standard.id,
    clientMessageId: randomUUID(),
    text: "APPROVE_REMOTE",
  });
  const approval = await waitFor("approval through the ordinary remote protocol", async () =>
    (await view(phone))?.messages.find(
      (message) => message.status === "approval" && message.approval,
    ),
  );
  await desktop.request("respond_approval", {
    sessionId: standard.id,
    messageId: approval.id,
    approvalId: approval.approval.id,
    allow: true,
  });
  await waitFor("approval result in the original conversation", async () =>
    (await view(phone))?.messages.some((message) =>
      message.text.includes("REMOTE_APPROVAL_ACCEPTED"),
    ),
  );
  checks.push(
    "The background workbench receives an ordinary approval on mobile and applies the desktop controller response",
  );
  {
    const assistantView = await phone.request("lumo_open");
    const assistantSnapshot = await desktop.request("snapshot", { sessionId: assistantView.id });
    assert.equal(
      assistantSnapshot.sessions.find((session) => session.id === assistantView.id)?.kind,
      "lumo",
    );
    assert.equal((await desktop.request("lumo_open")).id, assistantView.id);
    checks.push("Both controllers open the same ordinary Assistant conversation");
  }
  if (standalone) {
    const work = (device, command, args = {}) =>
      device.request("desktop_workspace", { sessionId: standard.id, command, args });
    await writeFile(join(ordinary, "remote.txt"), "before remote edit");
    assert.ok(
      (await work(desktop, "list_workspace_files")).some((file) => file.name === "remote.txt"),
    );
    assert.equal(
      (await work(phone, "read_preview_page", { path: "remote.txt", text: true })).data,
      "before remote edit",
    );
    await work(desktop, "write_workspace_file", {
      path: "remote.txt",
      content: "edited from the controller",
    });
    assert.equal(
      await readFile(join(ordinary, "remote.txt"), "utf8"),
      "edited from the controller",
    );
    await assert.rejects(
      work(phone, "read_preview_page", { path: "../host/workspace.json" }),
      /超出/,
    );
    await assert.rejects(
      work(desktop, "write_workspace_file", {
        path: join(root, "workspace.json"),
        content: "outside the workspace",
      }),
      /超出/,
    );
    checks.push(
      "The ordinary desktop workspace protocol lists, pages and edits files within the saved session workspace",
    );

    const outside = join(temporary, "linked report.md");
    const external = "Verified draft\n".repeat(15000);
    await writeFile(outside, external);
    const deliverySession = (
      await phone.request("new_session", {
        clientSessionId: randomUUID(),
        workspaceId: selected.workspace.id,
        mode: "single",
        agentId: "fixture",
      })
    ).id;
    await phone.request("send_message", {
      sessionId: deliverySession,
      clientMessageId: randomUUID(),
      text: `QA_LINKED_ARTIFACT ${outside}`,
    });
    const normalized = outside.replaceAll("\\", "/");
    const delivered = await waitFor("linked delivery in the normal conversation", async () => {
      const state = (
        await desktop.request("snapshot", { sessionId: deliverySession })
      ).sessions.find((session) => session.id === deliverySession);
      return state?.messages.find((message) =>
        message.artifacts?.some((file) => file.path === normalized),
      );
    });
    await assert.rejects(work(phone, "read_preview_page", { path: outside }), /超出/);
    const artifact = (device, args = {}) =>
      device.request("get_message_artifact", {
        sessionId: deliverySession,
        messageId: delivered.id,
        path: outside,
        offset: 0,
        format: "text",
        ...args,
      });
    const first = await artifact(phone);
    assert.ok(first.nextOffset > 0);
    const second = await artifact(desktop, { offset: first.nextOffset });
    assert.equal(first.data + second.data, external);
    await assert.rejects(artifact(phone, { path: join(root, "workspace.json") }), /产物|数据/);
    await assert.rejects(artifact(phone, { messageId: randomUUID() }), /消息/);
    assert.ok(
      (
        await desktop.request("desktop_workspace", {
          sessionId: deliverySession,
          command: "list_session_artifacts",
          args: { paths: [outside], runId: delivered.runId, artifactMessageId: delivered.id },
        })
      ).some((entry) => entry.size === Buffer.byteLength(external)),
    );
    checks.push(
      "Paired controllers list and page an explicitly delivered external file and reject unrelated files or message IDs",
    );

    const proposal = {
      idempotencyKey: randomUUID(),
      draft: {
        title: "Relay shared task inbox",
        instruction: "Run the ordinary acceptance fixture",
        workspaceId: created.id,
        agentId: "fixture",
        automation: { roleMode: "direct" },
      },
    };
    const item = await desktop.request("task_inbox_submit", { proposal });
    assert.equal((await phone.request("task_inbox_submit", { proposal })).id, item.id);
    assert.ok((await phone.request("task_inbox_list")).items.some((entry) => entry.id === item.id));
    const start = { id: item.id, revision: item.revision, draft: proposal.draft };
    const running = await phone.request("task_inbox_start", start);
    await assert.rejects(desktop.request("task_inbox_start", start), /任务已更新/);
    assert.equal(
      (await desktop.request("task_inbox_get", { id: running.id })).runId,
      running.runId,
    );
    const review = await waitFor("shared task inbox review result", async () => {
      const item = await desktop.request("task_inbox_get", { id: running.id });
      if (item.executionStatus === "error") throw Error(JSON.stringify(item));
      return item.stage === "review" && item;
    });
    await waitFor("task inbox delivers its review notification", () =>
      taskNoticeDeliveries.find(({ title }) => title?.includes(proposal.draft.title)),
    );
    checks.push("Server sends a task review notification to the configured HTTP channel");
    const failureDraft = {
      ...proposal.draft,
      title: "Relay approval and failure notice",
      instruction: "APPROVE_REMOTE QA_TASK_NOTICE_FAILURE",
    };
    const failureTask = await phone.request("task_inbox_submit", {
      proposal: { idempotencyKey: randomUUID(), draft: failureDraft },
    });
    const pendingTask = await phone.request("task_inbox_start", {
      id: failureTask.id,
      revision: failureTask.revision,
      draft: failureDraft,
    });
    const pendingApproval = await waitFor("task notice requesting operator approval", async () => {
      const state = await phone.request("snapshot", { sessionId: pendingTask.sessionId });
      const message = state.sessions
        .find(({ id }) => id === pendingTask.sessionId)
        ?.messages.find(({ approval }) => approval);
      return (
        message &&
        taskNoticeDeliveries.some(
          ({ title }) =>
            title?.includes(failureDraft.title) &&
            /需要处理执行请求|Approval requested/.test(title),
        ) &&
        message
      );
    });
    await desktop.request("respond_approval", {
      sessionId: pendingTask.sessionId,
      messageId: pendingApproval.id,
      approvalId: pendingApproval.approval.id,
      allow: true,
    });
    await waitFor("task failure notice after remote authorization", () =>
      taskNoticeDeliveries.some(
        ({ title }) =>
          title?.includes(failureDraft.title) && /执行异常待处理|Run needs attention/.test(title),
      ),
    );
    checks.push(
      "The task center sends an approval notice, accepts remote approval and sends a separate failure notice",
    );
    const references = await phone.request("task_inbox_note_catalog", { id: review.id });
    const sources = references.sources.filter((source) => source.id.startsWith("workspace-files:"));
    assert.equal(sources.length, 1);
    const searchArgs = {
      id: review.id,
      sourceId: sources[0].id,
      query: "notes",
      offset: 0,
      limit: 10,
    };
    const files = await desktop.request("task_inbox_note_mentions", searchArgs);
    assert.ok(files.some((file) => file.name === "notes.md"));
    await assert.rejects(
      phone.request("task_inbox_note_mentions", {
        ...searchArgs,
        sourceId: "workspace-files:/tmp",
      }),
      /来源/,
    );
    const note = {
      id: randomUUID(),
      text: "Verified by the paired phone",
      mentionIds: [files[0].id],
    };
    await phone.request("task_inbox_note_save", { id: review.id, note });
    const timeline = await desktop.request("task_inbox_timeline", { id: review.id });
    assert.ok(JSON.stringify(timeline).includes(note.text));
    const action = {
      id: review.id,
      runId: review.runId,
      revision: (await desktop.request("task_inbox_get", { id: review.id })).revision,
      commandId: randomUUID(),
      action: "accept",
      note: "Verified on both controllers",
    };
    const done = await desktop.request("task_inbox_action", { request: action });
    assert.equal(done.stage, "done");
    assert.equal(
      (await phone.request("task_inbox_action", { request: action })).revision,
      done.revision,
    );
    checks.push(
      "Task center shares idempotent creation, rejection of stale duplicate starts, timeline notes, and review across the two controllers",
    );

    const checkpointProject = join(temporary, "Checkpoint project");
    await mkdir(checkpointProject);
    await writeFile(join(checkpointProject, "notes.md"), "before checkpoint\n");
    await writeFile(join(checkpointProject, "deleted.txt"), "restore me\n");
    const git = (...args) => promisify(execFile)("git", args, { cwd: checkpointProject });
    await git("init");
    await git("add", ".");
    await git(
      "-c",
      "user.name=Lumo QA",
      "-c",
      "user.email=qa@example.test",
      "commit",
      "-m",
      "baseline",
    );
    const checkpointSelection = await desktop.request("select_project", {
      path: checkpointProject,
    });
    const source = await desktop.request("new_session", {
      clientSessionId: randomUUID(),
      workspaceId: checkpointSelection.workspace.id,
      mode: "single",
      agentId: "codex",
      providerInstanceId: checkpointInstance,
    });
    await desktop.request("send_message", {
      sessionId: source.id,
      clientMessageId: randomUUID(),
      text: "Change the fixture files",
    });
    const sourceSnapshot = await waitFor("checkpoint provider output", async () => {
      const snapshot = await desktop.request("snapshot", { sessionId: source.id });
      const session = snapshot.sessions.find((item) => item.id === source.id);
      if (session?.status === "error") {
        const { stdout } = await cli(["host", "task-status", session.resultRunId, "--json"]);
        throw Error(stdout);
      }
      return session?.status === "completed" && session;
    });
    const checkpoint = (device, command, extra = {}) =>
      device.request("desktop_workspace", {
        sessionId: source.id,
        command: "task_checkpoint_" + command,
        args: { runId: sourceSnapshot.resultRunId, ...extra },
      });
    const captures = await waitFor("after checkpoint", async () => {
      const result = await checkpoint(phone, "list");
      return result.length === 2 && result;
    });
    assert.ok(
      captures.every((record) => record.state === "captured"),
      JSON.stringify(captures.map(({ phase, state, reason }) => ({ phase, state, reason }))),
    );
    const file = await checkpoint(phone, "file", { path: "notes.md" });
    assert.equal(file.before, "before checkpoint\n");
    assert.match(file.after, /Agent 更新/);
    const preflight = await checkpoint(desktop, "preflight");
    assert.equal(preflight.conversationReady, true, JSON.stringify(preflight));
    const savedCursor = JSON.parse(
      await readFile(join(root, "workspace.json"), "utf8"),
    ).hostEventCursor;
    const id = randomUUID();
    const applied = await checkpoint(desktop, "restore", {
      id,
      fingerprint: preflight.fingerprint,
    });
    assert.equal(applied.phase, "files-applied");
    assert.equal(
      await readFile(join(checkpointProject, "notes.md"), "utf8"),
      "before checkpoint\n",
    );
    await assert.rejects(
      checkpoint(phone, "resolve", { id: randomUUID(), action: "publish" }),
      /不存在/,
    );
    const published = await checkpoint(phone, "resolve", { id, action: "publish" });
    assert.equal(published.completed, true);
    assert.equal(published.branchSessionId, applied.branchSessionId);
    assert.equal(
      (await checkpoint(desktop, "resolve", { id, action: "publish" })).branchSessionId,
      published.branchSessionId,
    );
    const checkpointLog = (await readFile(join(temporary, "checkpoint.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.deepEqual(
      checkpointLog.map((record) => record.kind),
      ["turn", "fork"],
    );
    const restored = await phone.request("snapshot", { sessionId: published.branchSessionId });
    assert.ok(restored.sessions.some((session) => session.id === published.branchSessionId));
    const saved = JSON.parse(await readFile(join(root, "workspace.json"), "utf8"));
    assert.equal(
      saved.hostEventCursor,
      savedCursor,
      "publishing a restore cannot consume the desktop renderer's unread events",
    );
    const continued = JSON.parse(
      (
        await cli([
          "run",
          "--session",
          published.branchSessionId,
          "--json",
          "Continue the restored conversation",
        ])
      ).stdout,
    );
    assert.equal(continued.status, "completed", JSON.stringify(continued));
    checks.push(
      "Two paired controllers inspect, restore and publish a Git checkpoint, and the local CLI continues the verified native branch",
    );
  }
  const description = JSON.parse((await cli(["host", "status", "--json"])).stdout);
  assert.equal(description.windowVisible, false);
  if (process.platform === "linux") assert.equal(description.privateDisplay, !standalone);
  const owners = await Promise.all([
    cli(["connect", "--json"]),
    cli(["host", "start", "--json"]),
    cli(["host", "start", "--foreground", "--json"]),
  ]);
  assert.ok(owners.every((result) => JSON.parse(result.stdout).pid === description.pid));
  checks.push("Phone and desktop RPC create a project, send and read one ordinary conversation");
  checks.push("Repeated detached and foreground CLI starts reuse the same instance");
  if (process.platform === "darwin" && !standalone) {
    await cli([]);
    await waitFor(
      "existing workbench activation",
      async () => JSON.parse((await cli(["host", "status", "--json"])).stdout).windowVisible,
    );
    assert.equal(JSON.parse((await cli(["host", "status", "--json"])).stdout).pid, host.pid);
    assert.ok((await view(phone)).messages.some((message) => message.id === normalMessageId));
    checks.push(
      "Reopening the desktop reveals the same process and preserves the connected conversation",
    );
  }
  if (standalone) {
    const local = async (...args) => JSON.parse((await cli([...args, "--json"])).stdout);
    const jsonInput = async (name, value) => {
      const file = join(temporary, name + ".json");
      await writeFile(file, JSON.stringify(value), { mode: 0o600 });
      return file;
    };
    const hook = await jsonInput("schedule-hook", {
      id: "qa-schedule-hook",
      name: "QA schedule webhook",
      kind: "webhook",
      enabled: true,
      config: { webhookUrl: notificationURL, token: "qa-notification-token" },
    });
    const notification = await local("host", "notifications", "save", "--file", hook);
    assert.deepEqual(notification.configuredSecrets.sort(), ["token", "webhookUrl"]);
    assert.deepEqual(notification.config, {});
    const imported = await jsonInput("requirements-native", {
      id: "lumo.requirements",
      name: "Requirements",
      apiVersion: 1,
      permissions: ["agent.tools", "requirements.read", "requirements.write"],
      contributes: {
        tools: [
          {
            name: "requirements_create",
            method: "requirements.create",
            description: "Create a requirement",
            inputSchema: {
              type: "object",
              properties: { title: { type: "string" }, commandId: { type: "string" } },
              required: ["title", "commandId"],
              additionalProperties: false,
            },
          },
          {
            name: "requirements_get",
            method: "requirements.get",
            description: "Read a requirement",
            inputSchema: {
              type: "object",
              properties: { id: { type: "string" } },
              required: ["id"],
              additionalProperties: false,
            },
          },
        ],
      },
    });
    assert.equal((await local("host", "plugin", "import", "--file", imported)).enabled, false);
    await local("host", "plugin", "enable", "lumo.requirements");
    const readOnlyBackend = async (id, name, permission, method, properties = {}) => {
      const file = await jsonInput(name, {
        id,
        name,
        apiVersion: 1,
        permissions: ["agent.tools", permission],
        contributes: {
          tools: [
            {
              name: "context",
              method,
              description: "Inspect backend context",
              inputSchema: { type: "object", properties, additionalProperties: false },
            },
          ],
        },
      });
      await local("host", "plugin", "import", "--file", file);
      await local("host", "plugin", "enable", id);
    };
    await readOnlyBackend("lumo.git-workspace", "Git native", "git.read", "git.context", {
      refresh: { type: "boolean" },
    });
    await readOnlyBackend("lumo.deploy", "Deployment native", "deploy.read", "deploy.context");
    const publisherManifest = await jsonInput("publisher", {
      id: "qa.concierge-push",
      name: "QA Event Publisher",
      apiVersion: 1,
      permissions: ["concierge.push"],
    });
    assert.equal(
      (await local("host", "plugin", "import", "--file", publisherManifest)).enabled,
      false,
    );
    const wakeFile = await jsonInput("plugin-event", {
      idempotencyKey: "native-server-wake",
      mode: "wake",
      title: "Inspect event",
      text: "PLUGIN_PUSH_NATIVE_QA",
      workspaceIds: [created.id],
    });
    const wake = ["host", "plugin", "push", "qa.concierge-push", "--file", wakeFile];
    await assert.rejects(local(...wake), /未启用|已停用/);
    await local("host", "plugin", "enable", "qa.concierge-push");
    await assert.rejects(local(...wake), /未开启/);
    assert.equal((await local("host", "plugin", "list")).allowPluginWake, false);

    const schedule = (device, action, revision, extra = {}) =>
      device.request("schedule_action", { id: scheduleId, action, revision, ...extra });
    const draft = {
      name: "Shared schedule",
      prompt: "Scheduled workbench turn",
      workspaceId: created.id,
      agentId: "fixture",
      profileId: "",
      permissionMode: "ask",
      frequency: "interval",
      notificationChannelIds: ["qa-schedule-hook"],
      intervalMinutes: 30,
      time: "",
    };
    const plan = await schedule(phone, "create", undefined, { draft });
    assert.equal((await schedule(desktop, "create", undefined, { draft })).id, plan.id);
    await assert.rejects(
      schedule(desktop, "create", undefined, {
        draft: { ...draft, prompt: "Changed creation" },
      }),
      /不同/,
    );
    await assert.rejects(schedule(desktop, "save", "stale", { draft }), /更新/);
    assert.ok(
      (await desktop.request("schedule_list", { preview: true })).items.some(
        (item) => item.id === plan.id && item.prompt === draft.prompt,
      ),
    );
    const launched = await schedule(desktop, "run", plan.revision);
    assert.equal(launched.runs.length, 1);
    assert.equal(launched.nextRun, plan.nextRun);
    await assert.rejects(schedule(phone, "run", plan.revision), /更新/);
    const complete = await waitFor("scheduled workbench result", async () => {
      const current = await phone.request("schedule_get", { id: plan.id });
      if (current.runs[0].status === "error") throw Error(JSON.stringify(current.runs[0]));
      return current.runs[0].status === "completed" && current;
    });
    const result = await phone.request("schedule_result", {
      id: plan.id,
      runId: complete.runs[0].id,
    });
    assert.equal(result.text, "RECOVERY_COMPLETE");
    const history = JSON.parse((await cli(["host", "history", result.sessionId, "--json"])).stdout);
    assert.ok(history.messages.some((message) => message.text === draft.prompt));
    await waitFor("durable webhook receipt", async () => {
      const fresh = await phone.request("schedule_get", { id: plan.id });
      return fresh.runs[0]?.notification?.state === "sent";
    });
    await waitFor("webhook receiver recorded the delivery", () => hookDeliveries.length > 0);
    assert.equal(hookDeliveries.length, 1);
    assert.match(hookDeliveries[0].text, /RECOVERY_COMPLETE/);
    const runs = await desktop.request("schedule_runs", { id: plan.id, offset: 0 });
    assert.equal(runs.total, 1);
    assert.equal(runs.items[0].clearable, true);
    assert.equal(
      (
        await schedule(phone, "clear-selected", undefined, {
          runIds: [complete.runs[0].id],
        })
      ).clearedRuns,
      1,
    );
    assert.equal((await desktop.request("schedule_get", { id: plan.id })).runsTotal, 0);
    assert.equal((await desktop.request("schedule_preferences", { days: 7 })).days, 7);
    assert.equal((await phone.request("schedule_preferences")).days, 7);
    assert.deepEqual(
      (await phone.request("schedule_channels")).sort((a, b) => a.id.localeCompare(b.id)),
      [
        { id: "qa-schedule-hook", name: "QA schedule webhook", kind: "webhook", enabled: true },
        { id: "qa-task-hook", name: "QA Task webhook", kind: "webhook", enabled: true },
      ],
    );
    checks.push(
      "Standalone schedules send a real HTTP webhook and expose only channel metadata and delivery receipts",
    );
    checks.push(
      "Paired workbenches share calendar plans, single manual submission, result paging, and history cleanup",
    );
    const inboxPlan = await phone.request("schedule_action", {
      id: randomUUID(),
      action: "create",
      draft: {
        ...draft,
        agentId: "assistant-fixture",
        permissionMode: "full",
        notificationChannelIds: [],
        name: "Scheduled inbox proposal",
        prompt: "SERVER_SCHEDULE_INBOX_QA",
        outputTarget: "task-inbox",
      },
    });
    const inboxRun = await desktop.request("schedule_action", {
      id: inboxPlan.id,
      revision: inboxPlan.revision,
      action: "run",
    });
    await waitFor("scheduled proposal via Server MCP", async () => {
      const plan = await desktop.request("schedule_get", { id: inboxPlan.id });
      if (plan.runs[0]?.status === "error") {
        throw Error(
          JSON.stringify(
            await desktop.request("schedule_result", {
              id: inboxPlan.id,
              runId: inboxRun.runs[0].id,
            }),
          ),
        );
      }
      return plan.runs[0]?.status === "completed";
    });
    const proposals = (await phone.request("task_inbox_list")).items.filter(
      (item) => item.title === "Scheduled verification follow-up",
    );
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].state, "pending");
    checks.push(
      "Scheduled MCP output can only propose pending tasks and a duplicate proposal returns the existing item",
    );
    await promisify(execFile)("git", ["init"], { cwd: project });
    const management = await phone.request("schedule_action", {
      id: randomUUID(),
      action: "create",
      draft: {
        ...draft,
        name: "MCP management QA",
        prompt: "SERVER_MANAGEMENT_QA",
        agentId: "assistant-fixture",
        permissionMode: "full",
        notificationChannelIds: [],
      },
    });
    const managed = await desktop.request("schedule_action", {
      id: management.id,
      revision: management.revision,
      action: "run",
    });
    const managementResult = await waitFor(
      "Server MCP management and native requirements",
      async () => {
        const plan = await desktop.request("schedule_get", { id: management.id });
        if (!["completed", "error"].includes(plan.runs[0]?.status)) return false;
        const result = await desktop.request("schedule_result", {
          id: management.id,
          runId: managed.runs[0].id,
        });
        if (plan.runs[0].status === "error") {
          const { DatabaseSync } = await import("node:sqlite");
          const db = new DatabaseSync(join(root, "host-runtime/host.sqlite"), { readOnly: true });
          try {
            const events = db
              .prepare("SELECT kind,data FROM host_events WHERE command_id=? AND kind='agent.done'")
              .all(managed.runs[0].id);
            throw Error(JSON.stringify({ result, events }));
          } finally {
            db.close();
          }
        }
        return result;
      },
    );
    assert.match(managementResult.text, /^SERVER_MANAGEMENT_OK /);
    const createdByAgent = await phone.request("schedule_get", {
      id: managementResult.text.split(" ")[1],
    });
    assert.equal(createdByAgent.name, "Edited on Server");
    assert.equal(createdByAgent.enabled, false);
    checks.push(
      "Agent MCP uses Server schedule revisions and manages scoped resources and calls native requirements, Git, and deployment plugins",
    );

    await local("host", "plugin", "wake", "on");
    const event = await local(...wake);
    assert.ok(event.runId);
    assert.equal((await local(...wake)).deduplicated, true);
    const conciergeApprovals = new Set();
    const conciergeResult = await waitFor("plugin wakes the Server concierge", async () => {
      const view = await desktop.request("snapshot", { sessionId: event.sessionId });
      const session = view.sessions.find(({ id }) => id === event.sessionId);
      const approval = session?.messages.find(
        (message) =>
          message.status === "approval" &&
          message.approval &&
          !conciergeApprovals.has(message.approval.id),
      );
      if (approval) {
        conciergeApprovals.add(approval.approval.id);
        await phone.request("respond_approval", {
          sessionId: event.sessionId,
          messageId: approval.id,
          approvalId: approval.approval.id,
          allow: conciergeApprovals.size > 1,
        });
      }
      return session?.messages.find((message) => /^PLUGIN_PUSH_NATIVE_OK /.test(message.text));
    });
    assert.equal(conciergeApprovals.size, 4);
    const conciergePlan = await phone.request("schedule_get", {
      id: conciergeResult.text.split(" ")[1],
    });
    assert.equal(conciergePlan.name, "Plan from Server concierge");
    assert.equal(conciergePlan.enabled, false);
    await local("host", "plugin", "wake", "off");
    await local("host", "plugin", "disable", "qa.concierge-push");
    await assert.rejects(local(...wake), /未启用|已停用/);
    checks.push(
      "Opt-in plugin events wake the Server concierge once, with remote denial and approval of schedule and shared-resource changes",
    );
    const workflowManifest = await jsonInput("workflow-manifest", {
      id: "lumo.workflow-studio",
      name: "Workflow Studio",
      apiVersion: 1,
      permissions: ["storage"],
    });
    await local("host", "plugin", "import", "--file", workflowManifest);
    await local("host", "plugin", "enable", "lumo.workflow-studio");
    const node = (id, fields = {}) => ({
      id,
      name: id,
      kind: "task",
      prompt: "Run workflow node {{previous}}",
      agentId: "fixture",
      roleId: "",
      skillIds: [],
      mcpIds: [],
      knowledgeIds: [],
      next: "",
      pass: "",
      fail: "",
      x: 0,
      y: 0,
      ...fields,
    });
    const definition = (id, start, nodes) => ({
      version: 4,
      id,
      name: id,
      start,
      nodes,
      description: "",
      knowledgeIds: [],
      maxSteps: 20,
    });
    const createWorkflow = async (document) =>
      local(
        "host",
        "workflow",
        "create",
        "--file",
        await jsonInput(document.id, {
          sessionId: standard.id,
          requestId: randomUUID(),
          definition: document,
        }),
      );
    await createWorkflow(definition("qa-child", "subtask", [node("subtask")]));
    await createWorkflow(
      definition("qa-workflow", "ask", [
        node("ask", {
          kind: "ask",
          askMode: "text",
          prompt: "Enter the fixture answer",
          next: "fan",
        }),
        node("fan", { routes: { next: ["left", "right"] } }),
        node("left", { kind: "workflow", childId: "qa-child", next: "join" }),
        node("right", { next: "join" }),
        node("join", { kind: "review", prompt: "QA_WORKFLOW_REVIEW", pass: "" }),
      ]),
    );
    const libraryPlan = await desktop.request("schedule_action", {
      id: randomUUID(),
      action: "create",
      draft: {
        ...draft,
        name: "Server MCP library QA",
        prompt: "SERVER_LIBRARY_QA",
        agentId: "assistant-fixture",
        permissionMode: "full",
        notificationChannelIds: [],
      },
    });
    const libraryRun = await desktop.request("schedule_action", {
      id: libraryPlan.id,
      revision: libraryPlan.revision,
      action: "run",
    });
    await waitFor("Server library management through MCP", async () => {
      const plan = await phone.request("schedule_get", { id: libraryPlan.id });
      if (!["completed", "error"].includes(plan.runs[0]?.status)) return false;
      const result = await phone.request("schedule_result", {
        id: plan.id,
        runId: libraryRun.runs[0].id,
      });
      if (result.status === "error") {
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(join(root, "host-runtime/host.sqlite"), { readOnly: true });
        try {
          const events = db
            .prepare(
              "SELECT kind,data FROM host_events WHERE command_id=? AND kind IN ('agent.done','agent.error')",
            )
            .all(libraryRun.runs[0].id);
          const history = await local("host", "history", standard.id);
          throw Error(JSON.stringify({ result, events, history }));
        } finally {
          db.close();
        }
      }
      assert.equal(result.text, "SERVER_LIBRARY_OK", JSON.stringify(result));
      return true;
    });
    checks.push(
      "Server MCP manages roles and conversations with revisions, searches real history, and reads tasks and workflow definitions",
    );
    const ordinary = (agentId) =>
      phone.request("new_session", {
        clientSessionId: randomUUID(),
        workspaceId: created.id,
        mode: "single",
        agentId,
      });
    const source = await ordinary("assistant-fixture");
    const target = await ordinary("fixture");
    const readSession = async (controller, sessionId) =>
      (await controller.request("snapshot", { sessionId })).sessions.find(
        ({ id }) => id === sessionId,
      );
    const approveTurn = async (sessionId, instruction, result) => {
      await phone.request("send_message", {
        sessionId,
        clientMessageId: randomUUID(),
        text: instruction,
      });
      const approved = new Set();
      await waitFor(result, async () => {
        const messages = (await readSession(phone, sessionId))?.messages ?? [];
        const pending = messages.find(
          ({ status, approval }) => status === "approval" && approval && !approved.has(approval.id),
        );
        if (pending) {
          await desktop.request("respond_approval", {
            sessionId,
            messageId: pending.id,
            approvalId: pending.approval.id,
            allow: true,
          });
          approved.add(pending.approval.id);
        }
        return messages.some(({ text }) => text === result);
      });
      assert.ok(approved.size > 0);
      return approved.size;
    };
    assert.equal(
      await approveTurn(source.id, `SERVER_ASSIGNMENT_QA ${target.id}`, "SERVER_ASSIGNMENT_OK"),
      1,
    );
    const assigned = await waitFor("assigned task executes in target session", async () => {
      const session = await readSession(phone, target.id);
      const completed = session?.messages.some(
        ({ text, status }) => text === "RECOVERY_COMPLETE" && status === "completed",
      );
      return completed && session;
    });
    assert.equal(assigned.messages.filter(({ role }) => role === "user").length, 1);
    checks.push(
      "An ordinary agent assigns another session after remote approval and reuses its single queue receipt on retry",
    );

    await desktop.request("manage_session", {
      sessionId: target.id,
      name: "Server organization fixture",
    });
    const assistant = await desktop.request("lumo_open");
    await approveTurn(assistant.id, `SERVER_ORGANIZE_QA ${target.id}`, "SERVER_ORGANIZE_OK");
    assert.equal((await readSession(phone, target.id)).name, "Organized on Server");
    checks.push(
      "Server Assistant previews and organizes an eligible conversation, with remote approval and replay of the original receipt",
    );
    await desktop.request("manage_session", { sessionId: target.id, action: "pin" });
    assert.ok(Number.isSafeInteger((await readSession(phone, target.id)).pinnedAt));
    await desktop.request("manage_session", { sessionId: target.id, action: "archive" });
    assert.ok(Number.isSafeInteger((await readSession(phone, target.id)).archivedAt));
    await phone.request("manage_session", { sessionId: target.id, action: "restore" });
    assert.equal((await readSession(desktop, target.id)).archivedAt, null);
    checks.push("Paired workbenches can pin, archive and restore an ordinary Server conversation");

    assert.ok(
      (await desktop.request("workflow_list")).items.some(({ id }) => id === "qa-workflow"),
    );
    const workflowRequest = {
      sessionId: standard.id,
      workflowId: "qa-workflow",
      requestId: randomUUID(),
      text: "Accept the workflow",
    };
    const workflow = await desktop.request("workflow_start", workflowRequest);
    assert.equal((await phone.request("workflow_start", workflowRequest)).id, workflow.id);
    await assert.rejects(
      phone.request("workflow_start", { ...workflowRequest, text: "Conflicting input" }),
      /不同/,
    );
    const workflowQuestion = await waitFor("workflow ready for phone input", async () => {
      const state = await phone.request("workflow_status", { id: workflow.id });
      return state.status === "waiting" && state.question;
    });
    const cancelled = await phone.request("workflow_start", {
      ...workflowRequest,
      requestId: randomUUID(),
    });
    await waitFor(
      "second workflow waits for input",
      async () =>
        (await desktop.request("workflow_status", { id: cancelled.id })).status === "waiting",
    );
    await desktop.request("workflow_cancel", { id: cancelled.id });
    await waitFor(
      "cancelled workflow becomes terminal",
      async () =>
        (await phone.request("workflow_status", { id: cancelled.id })).status === "cancelled",
    );
    assert.equal((await desktop.request("workflow_status", { id: workflow.id })).status, "waiting");
    checks.push(
      "Cancelling a waiting workflow through desktop leaves the parallel run waiting on the phone",
    );
    await createWorkflow(
      definition("qa-pause", "approval", [
        node("approval", { prompt: "APPROVE_REMOTE", next: "finish" }),
        node("finish", { prompt: "QA_WORKFLOW_REVIEW", kind: "review" }),
      ]),
    );
    const pauseRun = await desktop.request("workflow_start", {
      ...workflowRequest,
      workflowId: "qa-pause",
      requestId: randomUUID(),
    });
    const childApproval = await waitFor("running workflow node awaits approval", async () => {
      const state = await desktop.request("workflow_status", { id: pauseRun.id });
      const sessionId = state.steps[0]?.sessionId;
      if (!sessionId) return false;
      const message = (await readSession(phone, sessionId))?.messages.find(
        ({ status, approval }) => status === "approval" && approval,
      );
      return message && { sessionId, message };
    });
    assert.equal((await phone.request("workflow_pause", { id: pauseRun.id })).status, "paused");
    await phone.request("respond_approval", {
      sessionId: childApproval.sessionId,
      messageId: childApproval.message.id,
      approvalId: childApproval.message.approval.id,
      allow: true,
    });
    await waitFor("already submitted node completes while workflow stays paused", async () =>
      (await readSession(desktop, childApproval.sessionId))?.messages.some(
        ({ text }) => text === "REMOTE_APPROVAL_ACCEPTED",
      ),
    );
    assert.equal((await desktop.request("workflow_status", { id: pauseRun.id })).steps.length, 1);
    await desktop.request("workflow_resume", { id: pauseRun.id });
    await waitFor("next workflow node runs after resume", async () => {
      const state = await phone.request("workflow_status", { id: pauseRun.id });
      if (state.status === "failed") throw Error(JSON.stringify(state));
      return state.status === "completed" && state.output === "Verified workflow delivery";
    });
    checks.push(
      "Pause holds later workflow nodes while the submitted node finishes, and resume continues the graph",
    );

    const catalog = await desktop.request("native_composer", scope);
    const knowledge = async (controller, name, foreign = "") => {
      const reference = catalog.mentions.find(
        (item) => item.kind === "knowledge" && item.id === `resource:qa-knowledge-${name}`,
      );
      assert.ok(reference, `${name} knowledge missing from ${JSON.stringify(catalog.mentions)}`);
      const run = await controller.request("native_run", {
        ...scope,
        agentId: "assistant-fixture",
        requestId: randomUUID(),
        mentionIds: [reference.id],
        text: `SERVER_KNOWLEDGE_QA ${name} ${foreign}`.trimEnd(),
      });
      return waitFor("scoped Server knowledge query", async () => {
        const value = (await controller.request("native_run_status", { runId: run.runId }))
          .tasks[0];
        if (value?.status === "error") throw Error(JSON.stringify(value));
        return value?.result?.text.match(/^SERVER_KNOWLEDGE_OK (\S+)$/)?.[1];
      });
    };
    const primary = await knowledge(phone, "PRIMARY");
    assert.notEqual(await knowledge(desktop, "ALTERNATE", primary), primary);
    checks.push(
      "Paired controllers search and read selected project knowledge and cannot read chunks from an unselected collection",
    );
    const memoryTurn = await phone.request("native_run", {
      ...scope,
      agentId: "assistant-fixture",
      requestId: randomUUID(),
      text: "SERVER_MEMORY_SAVE_QA 以后在这个项目默认用星图校验作为验收步骤",
    });
    await waitFor("remember preference through the Server MCP", async () => {
      const value = (await phone.request("native_run_status", { runId: memoryTurn.runId }))
        .tasks[0];
      if (value?.status === "error") throw Error(JSON.stringify(value));
      return value?.status === "completed" && value.result.text === "SERVER_MEMORY_SAVED";
    });

    const pair = async (action, ...args) =>
      JSON.parse((await cli(["host", "pair", action, ...args, "--json"])).stdout);
    const invitation = await pair("create", "--kind", "desktop", "--server", origin);
    assert.match(invitation.code, /^LUMO1\./);
    const controller = new TestDeviceChannel(
      {
        name: "New controller",
        uuid: randomUUID,
        randomBytes,
        createSocket: (url) => new WebSocket(url),
        storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
      },
      false,
    );
    controllers.push(controller);
    links.push(invitation.code);
    await controller.connect(invitation.code);
    await waitFor("pending invitation on the local CLI", async () =>
      (await pair("list")).devices.some(
        ({ id, name, status }) =>
          id === invitation.id && name === "New controller" && status === "pending",
      ),
    );
    assert.notEqual(controller.state.authorization, "authorized");
    await pair("approve", invitation.id);
    await waitFor(
      "explicitly approved controller snapshot",
      () => controller.state.authorization === "authorized" && controller.state.snapshot.device,
    );
    assert.ok(
      (await controller.request("session_index", { limit: 100 })).items.some(
        (session) => session.id === standard.id,
      ),
    );
    const localTime = (timestamp) => {
      const date = new Date(timestamp);
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    };
    // The plan uses minute precision. Leave a full minute for the Host to stop
    // before it can claim the run, even when the test runs under emulation.
    const time = localTime((Math.floor(Date.now() / 60_000) + 2) * 60_000);
    const oneShot = await phone.request("schedule_action", {
      id: dueScheduleId,
      action: "create",
      draft: {
        ...draft,
        name: "One-shot after restart",
        prompt: "Scheduled Server restart turn",
        frequency: "once",
        time,
      },
    });
    for (const controller of controllers) controller.disconnect();
    await stop();
    assert.ok(oneShot.nextRun > Date.now(), "The one-shot schedule came due before restart");
    await launch();
    await connect();
    const persistedSettings = await view(phone);
    assert.equal(persistedSettings.nativeModel, "qa-native-model");
    assert.equal(persistedSettings.reasoningEffort, "high");
    assert.equal(persistedSettings.permissionMode, "ask");
    const waiting = await phone.request("workflow_status", { id: workflow.id });
    assert.equal(waiting.question.id, workflowQuestion.id);
    await phone.request("workflow_answer", {
      id: workflow.id,
      questionId: workflowQuestion.id,
      text: "from phone",
    });
    const completedWorkflow = await waitFor(
      "workflow resumes after Server restart",
      async () => {
        const state = await desktop.request("workflow_status", { id: workflow.id });
        if (state.status === "failed") throw Error(JSON.stringify(state));
        return state.status === "completed" && state;
      },
      45000,
    );
    assert.equal(completedWorkflow.output, "Verified workflow delivery");
    assert.deepEqual(completedWorkflow.steps.map(({ nodeId }) => nodeId).sort(), [
      "ask",
      "fan",
      "join",
      "left",
      "right",
      "subtask",
    ]);
    assert.ok(completedWorkflow.steps.every(({ status }) => status === "completed"));
    assert.deepEqual(await local("host", "workflow", "status", workflow.id), completedWorkflow);
    assert.equal(
      taskNoticeDeliveries.filter(({ title }) => title?.includes("Relay shared task inbox")).length,
      1,
    );
    assert.equal(
      taskNoticeDeliveries.filter(({ title }) =>
        title?.includes("Relay approval and failure notice"),
      ).length,
      2,
    );
    checks.push(
      "Desktop starts a durable workflow, phone answers after restart, and CLI reads sub-workflow, fan-out, join, and review results",
    );
    const recallRequest = {
      ...scope,
      mode: "assistant",
      requestId: randomUUID(),
      text: "SERVER_MEMORY_RECALL_QA",
    };
    const recalled = await waitFor("phone submits memory recall after Server restart", async () => {
      if (phone.state.status !== "connected") return false;
      try {
        return await phone.request("native_run", recallRequest);
      } catch (error) {
        if (error?.code === "disconnected") return false;
        throw error;
      }
    });
    await waitFor("project memory survives Server restart", async () => {
      const value = (await phone.request("native_run_status", { runId: recalled.runId })).tasks[0];
      if (value?.status === "error") {
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(join(root, "host-runtime/host.sqlite"), { readOnly: true });
        try {
          const errors = db
            .prepare(
              "SELECT kind,data FROM host_events WHERE command_id=? AND kind IN ('agent.done','agent.error')",
            )
            .all(recalled.runId);
          throw Error(JSON.stringify({ value, errors }));
        } finally {
          db.close();
        }
      }
      return value?.status === "completed" && value.result.text === "SERVER_MEMORY_RECALLED";
    });
    checks.push(
      "Server MCP binds memory writes to the live run and Assistant recalls authorized project memory after restart",
    );
    const triggered = await waitFor(
      "one-shot schedule after Server restart",
      async () => {
        const plan = await desktop.request("schedule_get", { id: dueScheduleId });
        if (plan.runs.some((run) => run.status === "error")) throw Error(JSON.stringify(plan));
        return plan.runs[0]?.status === "completed" && plan;
      },
      150000,
    );
    assert.equal(triggered.enabled, false);
    assert.equal(triggered.runs.length, 1);
    assert.equal(
      (await phone.request("schedule_result", { id: dueScheduleId, runId: triggered.runs[0].id }))
        .text,
      "RECOVERY_COMPLETE",
    );
    await waitFor("one-shot webhook after restart", async () => {
      const { runs } = await phone.request("schedule_get", { id: dueScheduleId });
      const notification = runs[0]?.notification;
      if (!notification || ["error", "unknown"].includes(notification.state))
        throw Error(`One-shot webhook receipt: ${JSON.stringify(notification)}`);
      return notification.state === "sent";
    });
    await waitFor(
      "webhook receiver recorded the post-restart delivery",
      () => hookDeliveries.length > 1,
    );
    assert.equal(hookDeliveries.length, 2);
    checks.push(
      "One-shot calendar execution survives an orderly restart and commits a single durable execution",
    );
    assert.ok(
      (await controller.request("snapshot", { sessionId: standard.id })).sessions.some(
        (session) =>
          session.id === standard.id &&
          session.messages.some((message) => message.id === normalMessageId),
      ),
    );
    await pair("revoke", invitation.id);
    await waitFor(
      "revoked controller disconnect",
      () => controller.state.authorization === "revoked",
    );
    assert.ok(!(await pair("list")).devices.some(({ id }) => id === invitation.id));
    checks.push(
      "CLI creates, confirms and revokes a client pairing, with restart recovery of the pair and transcript",
    );
  }
  if (realCodex) {
    const real = await phone.request("native_run", {
      requestId: randomUUID(),
      workspaceId: created.id,
      agentId: "qa-codex",
      text: "QA smoke test. Do not access files or use tools. Reply only with LUMO_REMOTE_NATIVE_OK.",
    });
    const finished = await waitFor(
      "real Codex task completion",
      async () => {
        const { tasks } = await phone.request("native_tasks");
        return tasks.find((value) => value.id === real.id && value.result);
      },
      180000,
    );
    assert.equal(finished.result.status, "succeeded");
    assert.match(finished.result.text, /LUMO_REMOTE_NATIVE_OK/);
    checks.push("The official Codex CLI completed an authenticated model request through the Host");
  }
  for (const controller of controllers) controller.disconnect();
  await stop();
} finally {
  for (const controller of controllers) controller.disconnect();
  if (host?.pid && host.exitCode === null && host.signalCode === null) {
    if (process.platform === "win32") {
      await cli(["host", "stop"]).catch(() => {});
    }
    const stopped = await Promise.race([
      exited.then(() => true),
      delay(3000, false, { ref: false }),
    ]);
    if (!stopped) {
      host.kill("SIGKILL");
      await exited;
    }
  }
  await api?.close();
  await webhookReceiver?.terminate();
  await rm(temporary, { recursive: true, force: true, maxRetries: 8 });
}

const report = JSON.stringify({ passed: true, checks }, null, 2) + "\n";
if (values.output) {
  await mkdir(dirname(resolve(values.output)), { recursive: true });
  await writeFile(values.output, report);
}
process.stdout.write(report);
