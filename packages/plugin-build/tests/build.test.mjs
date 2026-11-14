import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertManifest,
  writePluginAssets,
  PLUGIN_ASSET_LIMIT,
} from "../index.mjs";

test("manifest equality ignores JSON key order and rejects release metadata drift", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "lumo-plugin-build-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = pathToFileURL(folder + "/");
  await writeFile(
    new URL("lumo.plugin.json", root),
    JSON.stringify({ id: "test.plugin", version: "1.0.0" }),
  );
  await writeFile(
    new URL("package.json", root),
    JSON.stringify({
      lumo: { manifest: { version: "1.0.0", id: "test.plugin" } },
    }),
  );
  await assertManifest(root);
  await writeFile(
    new URL("package.json", root),
    JSON.stringify({
      lumo: { manifest: { version: "2.0.0", id: "test.plugin" } },
    }),
  );
  await assert.rejects(assertManifest(root), /清单不一致/);
});

test("asset limits count UTF-8 bytes and reject oversized builds before replacing files", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "lumo-plugin-build-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = pathToFileURL(folder + "/");
  await writeFile(new URL("index.js", root), "previous");
  await assert.rejects(
    writePluginAssets(root, {
      "index.js": "next",
      "panel.html": "字".repeat(Math.ceil(PLUGIN_ASSET_LIMIT / 3)),
    }),
    /2 MiB/,
  );
  assert.equal(await readFile(new URL("index.js", root), "utf8"), "previous");
  await assert.rejects(access(new URL("panel.html", root)));
});
