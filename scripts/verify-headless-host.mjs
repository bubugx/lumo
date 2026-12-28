import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createConnection } from "node:net";
import { execFile, spawn } from "node:child_process";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = await mkdtemp(join(tmpdir(), "lumo-headless-contract-"));
const project = join(root, "project");
const endpointFile = join(root, "host-runtime/endpoint.json");
const output = process.argv.includes("--output")
  ? process.argv[process.argv.indexOf("--output") + 1]
  : null;
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binary = resolve(
  process.env.LUMO_HEADLESS_BINARY ||
    join(
      repository,
      "apps/desktop/src-tauri/target/debug",
      process.platform === "win32" ? "lumo.exe" : "lumo",
    ),
);
const env = { ...process.env, LUMO_HOST_DATA_ROOT: root };
const child = spawn(binary, ["serve"], {
  cwd: repository,
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
const exited = once(child, "exit");
void exited.catch(() => {});
let spawnError;
child.once("error", (error) => {
  spawnError = error;
});
let logs = "";
child.stdout.on("data", (chunk) => (logs += chunk));
child.stderr.on("data", (chunk) => (logs += chunk));

const waitForEndpoint = async () => {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      return JSON.parse(await readFile(endpointFile, "utf8"));
    } catch {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null)
        throw Error(`Headless Host exited before endpoint: ${logs}`);
      await delay(100);
    }
  }
  throw Error(`Headless Host endpoint timeout: ${logs}`);
};

