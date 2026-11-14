import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
const root = resolve(import.meta.dirname, "..");
const [
  beforePath,
  afterPath,
  outputPath = "work/deploy/bundle-comparison.json",
] = process.argv.slice(2).filter((arg) => arg !== "--");
if (!beforePath || !afterPath)
  throw Error(
    "用法: pnpm bundle:compare <before.json> <after.json> [output.json]",
  );
const [before, after] = await Promise.all(
  [beforePath, afterPath].map((path) =>
    readFile(resolve(root, path), "utf8").then(JSON.parse),
  ),
);
const rows = [];
function add(name, a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return;
  rows.push({
    name,
    beforeBytes: a,
    afterBytes: b,
    savedBytes: a - b,
    reductionPercent: a ? Number((((a - b) / a) * 100).toFixed(2)) : null,
  });
}
for (const name of Object.keys(after.frontends || {})) {
  add(
    `${name} initial JS/CSS`,
    before.frontends?.[name]?.initialBytes,
    after.frontends[name].initialBytes,
  );
  add(
    `${name} all assets`,
    before.frontends?.[name]?.totalBytes,
    after.frontends[name].totalBytes,
  );
}
for (const name of Object.keys(after.plugins || {})) {
  add(
    `${name} plugin assets`,
    before.plugins?.[name]?.totalAssetBytes,
    after.plugins[name].totalAssetBytes,
  );
  add(
    `${name} packed archive`,
    before.plugins?.[name]?.pack?.bytes,
    after.plugins[name].pack?.bytes,
  );
}
for (const platform of Object.keys(after.native || {}))
  add(
    `${platform} native`,
    before.native?.[platform]?.bytes,
    after.native[platform].bytes,
  );
const output = resolve(root, outputPath);
await mkdir(dirname(output), { recursive: true });
await writeFile(
  output,
  JSON.stringify(
    {
      at: new Date().toISOString(),
      before: beforePath,
      after: afterPath,
      units: "bytes",
      notes:
        "Native rows compare artifact snapshots. Check build timestamps and source equivalence before attributing their deltas to these changes; unchanged older platform artifacts are not rebuilds. Raw assets, transfer compression and packed archives have different measurement scopes.",
      rows,
    },
    null,
    2,
  ) + "\n",
);
console.table(rows);
