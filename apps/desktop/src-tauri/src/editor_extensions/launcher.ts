import { spawn } from "node:child_process";
const [entry, ...args] = process.argv.slice(2);
const cli = process.env.LUMO_EDITOR_CLI === "1";
let closing = false;
function stop() {
  if (closing) return;
  closing = true;
  if (process.platform === "win32") {
    const killer = spawn("taskkill.exe", ["/PID", String(process.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => process.exit(1));
  } else {
    // The native supervisor creates this process group before launching us.
    try {
      process.kill(-process.pid, "SIGKILL");
    } catch {
      process.exit(1);
    }
  }
}
process.stdin.resume();
process.stdin.once("end", stop);
process.stdin.once("error", stop);
const child = spawn(process.execPath, [entry, ...args], {
  env: process.env,
  stdio: ["ignore", "inherit", "inherit"],
  windowsHide: true,
});
child.once("error", (error) => {
  process.stderr.write(`Editor launch failed: ${error.message}\n`, () =>
    cli ? process.exit(1) : stop(),
  );
});
child.once("exit", (code, signal) => {
  process.stderr.write(`Editor exited: ${signal || code}\n`, () =>
    cli ? process.exit(code ?? 1) : stop(),
  );
});
