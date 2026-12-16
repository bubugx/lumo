import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { verifyPluginArchive } from "../../../apps/server/src/plugin-package.ts";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("Skydive installs as a self-contained verified plugin archive", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lumo-skydive-pack-"));
  try {
    execFileSync(process.execPath, [resolve(import.meta.dirname, "../build.mjs")], {
      stdio: "pipe",
    });
    const packed = JSON.parse(
      execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", directory], {
        cwd: resolve(import.meta.dirname, ".."),
        encoding: "utf8",
      }),
    )[0];
    const { metadata, manifest } = await verifyPluginArchive(
      await readFile(join(directory, packed.filename)),
    );
    assert.equal(manifest.id, "lumo.skydive");
    assert.equal(manifest.panel, undefined);
    assert.equal(manifest.contributes, undefined);
    assert.equal(manifest.entry, "index.js");
    assert.deepEqual(manifest.permissions, ["computer.control"]);
    assert.deepEqual(metadata.lumo.manifest, manifest);
    for (const required of ["index.js", "icon.svg", "THIRD_PARTY_NOTICES.md", "README.md"]) {
      assert(
        packed.files.some((file) => file.path === required),
        required,
      );
    }
    assert(!packed.files.some((file) => /tests\/|\.swift$|node_modules|\.env/.test(file.path)));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
