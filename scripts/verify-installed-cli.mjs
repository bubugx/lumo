import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const command = process.argv[2];
if (!command) throw Error("Pass the installed Lumo command or executable path");

const root = await mkdtemp(join(tmpdir(), "lumo-installed-cli-"));
const endpoint = join(root, "host-runtime", "endpoint.json");
const options = {
  timeout: 30000,
  env: { ...process.env, LUMO_HOST_DATA_ROOT: root },
  windowsHide: true,
};
const cli = (args, input) => {
  const result = promisify(execFile)(command, args, options);
  if (input !== undefined) result.child.stdin.end(input);
  return result;
};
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
async function stopHost() {
  assert.deepEqual(await json("host", "stop"), { ok: true });
  for (let attempt = 0; attempt < 200; attempt++) {
    if (!(await stat(endpoint).catch(() => null)) && (!windows || !signalHost(hostPid, 0))) break;
    await delay(100);
  }
  await assertStopped();
  if (windows) {
    assert.equal(signalHost(hostPid, 0), false, "The Windows Host kept running after stop");
  }
  hostPid = undefined;
}

try {
  version = (await cli(["--version"])).stdout.trim();
  assert.match(version, /^lumo \d+\.\d+\.\d+/);
  const help = (await cli(["--help"])).stdout;
  for (const name of ["serve", "connect", "host", "run", "chat"]) {
    assert.match(help, new RegExp(`^\\s+${name}\\s+`, "m"));
  }
  assert.match((await cli(["help", "connect"])).stdout, /--session/);
  assert.match((await cli(["host", "start", "--help"])).stdout, /--foreground/);
  if (windows) assert.match((await cli([])).stdout, /Usage: lumo/);
  await assert.rejects(cli(["unknown-command"]), { code: 2, stderr: /unknown-command/ });
  await assertStopped();
  const start = await json("host", "start");
  assert(Number.isInteger(start.pid) && start.pid > 0);
  hostPid = start.pid;
  assert.equal((await json("host", "start")).pid, start.pid);
  assert.equal((await json("connect")).pid, start.pid);
  assert.match((await cli(["connect", "--status"])).stdout, /Lumo Host is running/);
  const { stdout } = await cli(["chat", "--project", root], "/help\n/sessions\n/exit\n");
  assert.match(stdout, /List recent conversations/);
  assert.match(stdout, /No saved conversations/);
  assert.doesNotMatch(stdout, /lumo \(single\) > /);
  const withBom = await cli(["chat", "--project", root], "\uFEFF/help\r\n/exit\r\n");
  assert.match(withBom.stdout, /List recent conversations/);
  assert.deepEqual((await json("host", "sessions")).sessions, []);
  const status = await json("host", "status");
  assert.equal(status.pid, start.pid);
  assert.equal(status.windowVisible, false);
  await stopHost();

  // A portable AppImage keeps its filename as the GUI entry point.
  // The AppImage test also passes its installed lumo entry point here.
  if (!basename(command).toLowerCase().endsWith(".appimage")) {
    const terminalTest = fileURLToPath(new URL("verify-cli-terminal.py", import.meta.url));
    const terminalCommand = windows ? resolve(command) : join(root, "lumo");
    if (!windows) await symlink(resolve(command), terminalCommand);
    await promisify(execFile)(windows ? "python" : "python3", [terminalTest, terminalCommand], {
      ...options,
      timeout: 90000,
    });
    hostPid = (await json("host", "status")).pid;
    assert.deepEqual((await json("host", "sessions")).sessions, []);
    await stopHost();
  }
} finally {
  if (await stat(endpoint).catch(() => null)) {
    await cli(["host", "stop"]).catch(() => {});
  }
  // Clean up an isolated test Host when the normal shutdown assertion fails.
  if (windows && hostPid) signalHost(hostPid, "SIGTERM");
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
console.log(`${version}: help, background lifecycle, connect, and conversation entry passed`);
