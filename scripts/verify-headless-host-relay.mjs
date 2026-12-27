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
  await mkdir(join(project, ".agents/commands"), { recursive: true });
  await writeFile(join(project, ".agents/commands/inspect.md"), "QA_COMMAND_EXPANDED $ARGUMENTS");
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
      roles: [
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
  assert.deepEqual(catalog.commands, [
    { id: "command:inspect", name: "inspect", description: "项目自定义命令" },
  ]);
  assert.deepEqual(
    catalog.mentions.map(({ id }) => id),
    ["qa-role", "resource:qa-skill", "resource:qa-mcp"],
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
      mode: "team",
    }),
    /只支持单 Agent/,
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
