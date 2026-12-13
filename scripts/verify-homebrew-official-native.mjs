import { mkdir, mkdtemp, readFile, writeFile, realpath, symlink, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import assert from "node:assert/strict";

// Deliberately use an empty temporary Homebrew prefix. Never install a global
// package manager, adopt the user's packages or change their shell settings.
const system = { darwin: "macos", linux: "linux" }[process.platform];
const architecture = { arm64: "aarch64", x64: "x86_64" }[process.arch];
assert(system && architecture, "this acceptance runner requires a supported macOS/Linux host");
const commit = "2ed87166a21c29527db16218bc79a8a534faa4e8";
const agents = (process.env.LUMO_QA_HOMEBREW_AGENTS || (system === "macos" ? "codex" : "opencode"))
  .split(",")
  .filter(Boolean);
const upgradeFromOldTap = process.env.LUMO_QA_HOMEBREW_OLD_TAP === "1";
if (upgradeFromOldTap)
  assert.deepEqual(agents, ["opencode"], "the reviewed old tap fixture is OpenCode only");
const catalog = JSON.parse(
  await readFile("apps/desktop/src-tauri/resources/cli-installers.json", "utf8"),
);
const packages = agents.map((id) => {
  const method = catalog.agents
    .find((agent) => agent.id === id)
    ?.methods.find(
      (method) =>
        method.kind === "homebrew" &&
        method.systems.includes(system) &&
        (method.platformArchitectures?.[system] || method.architectures).includes(architecture),
    );
  assert(method, `unknown ${system}/${architecture} Homebrew selection: ` + id);
  return { id, formula: method.formula, cask: method.cask };
});
assert(
  agents.length > 0 && new Set(agents).size === agents.length,
  "select unique Homebrew Agents",
);
const reference = resolve("work/agent-install-research/homebrew-reference");
await mkdir(reference, { recursive: true });
const archive = join(reference, "source.tar.gz");
const metadata = JSON.parse(await readFile(join(reference, "commit.json"), "utf8"));
assert.equal(metadata.sha, commit, "prepare the pinned official Homebrew reference first");
// A prefix under the OS temp directory defeats Homebrew's own sandbox
// self-check: build sandboxes allow writes throughout that temp directory.
// Use a disposable workspace prefix while retaining Homebrew's sandbox.
// Linux sandbox IPC uses Unix sockets capped at 108 bytes. Keep its owned
// prefix short, outside OS temp directories, without changing Homebrew's sandbox.
const prefixBase = system === "linux" ? join(homedir(), ".lumo-brew-qa") : reference;
await mkdir(prefixBase, { recursive: true });
const root = await realpath(await mkdtemp(join(prefixBase, "lumo-brew-upstream-")));
const reportPath = resolve(
  process.env.LUMO_QA_REPORT || "work/agent-install-research/homebrew-official-native-result.json",
);
const bootstrapPath = reportPath.replace(/\.json$/, "-bootstrap.json");
const environment = {
  ...process.env,
  HOMEBREW_NO_AUTO_UPDATE: "1",
  HOMEBREW_NO_INSTALL_CLEANUP: "1",
  HOMEBREW_NO_AUTOREMOVE: "1",
  HOMEBREW_NO_ANALYTICS: "1",
  HOMEBREW_CACHE: join(root, "cache"),
  HOMEBREW_LOGS: join(root, "logs"),
  HOMEBREW_TEMP: join(root, "tmp"),
};
const run = (program, args, timeout, env = environment) =>
  new Promise((done, reject) => {
    const child = spawn(program, args, {
      cwd: resolve("."),
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    let settled = false;
    const stop = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    const timer = setTimeout(() => {
      stop();
      if (!settled) {
        settled = true;
        reject(Error("official Homebrew acceptance timeout: " + args[0]));
      }
    }, timeout);
    child.stdout.on("data", (bytes) => {
      stdout += bytes;
      process.stdout.write(bytes);
    });
    child.stderr.on("data", (bytes) => {
      stderr += bytes;
      process.stderr.write(bytes);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        void (code === 0
          ? done(stdout)
          : reject(Error(program + " exited " + code + ": " + stderr.slice(-3000))));
      }
    });
  });
const bootstrap = {
  sourceCommit: commit,
  archiveSha256: createHash("sha256")
    .update(await readFile(archive))
    .digest("hex"),
  system: process.platform,
  architecture: process.arch,
  temporaryPrefix: true,
  packages,
};
try {
  for (const directory of ["Homebrew", "bin", "tmp"]) await mkdir(join(root, directory));
  await writeFile(join(root, ".lumo-homebrew-qa"), "isolated upstream Homebrew acceptance");
  await run(
    "/usr/bin/tar",
    ["-xzf", archive, "--strip-components=1", "-C", join(root, "Homebrew")],
    30000,
  );
  await symlink("../Homebrew/bin/brew", join(root, "bin/brew"));
  bootstrap.version = (await run(join(root, "bin/brew"), ["--version"], 30000)).trim();
  assert.equal((await run(join(root, "bin/brew"), ["--prefix"], 30000)).trim(), root);
  const inventory = JSON.parse(
    await run(join(root, "bin/brew"), ["info", "--json=v2", "--installed"], 180000),
  );
  assert.equal(inventory.formulae.length, 0);
  assert.equal(inventory.casks.length, 0);
  bootstrap.emptyPrefixConfirmed = true;
  if (upgradeFromOldTap) {
    // Keep the official tap and package bytes intact. Only this owned test
    // checkout starts at an older upstream commit, as a user's stale tap would.
    const oldCommit = "71a2f8f9250e9213f953abea8dccad1a4aaa8e34";
    await run(join(root, "bin/brew"), ["tap", "anomalyco/tap"], 180000);
    const tap = join(root, "Homebrew/Library/Taps/anomalyco/homebrew-tap");
    await run("/usr/bin/git", ["-C", tap, "fetch", "--depth=1", "origin", oldCommit], 120000);
    await run("/usr/bin/git", ["-C", tap, "checkout", "--detach", oldCommit], 30000);
    assert.match(await readFile(join(tap, "opencode-v2.rb"), "utf8"), /version "2\.2\.5"/);
    bootstrap.staleOfficialTap = { commit: oldCommit, version: "2.2.5" };
  }
  await run(process.execPath, [resolve("scripts/verify-cli-matrix-native.mjs")], 900000, {
    ...environment,
    LUMO_QA_INSTALL_KIND: "homebrew",
    LUMO_QA_AGENTS: agents.join(","),
    LUMO_QA_ISOLATED_HOMEBREW: root,
    LUMO_QA_REPORT: reportPath,
  });
  const report = JSON.parse(await readFile(reportPath, "utf8"));
  assert.equal(report.passed, true);
  assert.equal(report.rows.length, agents.length);
  for (const row of report.rows) {
    assert.equal(row.homebrewDetection, true);
    assert.equal(row.removed, true);
  }
  if (upgradeFromOldTap) {
    assert.match(report.rows[0].install.version, /2\.2\.5/);
    assert.notEqual(
      report.rows[0].update.version,
      report.rows[0].install.version,
      "upstream tap refresh did not discover a newer actual version",
    );
    bootstrap.actualNewerVersion = {
      before: report.rows[0].install.version,
      after: report.rows[0].update.version,
    };
  }
  const final = JSON.parse(
    await run(join(root, "bin/brew"), ["info", "--json=v2", "--installed"], 30000),
  );
  for (const method of packages) {
    const records = method.cask ? final.casks : final.formulae;
    assert(
      !records.some(
        (record) => (method.cask ? record.full_token : record.full_name) === method.formula,
      ),
      "Lumo left its selected package installed",
    );
  }
  // Formula dependencies belong to Homebrew. The product deliberately leaves
  // them installed; only this disposable test prefix is removed in finally.
  bootstrap.remainingDependencies = final.formulae.map((record) => record.full_name);
  bootstrap.finalEmptyPrefix = !final.casks.length && !final.formulae.length;
  bootstrap.passed = true;
} catch (error) {
  bootstrap.passed = false;
  bootstrap.error = String(error);
  throw error;
} finally {
  await writeFile(
    bootstrapPath,
    JSON.stringify({ ...bootstrap, checkedAt: new Date().toISOString() }, null, 2),
  );
  await rm(root, { recursive: true, force: true });
}
