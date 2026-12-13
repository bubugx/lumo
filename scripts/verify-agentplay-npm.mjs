import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const pkg = JSON.parse(await readFile("plugins/agentplay/package.json", "utf8"));
const deadline = Date.now() + 600000;
let meta;
for (;;) {
  const response = await fetch(
    `https://registry.npmjs.org/${encodeURIComponent(pkg.name)}/${pkg.version}`,
    { headers: { "cache-control": "no-cache" }, signal: AbortSignal.timeout(20000) },
  );
  if (response.ok) {
    meta = await response.json();
    break;
  }
  if (response.status !== 404 || Date.now() > deadline)
    throw Error(`npm package unavailable: HTTP ${response.status}`);
  console.log("npm publication processing; retrying in 15 seconds");
  await new Promise((done) => setTimeout(done, 15000));
}
assert.equal(meta.name, pkg.name);
assert.equal(meta.version, pkg.version);
assert.equal(new URL(meta.dist.tarball).origin, "https://registry.npmjs.org");
const bytes = Buffer.from(await (await fetch(meta.dist.tarball)).arrayBuffer());
const local = await readFile(
  process.env.LUMO_AGENTPLAY_ARCHIVE ||
    `work/agentplay-js-final-package/lumo-app-agentplay-${pkg.version}.tgz`,
);
assert.equal(Buffer.compare(bytes, local), 0);
assert.equal("sha512-" + createHash("sha512").update(bytes).digest("base64"), meta.dist.integrity);
await writeFile(
  "work/deploy/agentplay-npm-result.json",
  JSON.stringify(
    {
      name: meta.name,
      version: meta.version,
      tarball: meta.dist.tarball,
      integrity: meta.dist.integrity,
      bytes: bytes.length,
      exactTestedPackage: true,
      checkedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
);
console.log("PASS public npm package exact bytes and SHA-512");
