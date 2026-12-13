// Publish locally built clients through Actions after their verified server staging.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { clientDownloadURL } from "@lumo/protocol/client-download";
import { deploymentEnvironment, deploymentOrigin } from "./deployment-environment.mjs";
import { platforms } from "./github-release.mjs";
import { verifyUpdateSignature } from "./update-signature.mjs";

const environment = deploymentEnvironment();
const origin = deploymentOrigin(environment);
const { version } = JSON.parse(await readFile("apps/desktop/package.json", "utf8"));
const get = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  assert.ok(response.ok, `Hosted client request failed: HTTP ${response.status}`);
  return response;
};
const latest = await (await get(origin + "/downloads/latest.json")).json();
const updates = await (await get(origin + "/downloads/updates.json")).json();
assert.equal(updates.version, version, "The server must stage the current source version first");
assert.ok(environment.LUMO_UPDATER_PUBLIC_KEY?.trim(), "Missing updater verification key");
const output = resolve(environment.LUMO_CLIENT_OUTPUT || "work/hosted-client-output");
for (const [platform, target] of Object.entries(platforms)) {
  const directory = resolve(output, platform);
  await mkdir(directory, { recursive: true });
  const installer = latest.artifacts.find((item) => item.platform === platform);
  assert.ok(installer, `Missing installer: ${platform}`);
  if (platform !== "android") assert.equal(installer.version, version);
  const update = target && updates.artifacts.find((item) => item.target === target);
  if (target) assert.ok(update, `Missing updater package: ${target}`);
  const manifests = [installer, ...(update ? [update] : [])];
  const local = [];
  for (const item of manifests) {
    const url = new URL(clientDownloadURL(item), origin);
    assert.ok(url.origin === origin || url.hostname === "github.com", "Unexpected artifact host");
    const filename = url.pathname.split("/").pop();
    assert.match(filename, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    assert.ok(
      Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= 512 * 1024 * 1024,
    );
    const bytes = Buffer.from(await (await get(url)).arrayBuffer());
    assert.equal(bytes.length, item.bytes, `Artifact size differs: ${platform}`);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), item.sha256);
    if (item === update)
      verifyUpdateSignature(environment.LUMO_UPDATER_PUBLIC_KEY, item, version, bytes);
    await writeFile(resolve(directory, filename), bytes);
    const { downloadUrl: _downloadUrl, ...metadata } = item;
    local.push({ ...metadata, url: "/downloads/" + filename });
  }
  await writeFile(resolve(directory, "latest.json"), JSON.stringify({ artifacts: [local[0]] }));
  if (update)
    await writeFile(
      resolve(directory, "updates.json"),
      JSON.stringify({ version, notes: updates.notes, artifacts: [local[1]] }),
    );
  console.log(`Verified hosted client: ${platform} ${installer.version}`);
}
