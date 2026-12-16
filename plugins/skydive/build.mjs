import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const manifest = JSON.parse(await readFile(new URL("lumo.plugin.json", import.meta.url)));
const pkg = JSON.parse(await readFile(new URL("package.json", import.meta.url)));
assert.deepEqual(pkg.lumo.manifest, manifest);
await build({
  entryPoints: [fileURLToPath(new URL("src/background.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("index.js", import.meta.url)),
  bundle: true,
  format: "iife",
  minify: true,
});
for (const file of pkg.files) await readFile(new URL(file, import.meta.url));
