import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const command = process.argv[2];
if (!command) throw Error("Pass the installed Lumo command or executable path");

const root = await mkdtemp(join(tmpdir(), "lumo-installed-cli-"));
const endpoint = join(root, "host-runtime", "endpoint.json");
const cli = (args) =>
  promisify(execFile)(command, args, {
    timeout: 30000,
    env: { ...process.env, LUMO_HOST_DATA_ROOT: root },
    windowsHide: true,
  });
const json = async (...args) => JSON.parse((await cli([...args, "--json"])).stdout);
const assertStopped = async () => {
  await assert.rejects(cli(["connect", "--json"]), { code: 1, stderr: /Lumo 尚未启动/ });
  await assert.rejects(stat(endpoint), { code: "ENOENT" });
};

function signalHost(pid, signal) {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}

const windows = process.platform === "win32";
let version;
let hostPid;
try {
  version = (await cli(["--version"])).stdout.trim();
  assert.match(version, /^lumo \d+\.\d+\.\d+/);
  const help = (await cli(["--help"])).stdout;
  for (const name of ["serve", "connect", "host", "run", "chat"]) {
    assert.match(help, new RegExp(`^\\s+${name}\\s+`, "m"));
  }
  await assertStopped();
  const start = await json("host", "start");
  assert(Number.isInteger(start.pid) && start.pid > 0);
  hostPid = start.pid;
  assert.equal((await json("host", "start")).pid, start.pid);
  assert.equal((await json("connect")).pid, start.pid);
  const status = await json("host", "status");
  assert.equal(status.pid, start.pid);
  assert.equal(status.windowVisible, false);
  assert.deepEqual(await json("host", "stop"), { ok: true });
  for (let attempt = 0; attempt < 200; attempt++) {
    if (!(await stat(endpoint).catch(() => null)) && (!windows || !signalHost(hostPid, 0))) break;
    await delay(100);
  }
  await assertStopped();
  if (windows) {
    assert.equal(signalHost(hostPid, 0), false, "The Windows Host kept running after stop");
    hostPid = undefined;
  }
} finally {
  if (await stat(endpoint).catch(() => null)) {
    await cli(["host", "stop"]).catch(() => {});
  }
  // Clean up an isolated test Host when the normal shutdown assertion fails.
  if (windows && hostPid) signalHost(hostPid, "SIGTERM");
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
console.log(`${version}: help, background start, reuse, connect, status and stop passed`);
