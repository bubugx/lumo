import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { desktopReleaseVersion, repositoryRoot } from "./desktop-release-version.mjs";
import { platforms } from "./lib/release-platforms.mjs";
import { serviceOrigin } from "./deployment-environment.mjs";

export function validateReleaseSource(source, expected) {
  serviceOrigin(source.publicOrigin, "release publicOrigin");
  for (const key of [
    "sourceSha",
    "desktopVersion",
    "mobileVersion",
    "platform",
    "kind",
    "publicOrigin",
  ])
    if (source[key] !== expected[key]) throw Error(`Release source mismatch: ${key}`);
  if (source.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(source.sourceSha))
    throw Error("Invalid release source metadata");
  return source;
}

export async function recordReleaseSource(
  platform,
  directory,
  { check = false, publicOrigin } = {},
) {
  publicOrigin = serviceOrigin(publicOrigin, "release publicOrigin");
  if (!Object.hasOwn(platforms, platform)) throw Error("Unsupported release platform");
  const { version } = await desktopReleaseVersion();
  const mobile = JSON.parse(
    await readFile(resolve(repositoryRoot, "apps/mobile/package.json"), "utf8"),
  );
  const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim();
  if (process.env.LUMO_RELEASE_SHA && sourceSha !== process.env.LUMO_RELEASE_SHA)
    throw Error("Builder HEAD does not match the verified release source");
  // Hosted builders relocate the local mirror configuration; all other tracked
  // inputs must still match HEAD when claiming this source for an archive.
  execFileSync("git", ["diff", "--quiet", "HEAD", "--", ".", ":(exclude).cargo/config.toml"], {
    cwd: repositoryRoot,
    stdio: "pipe",
  });
  const source = {
    schemaVersion: 1,
    sourceSha,
    desktopVersion: version,
    mobileVersion: mobile.version,
    platform,
    kind: check ? "check" : "release",
    publicOrigin,
  };
  await writeFile(
    resolve(directory, "release-source.json"),
    JSON.stringify(source, null, 2) + "\n",
  );
  return source;
}