try {
  await mkdir(project);
  const endpoint = await waitForEndpoint();
  if (process.platform !== "win32") assert.equal(endpoint.pid, child.pid);
  let requestId = 0;
  const call = (method, params = {}, token = endpoint.token) =>
    new Promise((resolvePromise, reject) => {
      const socket = createConnection(endpoint.port, endpoint.host);
      let buffer = Buffer.alloc(0);
      const request = Buffer.from(
        JSON.stringify({ id: `contract-${++requestId}`, token, method, params }),
      );
      socket.on("connect", () => {
        const frame = Buffer.alloc(request.length + 4);
        frame.writeUInt32BE(request.length, 0);
        request.copy(frame, 4);
        socket.write(frame);
      });
      socket.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length < 4) return;
        const length = buffer.readUInt32BE(0);
        if (buffer.length < length + 4) return;
        const response = JSON.parse(buffer.subarray(4, length + 4));
        socket.destroy();
        if (response.error) reject(Error(response.error));
        else resolvePromise(response.result);
      });
      socket.once("error", reject);
      socket.once("close", () => reject(Error("Host closed before replying")));
      socket.setTimeout(5000, () => socket.destroy(Error("Host response timeout")));
    });

  const checks = [];
  const description = await call("host.describe");
  assert(description.capabilities.includes("project_create_v1"));
  checks.push("host.describe advertises versioned headless capabilities");

  const cli = (args) =>
    promisify(execFile)(binary, args, {
      cwd: repository,
      env,
      timeout: 30000,
    });
  const { stdout: connected } = await cli(["connect", "--json"]);
  assert.equal(JSON.parse(connected).pid, endpoint.pid);
  assert.equal(Object.hasOwn(JSON.parse(connected), "token"), false);
  checks.push("serve creates the foreground Host and connect finds its existing endpoint");

  const { stdout } = await cli(["host", "start", "--json"]);
  const running = JSON.parse(stdout);
  assert.equal(running.pid, endpoint.pid);
  assert.equal(Object.hasOwn(running, "token"), false);
  checks.push("host start reuses the running Host and keeps the local token private");

  assert.deepEqual(await call("project.list"), { projects: [] });
  await assert.rejects(call("project.create", []), /请求参数必须为对象/);
  checks.push("non-object RPC parameters are rejected before dispatch");
  await assert.rejects(
    call("project.create", { requestId: "contract-project-missing-path", name: "Missing path" }),
    /缺少 path/,
  );
  checks.push("project.create validates required fields");
  const first = await call("project.create", {
    requestId: "contract-project-1",
    name: "Contract project",
    path: project,
  });
  const retry = await call("project.create", {
    requestId: "contract-project-1",
    name: "Contract project",
    path: project,
  });
  assert.deepEqual(retry, first);
  checks.push("project.create is durable and idempotent");

  await assert.rejects(
    call("project.create", {
      requestId: "contract-project-1",
      name: "Different project",
      path: project,
    }),
    /其他项目/,
  );
  checks.push("request ID conflicts are rejected");

  const projects = await call("project.list");
  assert.equal(projects.projects.length, 1);
  const replay = await call("event.replay", { cursor: 0, limit: 20 });
  assert.equal(replay.events.length, 1);
  assert.equal(replay.events[0].kind, "session.changed");
  checks.push("project publication is visible through the durable event cursor");

  await assert.rejects(call("host.shutdown", {}, "wrong-token"), /身份验证失败/);
  checks.push("invalid local credentials cannot stop the Host");

  await assert.rejects(call("host.unknown", {}), /操作不存在/);
  checks.push("unknown RPC methods are rejected");

  await assert.rejects(
    call("project.create", {
      requestId: "contract-project-invalid",
      name: "Invalid project",
      path: join(root, "missing-project"),
    }),
    /项目目录不存在/,
  );
  checks.push("invalid project paths are rejected before publication");

  const oversized = await new Promise((resolvePromise, reject) => {
    const socket = createConnection(endpoint.port, endpoint.host);
    socket.once("connect", () => {
      const frame = Buffer.alloc(4);
      frame.writeUInt32BE(4 * 1024 * 1024 + 1, 0);
      socket.write(frame);
    });
    socket.once("close", () => resolvePromise(true));
    socket.once("error", reject);
    socket.setTimeout(5000, () => socket.destroy(Error("Host did not close oversized frame")));
  });
  assert.equal(oversized, true);
  checks.push("oversized RPC frames are closed before allocation");

  if (description.standalone) {
    const save = async (group, value) => {
      const path = join(root, group + ".json");
      await writeFile(path, JSON.stringify(value), { mode: 0o600 });
      return JSON.parse((await cli(["host", group, "save", "--file", path, "--json"])).stdout);
    };
    const bin = join(root, "new-bin");
    await mkdir(bin);
    const windows = process.platform === "win32";
    await writeFile(
      join(bin, windows ? "codex.cmd" : "codex"),
      windows ? "@echo off\r\necho fixture\r\n" : "#!/bin/sh\necho fixture\n",
      { mode: 0o700 },
    );
    const previous = env.PATH;
    try {
      env.PATH = bin + delimiter + previous;
      const result = JSON.parse((await cli(["host", "agent", "discover", "--json"])).stdout);
      const catalog = await call("host.catalog");
      assert.ok(catalog.agents.some(({ id }) => id === "codex"));
      assert.ok(result.added.length <= 2);
      assert.deepEqual(
        JSON.parse((await cli(["host", "agent", "discover", "--json"])).stdout).added,
        [],
      );
    } finally {
      env.PATH = previous;
    }
    const config = {
      profile: {
        id: "contract-model",
        name: "Contract model",
        protocol: "responses",
        baseUrl: "https://example.invalid/v1",
        model: "fixture",
      },
      apiKey: "qa-model-key",
      headers: { "X-Lumo-QA": "qa-model-header" },
    };
    assert.equal((await save("profile", config)).hasKey, true);
    const stored = async (id) =>
      JSON.parse(
        await readFile(
          join(root, "credentials", createHash("sha256").update(id).digest("hex") + ".json"),
          "utf8",
        ),
      );
    assert.equal((await stored("model:contract-model")).headers["X-Lumo-QA"], "qa-model-header");
    await assert.rejects(
      save("profile", {
        profile: { ...config.profile, baseUrl: "https://other.example.invalid/v1" },
      }),
      /更改模型地址/,
    );
    assert.equal((await save("profile", { profile: config.profile, headers: {} })).hasKey, true);
    assert.ok(!Object.hasOwn((await stored("model:contract-model")).headers || {}, "X-Lumo-QA"));
    await save("agent", {
      agent: {
        id: "contract-a2a",
        name: "Contract A2A",
        protocol: "a2a",
        command: "",
        args: [],
        env: {},
        a2a: {
          url: "http://127.0.0.1:8888/",
          version: "0.3",
          binding: "JSONRPC",
          streaming: false,
        },
      },
      token: "qa-a2a-token",
      headers: [["X-Lumo-QA", "qa-a2a-header"]],
    });
    const workspace = await readFile(join(root, "workspace.json"), "utf8");
    assert.doesNotMatch(workspace, /qa-(?:model|a2a)-(?:key|token|header)/);
    assert.ok((await call("host.catalog")).agents.some(({ id }) => id === "contract-a2a"));
    checks.push(
      "CLI discovers an Agent after startup and persists model and A2A credentials outside the workspace",
    );
  }

  await call("host.shutdown");
  const shutdownTimeout = process.platform === "win32" ? 20000 : 5000;
  assert.deepEqual(await Promise.race([exited, delay(shutdownTimeout, null, { ref: false })]), [
    0,
    null,
  ]);
  await assert.rejects(readFile(endpointFile), { code: "ENOENT" });
  checks.push("Host shutdown responds and removes the endpoint");
  await assert.rejects(cli(["connect"]), /Lumo 尚未启动/);
  await assert.rejects(readFile(endpointFile), { code: "ENOENT" });
  checks.push("connect reports a stopped Host without starting another instance");

  if (process.platform === "linux") {
    const detachedRoot = join(root, "detached");
    const detachedEndpoint = join(detachedRoot, "host-runtime/endpoint.json");
    const launcher = join(root, "lumo");
    await symlink(binary, launcher);
    const options = {
      timeout: 30000,
      env: {
        ...env,
        LUMO_HOST_DATA_ROOT: detachedRoot,
        DISPLAY: "",
        WAYLAND_DISPLAY: "",
        LUMO_TEST_LAUNCHER: launcher,
      },
    };
    const execute = promisify(execFile);
    const local = (args) => execute(launcher, args, options);
    const read = async (args) => JSON.parse((await local(args)).stdout);
    try {
      const terminal = await execute(
        "script",
        ["-qec", '"$LUMO_TEST_LAUNCHER" host start --json', "/dev/null"],
        options,
      );
      const detached = JSON.parse(terminal.stdout);
      const processStat = await readFile(`/proc/${detached.pid}/stat`, "utf8");
      const [, , , session] = processStat.slice(processStat.lastIndexOf(")") + 2).split(" ");
      assert.equal(Number(session), detached.pid);
      const status = await read(["host", "status", "--json"]);
      assert.equal(status.pid, detached.pid);
      assert.equal(status.windowVisible, false);
      assert.equal(status.privateDisplay, !description.standalone);
      if (description.standalone) assert.equal(status.standalone, true);
      assert.deepEqual((await read(["host", "catalog", "--json"])).workspaces, []);
      assert.ok((await local([])).stdout.includes(`PID ${detached.pid}`));
      const restarts = await Promise.all([
        read(["host", "start", "--json"]),
        read(["host", "start", "--foreground", "--json"]),
      ]);
      assert.ok(restarts.every((instance) => instance.pid === detached.pid));
      checks.push(
        "Linux detaches from a real terminal without a display or project and reuses one PID",
      );
    } finally {
      await local(["host", "stop"]).catch(() => {});
      for (let attempt = 0; attempt < 100; attempt++) {
        if (!(await readFile(detachedEndpoint).catch(() => null))) break;
        await delay(100);
      }
    }
    await assert.rejects(readFile(detachedEndpoint), { code: "ENOENT" });
  }

  const report = {
    passed: true,
    protocol: "headless-host-rpc-v1",
    checks,
    projectCreated: first,
    replayedEvents: replay.events.length,
    isolatedRoot: root,
  };
  if (output) {
    await mkdir(dirname(resolve(output)), { recursive: true });
    await writeFile(resolve(output), `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
  await rm(root, { recursive: true, force: true });
}
