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
import { build } from "esbuild";
import { WebSocket } from "ws";
import { createApp } from "../apps/server/src/app.ts";
import { pairingLink } from "../packages/protocol/index.ts";

const { values } = parseArgs({ options: { output: { type: "string" } } });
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
const temporary = await mkdtemp(join(tmpdir(), "lumo-headless-relay-"));
const root = join(temporary, "host");
const project = join(temporary, "project");
const endpoint = join(root, "host-runtime/endpoint.json");
const launches = join(temporary, "launches.jsonl");
let host, exited, api, spawnError;
let logs = "";

const controllers = [];
const checks = [];
async function waitFor(label, check, timeout = 20000) {
  const deadline = Date.now() + timeout;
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
  const env = { ...process.env, DISPLAY: "", WAYLAND_DISPLAY: "", LUMO_HOST_DATA_ROOT: root };
  spawnError = undefined;
  host = spawn(binary, ["--headless-host"], { cwd: repository, env });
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
    return record && JSON.parse(record).pid === host.pid;
  });
}

async function stop() {
  host.kill("SIGTERM");
  const result = await Promise.race([exited, delay(10000, null, { ref: false })]);
  assert.deepEqual(result, [0, null], logs);
  await assert.rejects(readFile(endpoint), { code: "ENOENT" });
  host = undefined;
}

try {
  await mkdir(join(root, "credentials"), { recursive: true, mode: 0o700 });
  await mkdir(project);
  await writeFile(join(project, "notes.md"), "HEADLESS_TEAM_NOTE\n");
  await mkdir(join(project, ".agents/commands"), { recursive: true });
  await writeFile(join(project, ".agents/commands/inspect.md"), "QA_COMMAND_EXPANDED $ARGUMENTS");
  await mkdir(join(project, ".lumo/skills/qa"), { recursive: true });
  await mkdir(join(project, ".lumo/mcp"), { recursive: true });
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
  api = await createApp({ database: join(temporary, "relay.sqlite") });
  await api.listen({ host: "127.0.0.1", port: 0 });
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
      new DeviceChannel(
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
  await connect();
  checks.push("Host restores legacy and multiple direct desktop/mobile pairings without a window");
  const [legacyDesktop, legacyPhone, desktop, phone, secondPhone] = controllers;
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
  checks.push("Task survives SIGTERM and restart with a single Agent launch");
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

  const cli = (args) =>
    promisify(execFile)(binary, args, {
      env: { ...process.env, LUMO_HOST_DATA_ROOT: root },
      timeout: 20000,
    });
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
  assert.equal(JSON.parse(execution.stdout).result.status, "succeeded");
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
  const assistant = await phone.request("native_run", {
    ...scope,
    requestId: randomUUID(),
    mode: "assistant",
    text: "HEADLESS_ASSISTANT_QA",
  });
  await waitFor(
    "assistant delegated work",
    async () => {
      const work = await phone.request("native_assistant_work", { sessionId: assistant.sessionId });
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
  checks.push(
    "Native assistant dispatches a real child execution and exposes its owned durable work receipt",
  );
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
    host.kill("SIGKILL");
    await exited;
  }
  await api?.close();
  await rm(temporary, { recursive: true, force: true });
}

const report = JSON.stringify({ passed: true, checks }, null, 2) + "\n";
if (values.output) {
  await mkdir(dirname(resolve(values.output)), { recursive: true });
  await writeFile(values.output, report);
}
process.stdout.write(report);
