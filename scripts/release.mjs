import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { deploymentEnvironment, deploymentHost } from "./deployment-environment.mjs";
import { releaseBase, validateManifests } from "./github-release.mjs";

const { values } = parseArgs({
  options: {
    tag: { type: "string" },
    help: { type: "boolean" },
  },
});
if (values.help || !values.tag) {
  console.log("pnpm run release --tag v0.1.60");
  console.log(
    "Verify a published GitHub Release and register its download links and signed update metadata on your Lumo server.",
  );
  if (!values.help) process.exitCode = 1;
} else {
  const environment = deploymentEnvironment();
  deploymentHost(environment);
  const repository = environment.LUMO_GITHUB_REPOSITORY;
  const base = releaseBase(repository, values.tag);
  const get = async (url, accept = "application/vnd.github+json") => {
    const response = await fetch(url, {
      headers: { Accept: accept },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw Error(`GitHub request failed (HTTP ${response.status}): ${url}`);
    return response;
  };
  const release = await (
    await get(`https://api.github.com/repos/${repository}/releases/tags/${values.tag}`)
  ).json();
  if (release.draft || release.tag_name !== values.tag || !release.published_at)
    throw Error("The release must be publicly available under the requested tag");
  const assets = new Map(release.assets.map((asset) => [asset.browser_download_url, asset]));
  const verifyAsset = (url, size, sha256) => {
    const asset = assets.get(url);
    if (asset?.state !== "uploaded" || asset.size !== size || asset.digest !== `sha256:${sha256}`)
      throw Error(`GitHub release asset size or SHA-256 mismatch: ${url}`);
  };
  const [latest, updates] = await Promise.all(
    ["latest.json", "updates.json"].map(async (file) => {
      const url = base + file;
      const id = assets.get(url)?.id;
      if (!Number.isSafeInteger(id) || id <= 0) throw Error(`Missing release manifest: ${url}`);
      const assetUrl = `https://api.github.com/repos/${repository}/releases/assets/${id}`;
      const bytes = Buffer.from(
        await (await get(assetUrl, "application/octet-stream")).arrayBuffer(),
      );
      verifyAsset(url, bytes.length, createHash("sha256").update(bytes).digest("hex"));
      return JSON.parse(bytes.toString("utf8"));
    }),
  );
  validateManifests(latest, updates, base, values.tag);
  for (const item of latest.artifacts) verifyAsset(item.downloadUrl, item.bytes, item.sha256);
  for (const item of updates.artifacts) verifyAsset(item.url, item.bytes, item.sha256);
  const directory = await mkdtemp(join(tmpdir(), "lumo-release-"));
  const run = (script) =>
    new Promise((done, reject) => {
      const child = spawn(process.execPath, ["--experimental-strip-types", script], {
        env: { ...environment, LUMO_CLIENT_OUTPUT: directory, LUMO_DOWNLOAD_METADATA_ONLY: "1" },
        stdio: "inherit",
      });
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0 ? done() : reject(Error(`${script} exited ${code}`)),
      );
    });
  try {
    await writeFile(join(directory, "latest.json"), JSON.stringify(latest));
    await writeFile(join(directory, "updates.json"), JSON.stringify(updates));
    await run("scripts/publish-client-update-over-ssh.mjs");
    await run("scripts/publish-downloads.mjs");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
