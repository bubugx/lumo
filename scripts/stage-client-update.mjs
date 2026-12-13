import { readFile, writeFile, copyFile, rename, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { verifyMacosUpdate } from "./macos-signing.mjs";
const platform = process.argv[2];
const targets = {
  "mac-arm64": ["aarch64-apple-darwin", "darwin-aarch64"],
  "mac-x64": ["x86_64-apple-darwin", "darwin-x86_64"],
  "windows-x64": ["x86_64-pc-windows-msvc", "windows-x86_64"],
};
if (!targets[platform]) throw new Error("Unsupported desktop update platform");
const root = resolve(import.meta.dirname, "..");
const { version } = JSON.parse(await readFile(resolve(root, "apps/desktop/package.json"), "utf8"));
const releaseNotes = JSON.parse(
  await readFile(resolve(root, `docs/releases/${version}.json`), "utf8"),
);
if (
  releaseNotes.version !== version ||
  typeof releaseNotes.notes !== "string" ||
  !releaseNotes.notes.trim()
)
  throw new Error("当前版本缺少有效更新说明");
const [triple, target] = targets[platform];
const source = resolve(
  root,
  `apps/desktop/src-tauri/target/${triple}/release/bundle`,
  platform.startsWith("mac-") ? "macos/Lumo.app.tar.gz" : `nsis/Lumo_${version}_x64-setup.exe`,
);
const signature = (await readFile(source + ".sig", "utf8")).trim();
const trusted = Buffer.from(signature, "base64").toString().split("\n")[2];
if (!trusted?.split(/\s+/).includes("version:" + version))
  throw new Error("Update signature must bind the current version");
if (platform.startsWith("mac-")) await verifyMacosUpdate(source, process.env, { version });
const data = await readFile(source),
  sha256 = createHash("sha256").update(data).digest("hex");
const extension = platform.startsWith("mac-") ? ".app.tar.gz" : ".exe";
const filename = `Lumo-${version}-${platform}-${sha256.slice(0, 12)}${extension}`;
const directory = resolve(root, process.env.LUMO_CLIENT_OUTPUT || "apps/web/public/downloads");
await copyFile(source, resolve(directory, filename + ".part"));
await rename(resolve(directory, filename + ".part"), resolve(directory, filename));
let metadata;
try {
  metadata = JSON.parse(await readFile(resolve(directory, "updates.json"), "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (metadata?.version !== version) metadata = { version, artifacts: [] };
metadata.notes = releaseNotes.notes;
metadata.artifacts = metadata.artifacts.filter((a) => a.target !== target);
metadata.artifacts.push({
  target,
  url: "/downloads/" + filename,
  signature,
  bytes: (await stat(source)).size,
  sha256,
});
await writeFile(resolve(directory, "updates.json.part"), JSON.stringify(metadata, null, 2) + "\n");
await rename(resolve(directory, "updates.json.part"), resolve(directory, "updates.json"));
console.log(`Staged signed update ${version} ${target}: ${filename}`);
