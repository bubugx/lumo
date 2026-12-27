import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = await mkdtemp("/tmp/lumo-headless-contract-");
const output = process.argv.includes("--output")
  ? process.argv[process.argv.indexOf("--output") + 1]
  : null;
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binary =
  process.env.LUMO_HEADLESS_BINARY || join(repository, "apps/desktop/src-tauri/target/debug/lumo");
const child = spawn(binary, ["--headless-host"], {
  cwd: repository,
  env: { ...process.env, LUMO_HOST_DATA_ROOT: root },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
child.stdout.on("data", (chunk) => (logs += chunk));
child.stderr.on("data", (chunk) => (logs += chunk));

const waitForEndpoint = async () => {
  const path = join(root, "host-runtime/endpoint.json");
  for (let index = 0; index < 100; index++) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch {
      if (child.exitCode !== null) throw Error(`Headless Host exited before endpoint: ${logs}`);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    }
  }
  throw Error(`Headless Host endpoint timeout: ${logs}`);
};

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
    socket.on("error", reject);
  });

const checks = [];
const description = await call("host.describe");
assert(description.capabilities.includes("project_create_v1"));
checks.push("host.describe advertises versioned headless capabilities");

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
  path: "/tmp",
});
const retry = await call("project.create", {
  requestId: "contract-project-1",
  name: "Contract project",
  path: "/tmp",
});
assert.deepEqual(retry, first);
checks.push("project.create is durable and idempotent");

await assert.rejects(
  call("project.create", {
    requestId: "contract-project-1",
    name: "Different project",
    path: "/tmp",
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

await assert.rejects(call("host.describe", {}, "wrong-token"), /身份验证失败/);
checks.push("invalid local credentials are rejected");

await assert.rejects(call("host.unknown", {}), /操作不存在/);
checks.push("unknown RPC methods are rejected");

await assert.rejects(
  call("project.create", {
    requestId: "contract-project-invalid",
    name: "Invalid project",
    path: "/path/that/does/not/exist",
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
});
assert.equal(oversized, true);
checks.push("oversized RPC frames are closed before allocation");

await call("host.shutdown");
await new Promise((resolvePromise, reject) => {
  const timer = setTimeout(() => reject(Error("Host did not stop")), 5000);
  child.once("exit", () => {
    clearTimeout(timer);
    resolvePromise();
  });
});

const report = {
  passed: true,
  protocol: "headless-host-rpc-v1",
  checks,
  projectCreated: first,
  replayedEvents: replay.events.length,
  isolatedRoot: root,
};
if (output) {
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(dirname(resolve(output)), { recursive: true });
  await writeFile(resolve(output), `${JSON.stringify(report, null, 2)}\n`);
}
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
