import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createConnection } from "node:net";
import { execFile, spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = await mkdtemp(join(tmpdir(), "lumo-headless-contract-"));
const project = join(root, "project");
const endpointFile = join(root, "host-runtime/endpoint.json");
const output = process.argv.includes("--output")
  ? process.argv[process.argv.indexOf("--output") + 1]
  : null;
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binary =
  process.env.LUMO_HEADLESS_BINARY ||
  join(
    repository,
    "apps/desktop/src-tauri/target/debug",
    process.platform === "win32" ? "lumo.exe" : "lumo",
  );
const env = { ...process.env, LUMO_HOST_DATA_ROOT: root };
const child = spawn(binary, ["--headless-host"], {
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

  const { stdout } = await promisify(execFile)(binary, ["host", "start", "--json"], {
    cwd: repository,
    env,
    timeout: 30000,
  });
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

  await call("host.shutdown");
  assert.deepEqual(await Promise.race([exited, delay(5000, null, { ref: false })]), [0, null]);
  await assert.rejects(readFile(endpointFile), { code: "ENOENT" });
  checks.push("Host shutdown responds and removes the endpoint");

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
