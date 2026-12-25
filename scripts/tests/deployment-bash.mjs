import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function deploymentBash() {
  // Git for Windows may expose only git.exe on PATH.
  if (process.platform === "win32") {
    const git = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
    if (git.status === 0) {
      const bash = resolve(git.stdout.trim(), "../../../bin/bash.exe");
      if (existsSync(bash)) return bash;
    }
  }
  return "bash";
}
