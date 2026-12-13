import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  assertManifest,
  compileStyles,
  lessPlugin,
  writePluginAssets,
  PLUGIN_ASSET_LIMIT,
} from "../index.ts";

test("Less imports and nesting compile to CSS while preserving runtime tokens and cascade order", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "lumo-less-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = pathToFileURL(folder + "/");
  await writeFile(new URL("tokens.less", root), "@gap: 8px;");
  await writeFile(
    new URL("main.less", root),
    '@import "./tokens.less"; .card { padding: @gap; .label { color: var(--text); width: calc(100% - 8px); } }',
  );
  await writeFile(new URL("override.less", root), ".card { padding: 12px; }");
  const css = await compileStyles(root, ["main.less", "override.less"]);
  assert.match(css, /\.card \.label/);
  assert.match(css, /color: var\(--text\)/);
  assert.match(css, /width: calc\(100% - 8px\)/);
  assert.ok(css.indexOf("padding: 8px") < css.indexOf("padding: 12px"));
  assert.doesNotMatch(css, /@gap|@import/);

  await writeFile(
    new URL("entry.ts", root),
    'import "./main.less"; export { default as inline } from "./main.less?inline";',
  );
  const result = await build({
    absWorkingDir: folder,
    entryPoints: ["entry.ts"],
    bundle: true,
    format: "esm",
    write: false,
    outdir: "out",
    plugins: [lessPlugin()],
  });
  const bundled = result.outputFiles.find((file) => file.path.endsWith(".css"))?.text;
  assert.ok(bundled);
  assert.match(bundled, /\.card \.label/);
  assert.match(bundled, /padding: 8px/);
  const script = result.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  const embedded = await import(
    "data:text/javascript;base64," + Buffer.from(script).toString("base64")
  );
  assert.match(embedded.inline, /\.card \.label/);
  assert.doesNotMatch(embedded.inline, /@gap|@import/);
});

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
