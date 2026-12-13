import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";

// Inspect the deliverable, then run native QA with LUMO_AGENTPLAY_PACKAGE
// pointing at this extracted package instead of the source workspace.
const pkg = JSON.parse(await readFile("plugins/agentplay/package.json", "utf8"));
const archive = resolve(
  process.argv[2] || `work/agentplay-js-final-package/lumo-app-agentplay-${pkg.version}.tgz`,
);
const output = resolve("work/agentplay-js-final-package/extracted");
const names = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
  .trim()
  .split("\n")
  .sort();
const allowed = [
  "LICENSE",
  "NOTICE",
  "panel.html",
  "index.js",
  "schema/agentplay-v1.schema.json",
  "lumo.plugin.json",
  "package.json",
  "UPSTREAM.json",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "icon.svg",
  "VIEWER_LICENSES.txt",
]
  .map((name) => "package/" + name)
  .sort();
assert.deepEqual(names, allowed, "安装包包含非预期文件");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
execFileSync("tar", ["-xzf", archive, "-C", output]);
const directory = join(output, "package");
const packed = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
const manifest = JSON.parse(await readFile(join(directory, "lumo.plugin.json"), "utf8"));
assert.equal(packed.version, pkg.version);
assert.deepEqual(packed.lumo.manifest, manifest);
assert.equal(packed.dependencies, undefined, "插件运行时不应安装外部依赖");
for (const name of ["index.js", "panel.html"]) {
  const bytes = await readFile(join(directory, name));
  assert.ok(bytes.length <= 2 * 1024 * 1024, "超过宿主资源大小限制");
  assert.equal(
    Buffer.compare(bytes, await readFile(join("plugins/agentplay", name))),
    0,
    "安装包与本地构建内容不一致",
  );
}
execFileSync(process.execPath, ["--check", join(directory, "index.js")]);
const bytes = await readFile(archive);
const report = {
  archive,
  directory,
  version: packed.version,
  files: names,
  bytes: bytes.length,
  integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64"),
  noPythonFilesOrRuntime: true,
  exactBuildAssets: true,
  checkedAt: new Date().toISOString(),
};
await writeFile("work/agentplay-js-final-package/result.json", JSON.stringify(report, null, 2));
console.log("PASS npm 安装包：精确文件清单、无 Python、构建一致、JavaScript 语法检查");
console.log(directory);
