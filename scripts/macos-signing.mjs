import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
export const { certificateSha1 } = JSON.parse(
  readFileSync(new URL("../apps/desktop/src-tauri/macos-signing.json", import.meta.url), "utf8"),
);
if (!/^[A-F0-9]{40}$/.test(certificateSha1))
  throw Error("Invalid pinned macOS signing certificate");

export function macosBuildConfig(environment, { development = false } = {}) {
  if (development || environment.LUMO_MACOS_CHECK_BUILD === "1")
    return {
      identifier: `studio.lumo.desktop.${development ? "dev" : "check"}`,
      ...(development ? { productName: "Lumo Dev" } : {}),
      bundle: { macOS: { signingIdentity: "-" } },
    };
  if (
    environment.APPLE_SIGNING_IDENTITY &&
    environment.APPLE_SIGNING_IDENTITY.trim().toUpperCase() !== certificateSha1
  )
    throw Error(
      "macOS releases must use the pinned signing certificate; restore its private backup instead of replacing its identity",
    );
  return { bundle: { macOS: { signingIdentity: certificateSha1 } } };
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${command} failed: ${result.stderr.trim()}`);
  return result.stdout + result.stderr;
}

export function verifyMacosApp(app, environment, { version, development = false } = {}) {
  const config = macosBuildConfig(environment, { development });
  const identifier = config.identifier || "studio.lumo.desktop";
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures", app]);
  const details = run("/usr/bin/codesign", [
    "--display",
    "--verbose=4",
    "--requirements",
    "-",
    app,
  ]);
  if (!details.split("\n").includes(`Identifier=${identifier}`))
    throw Error(`macOS signing identifier must be ${identifier}`);
  const plist = app + "/Contents/Info.plist";
  const bundleId = run("/usr/bin/plutil", [
    "-extract",
    "CFBundleIdentifier",
    "raw",
    "-o",
    "-",
    plist,
  ]).trim();
  if (bundleId !== identifier) throw Error(`macOS bundle identifier must be ${identifier}`);
  if (
    version &&
    run("/usr/bin/plutil", [
      "-extract",
      "CFBundleShortVersionString",
      "raw",
      "-o",
      "-",
      plist,
    ]).trim() !== version
  )
    throw Error("macOS application version does not match the release");
  if (development || environment.LUMO_MACOS_CHECK_BUILD === "1") return;
  if (/Signature=adhoc|\bcdhash\b/.test(details))
    throw Error(
      "macOS release has an ad hoc or hash-bound identity; use the persistent signing certificate to preserve permissions",
    );
  if (!details.toUpperCase().includes(certificateSha1))
    throw Error(
      "The application designated requirement does not pin the persistent signing certificate",
    );
  const requirement = `identifier "studio.lumo.desktop" and certificate leaf = H"${certificateSha1}"`;
  run("/usr/bin/codesign", [
    "--verify",
    "--strict",
    "--all-architectures",
    "-R=" + requirement,
    app,
  ]);
}

export async function verifyMacosUpdate(archive, environment, { version } = {}) {
  macosBuildConfig(environment);
  const directory = await mkdtemp(resolve(tmpdir(), "lumo-signing-"));
  try {
    run("/usr/bin/tar", ["-xzf", archive, "-C", directory]);
    verifyMacosApp(resolve(directory, "Lumo.app"), environment, { version });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  verifyMacosApp(resolve(process.argv[2]), process.env, {
    development: process.argv.includes("--development"),
  });
