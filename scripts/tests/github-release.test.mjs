import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { clientDownloadURL } from "@lumo/protocol/client-download";
import { createApp } from "../../apps/server/src/app.ts";
import { releaseBase, verifyBytes } from "../github-release.mjs";

test("download URL uses a versioned GitHub attachment and keeps support for legacy installs", () => {
  const path = "/downloads/Lumo-test.apk";
  const base = releaseBase("example/lumo", "v0.1.60");
  assert.equal(clientDownloadURL({ url: path }), path);
  assert.equal(
    clientDownloadURL({ url: path, downloadUrl: base + "Lumo-test.apk" }),
    base + "Lumo-test.apk",
  );
  for (const downloadUrl of [
    "https://github.com.evil.test/a/b/releases/download/v0.1.60/Lumo-test.apk",
    base + "other.apk",
    base + "Lumo-test.apk?token=foo",
    "javascript:alert(1)",
  ])
    assert.equal(clientDownloadURL({ url: path, downloadUrl }), undefined);
  assert.equal(clientDownloadURL({ url: "/downloads/../private" }), undefined);
});

test("GitHub registration copies only metadata and preserves old Android download redirects", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lumo-release-test-"));
  const published = join(dir, "published");
  const publisher = resolve(import.meta.dirname, "../publish-downloads-remote.mjs");
  let app;
  try {
    await mkdir(published);
    for (const version of ["0.1.60", "0.1.61", "0.1.61"]) {
      const incoming = await mkdtemp(join(dir, "incoming-"));
      const filename = `Lumo-${version}-android.apk`;
      const url = "/downloads/" + filename;
      const downloadUrl = releaseBase("example/lumo", "v" + version) + filename;
      await writeFile(
        join(incoming, "latest.json"),
        JSON.stringify({ artifacts: [{ platform: "android", version, url, downloadUrl }] }),
      );
      execFileSync(process.execPath, [publisher, incoming, published]);
    }
    assert.deepEqual((await readdir(published)).sort(), ["github-redirects.json", "latest.json"]);
    const latest = JSON.parse(await readFile(join(published, "latest.json"), "utf8"));
    assert.equal(latest.artifacts[0].version, "0.1.61");
    assert.deepEqual(
      latest.history.map((item) => item.version),
      ["0.1.60"],
    );
    app = await createApp({ database: ":memory:", downloadDirectory: published });
    assert.deepEqual((await app.inject("/downloads/latest.json")).json(), {
      artifacts: latest.artifacts,
    });
    const legacy = await app.inject("/downloads/Lumo-0.1.60-android.apk");
    assert.equal(legacy.statusCode, 302);
    assert.equal(
      legacy.headers.location,
      releaseBase("example/lumo", "v0.1.60") + "Lumo-0.1.60-android.apk",
    );
    assert.equal((await app.inject("/downloads/unregistered.apk")).statusCode, 404);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("checks the size and SHA-256 of a hosted release", async () => {
  const bytes = Buffer.from("release bytes");
  const expected = {
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  await verifyBytes(expected, [bytes.subarray(0, 4), bytes.subarray(4)]);
  await assert.rejects(verifyBytes(expected, [Buffer.alloc(bytes.length)]), /SHA-256 mismatch/);
  await assert.rejects(
    verifyBytes(expected, [Buffer.concat([bytes, bytes])]),
    /exceeds declared size/,
  );
});
