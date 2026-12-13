import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { setTimeout } from "node:timers/promises";
import { verifyPluginArchive } from "../apps/server/src/plugin-package.mjs";

/** npm can accept a publication before its public metadata is available. */
export async function waitForPluginPublication(
  url,
  fetcher = fetch,
  wait = () => setTimeout(5000),
) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const response = await fetcher(url, { signal: AbortSignal.timeout(30000) });
    if (response.status !== 404 || attempt === 59) return response;
    await wait();
  }
}

/** Resume a release from its verified artifacts even when the workspace advances. */
export async function preparedPluginPackages(directory) {
  const path = resolve(directory);
  const items = JSON.parse(
    await readFile(resolve(path, "packages.json"), "utf8"),
  );
  if (!Array.isArray(items) || !items.length)
    throw Error("No prepared plugin packages found");
  const names = new Set(),
    plugins = [];
  for (const item of items) {
    if (!/^@lumo-app\/[a-z0-9._-]+$/.test(item.name) || names.has(item.name))
      throw Error("Invalid or duplicate prepared plugin name");
    names.add(item.name);
    const file = resolve(
      path,
      `${item.name.slice(1).replace("/", "-")}-${item.version}.tgz`,
    );
    if (dirname(file) !== path || resolve(item.file) !== file)
      throw Error(`Prepared package path differs: ${item.name}`);
    const bytes = await readFile(file);
    if (
      bytes.length !== item.bytes ||
      "sha512-" + createHash("sha512").update(bytes).digest("base64") !==
        item.integrity
    )
      throw Error(`Prepared package changed: ${item.name}`);
    const { metadata, manifest } = await verifyPluginArchive(bytes);
    if (
      metadata?.name !== item.name ||
      metadata.version !== item.version ||
      manifest.version !== item.version ||
      !metadata.lumo?.publisherId ||
      !isDeepStrictEqual(metadata.lumo.manifest, manifest)
    )
      throw Error(`Prepared package metadata differs: ${item.name}`);
    plugins.push({
      package: metadata,
      manifest,
      artifact: {
        name: item.name,
        version: item.version,
        file,
        bytes: bytes.length,
        integrity: item.integrity,
      },
    });
  }
  return plugins;
}

/** The same official package set is used for packing and server registration. */
export async function pluginPackages(
  root = resolve(import.meta.dirname, ".."),
) {
  const directory = resolve(root, "plugins");
  const plugins = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory()) continue;
    const path = resolve(directory, entry.name);
    let manifest;
    try {
      manifest = JSON.parse(
        await readFile(resolve(path, "lumo.plugin.json"), "utf8"),
      );
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const pkg = JSON.parse(
      await readFile(resolve(path, "package.json"), "utf8"),
    );
    if (
      !pkg.name?.startsWith("@lumo-app/") ||
      !pkg.lumo?.publisherId ||
      pkg.version !== manifest.version
    )
      throw Error(`Invalid official plugin metadata: ${entry.name}`);
    plugins.push({ directory: path, package: pkg, manifest });
  }
  if (!plugins.length) throw Error("No official plugin packages found");
  return plugins;
}
