import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { verifyPluginArchive } from "../apps/server/src/plugin-package.mjs";
import {
  pluginPackages,
  preparedPluginPackages,
  waitForPluginPublication,
} from "./plugin-packages.mjs";

const { values } = parseArgs({
  options: {
    "pack-only": { type: "boolean", default: false },
    prepared: { type: "boolean", default: false },
    directory: { type: "string", default: "work/plugin-packages" },
  },
});
const root = resolve(import.meta.dirname, "..");
const directory = resolve(root, values.directory);
await mkdir(directory, { recursive: true });
const packages = values.prepared
    ? await preparedPluginPackages(directory)
    : await pluginPackages(root),
  prepared = [];
const run = (command, args, cwd = root) =>
  new Promise((done, reject) => {
    const windows =
      process.platform === "win32" && ["pnpm", "npm"].includes(command);
    const child = spawn(windows ? `${command}.cmd` : command, args, {
      cwd,
      stdio: "inherit",
      shell: windows,
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? done() : reject(Error(`${command} exited ${code}`)),
    );
  });

// Prepare and validate every package before starting the first publication.
for (const plugin of packages) {
  if (values.prepared) {
    prepared.push(plugin.artifact);
    continue;
  }
  await run(
    "pnpm",
    ["pack", "--pack-destination", directory],
    plugin.directory,
  );
  const file = resolve(
    directory,
    `${plugin.package.name.replace(/^@/, "").replace("/", "-")}-${plugin.package.version}.tgz`,
  );
  const bytes = await readFile(file);
  const { metadata } = await verifyPluginArchive(bytes, plugin.manifest);
  if (!isDeepStrictEqual(metadata.lumo, plugin.package.lumo))
    throw Error(`Pack metadata mismatch: ${plugin.package.name}`);
  const item = {
    name: plugin.package.name,
    version: plugin.package.version,
    file,
    bytes: bytes.length,
    integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64"),
  };
  prepared.push(item);
}
await writeFile(
  resolve(directory, "packages.json"),
  JSON.stringify(prepared, null, 2) + "\n",
);
if (!values["pack-only"]) {
  await run("npm", ["whoami", "--registry=https://registry.npmjs.org"]);
  for (const item of prepared) {
    const url = `https://registry.npmjs.org/${encodeURIComponent(item.name)}/${item.version}`;
    let response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (response.status === 404) {
      await run("npm", [
        "publish",
        item.file,
        "--access",
        "public",
        "--registry=https://registry.npmjs.org",
      ]);
      response = await waitForPluginPublication(url);
    }
    if (!response.ok)
      throw Error(
        `Cannot verify ${item.name}@${item.version}: HTTP ${response.status}`,
      );
    const published = await response.json();
    const plugin = packages.find((plugin) => plugin.package.name === item.name);
    if (!isDeepStrictEqual(published.lumo, plugin.package.lumo))
      throw Error(`Published metadata differs: ${item.name}`);
    if (published.dist?.integrity !== item.integrity) {
      // Repacking can change gzip framing while retaining the exact TAR bytes.
      // Existing versions remain immutable; only an identical payload is reusable.
      if (
        new URL(published.dist?.tarball).origin !== "https://registry.npmjs.org"
      )
        throw Error("Unexpected package origin");
      const download = await fetch(published.dist.tarball, {
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
      if (!download.ok)
        throw Error(`Cannot download published package: ${item.name}`);
      const bytes = Buffer.from(await download.arrayBuffer());
      if (
        "sha512-" + createHash("sha512").update(bytes).digest("base64") !==
        published.dist.integrity
      )
        throw Error("Published package integrity mismatch");
      await verifyPluginArchive(bytes, plugin.manifest);
      if (!gunzipSync(bytes).equals(gunzipSync(await readFile(item.file))))
        throw Error(
          `Published payload differs: ${item.name}@${item.version}; publish a new version`,
        );
    }
    console.log(`Verified npm package ${item.name}@${item.version}`);
  }
}
