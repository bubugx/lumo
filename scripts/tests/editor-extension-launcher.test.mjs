import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildNativeScripts } from "../../apps/desktop/scripts/build-native-scripts.mjs";

test(
  "editor launcher forwards startup errors and the child exit reason",
  { skip: process.platform === "win32" },
  async () => {
    const temp = await mkdtemp(join(tmpdir(), "lumo-editor-error-"));
    const program = join(temp, "failed.cjs");
    await writeFile(
      program,
      'process.stdout.write("starting\\n");process.stderr.write("missing fixture dependency\\n");process.exit(42);',
    );
    await buildNativeScripts(temp);
    const launcher = spawn(
      process.execPath,
      [join(temp, "editor_extensions/launcher.cjs"), program],
      {
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "",
      stderr = "";
    launcher.stdout.on("data", (chunk) => (stdout += chunk));
    launcher.stderr.on("data", (chunk) => (stderr += chunk));
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(Error("launcher did not stop after startup failure")),
          3000,
        );
        launcher.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        launcher.once("error", reject);
      });
      assert.match(stdout, /starting/);
      assert.match(stderr, /missing fixture dependency/);
      assert.match(stderr, /Editor exited: 42/);
    } finally {
      try {
        process.kill(-launcher.pid, "SIGKILL");
      } catch {}
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test(
  "editor process group exits when the native parent pipe disappears",
  { skip: process.platform === "win32" },
  async () => {
    const temp = await mkdtemp(join(tmpdir(), "lumo-editor-parent-"));
    const pidFile = join(temp, "pids.json");
    const program = join(temp, "child.cjs");
    await writeFile(
      program,
      `const{spawn}=require('node:child_process');const fs=require('node:fs');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pidFile)},JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000);`,
    );
    await buildNativeScripts(temp);
    const launcher = spawn(
      process.execPath,
      [join(temp, "editor_extensions/launcher.cjs"), program],
      { detached: true, stdio: ["pipe", "ignore", "ignore"] },
    );
    try {
      let pids;
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          pids = JSON.parse(await readFile(pidFile, "utf8"));
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
      assert.equal(pids?.length, 2, "child and language-server grandchild started");
      const ended = new Promise((resolve) => launcher.once("exit", resolve));
      launcher.stdin.end();
      await Promise.race([
        ended,
        new Promise((_, reject) =>
          setTimeout(() => reject(Error("editor outlived parent pipe")), 3000),
        ),
      ]);
      for (const pid of pids) {
        let status = "";
        const deadline = Date.now() + 2000;
        do {
          try {
            status = execFileSync("ps", ["-p", String(pid), "-o", "stat="], {
              encoding: "utf8",
            }).trim();
          } catch {
            status = "";
          }
          if (!status || status.startsWith("Z")) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        } while (Date.now() < deadline);
        assert.ok(
          !status || status.startsWith("Z"),
          "descendant is still running: " + pid + " " + status,
        );
      }
    } finally {
      try {
        process.kill(-launcher.pid, "SIGKILL");
      } catch {}
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test("editor CLI supervision preserves successful and failed operation exit codes", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lumo-editor-cli-"));
  await buildNativeScripts(temp);
  try {
    for (const code of [0, 42]) {
      const child = spawn(
        process.execPath,
        [join(temp, "editor_extensions/launcher.cjs"), "-e", `process.exit(${code})`],
        {
          detached: true,
          stdio: ["pipe", "ignore", "ignore"],
          env: { ...process.env, LUMO_EDITOR_CLI: "1" },
        },
      );
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill();
          reject(Error("CLI did not finish"));
        }, 3000);
        child.once("error", reject);
        child.once("close", (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });
      assert.equal(result, code);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
