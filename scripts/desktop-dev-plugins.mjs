import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { pluginPackages } from "./plugin-packages.mjs";

const ignored = new Set(["node_modules", "dist", ".cache", ".DS_Store"]);

async function fingerprint(directory, files, hash = createHash("sha256")) {
  for (const file of files.sort()) {
    const content = await readFile(resolve(directory, file));
    hash.update(JSON.stringify([file, content.length]));
    hash.update(content);
  }
  return hash.digest("hex");
}

async function sourceFiles(directory, outputs = [], prefix = "") {
  const files = [];
  for (const entry of await readdir(resolve(directory, prefix), {
    withFileTypes: true,
  })) {
    const name = prefix + entry.name;
    if (
      ignored.has(entry.name) ||
      name.endsWith(".tsbuildinfo") ||
      outputs.includes(name)
    )
      continue;
    if (entry.isDirectory())
      files.push(...(await sourceFiles(directory, outputs, name + "/")));
    else if (entry.isFile() || entry.isSymbolicLink()) files.push(name);
  }
  return files;
}

async function optional(read) {
  try {
    return await read();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export async function buildDevPlugins(root, env) {
  const started = performance.now();
  const plugins = await pluginPackages(root);
  const cache = resolve(root, ".cache/desktop-plugins");
  const sharedHash = async () => {
    const buildEnv = Object.entries(env)
      .filter(([key]) => key.startsWith("VITE_") || key === "NODE_ENV")
      .sort();
    const hash = createHash("sha256").update(
      JSON.stringify([
        process.version,
        process.platform,
        process.arch,
        buildEnv,
      ]),
    );
    for (const file of [".npmrc", "node_modules/.modules.yaml"]) {
      const content = await optional(() => readFile(resolve(root, file)));
      hash.update(JSON.stringify([file, content?.length ?? null]));
      if (content) hash.update(content);
    }
    const packages = await sourceFiles(resolve(root, "packages"));
    return fingerprint(
      root,
      [
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        ...packages.map((file) => "packages/" + file),
      ],
      hash,
    );
  };
  const shared = await sharedHash();
  const plans = await Promise.all(
    plugins.map(async ({ directory, package: pkg, manifest }) => {
      const outputs = [manifest.entry, manifest.panel].filter(Boolean);
      const generated = [...outputs, "VIEWER_LICENSES.txt"];
      const sourceHash = async () =>
        fingerprint(directory, await sourceFiles(directory, generated));
      const source = await sourceHash();
      const record = resolve(cache, basename(directory) + ".json");
      const saved = await optional(() => readFile(record, "utf8"));
      const assets =
        saved && (await optional(() => fingerprint(directory, outputs)));
      const fresh = Boolean(
        assets && saved === JSON.stringify([shared, source, assets]),
      );
      return {
        directory,
        name: pkg.name,
        outputs,
        source,
        sourceHash,
        record,
        fresh,
      };
    }),
  );
  const pending = plans.filter((plugin) => !plugin.fresh);
  const reused = plans.length - pending.length;
  if (pending.length) {
    console.log(
      `[Lumo] Building ${pending.length} local plugins (${reused} cached).`,
    );
    const filters = pending.flatMap((plugin) => ["--filter", plugin.name]);
    const build = spawnSync(
      "pnpm",
      [...filters, "--workspace-concurrency=0", "-r", "run", "build"],
      {
        cwd: root,
        env,
        stdio: "inherit",
        shell: process.platform === "win32",
      },
    );
    if (build.error) throw build.error;
    if (build.status !== 0) throw new Error("Local plugin build failed");
    // Only cache outputs from a successful build whose inputs stayed stable.
    if ((await sharedHash()) === shared) {
      await mkdir(cache, { recursive: true });
      await Promise.all(
        pending.map(
          async ({ directory, outputs, source, sourceHash, record }) => {
            const assets = await fingerprint(directory, outputs);
            if ((await sourceHash()) !== source) return;
            const temporary = record + "." + randomUUID() + ".tmp";
            await writeFile(
              temporary,
              JSON.stringify([shared, source, assets]),
            );
            await rename(temporary, record);
          },
        ),
      );
    }
  }
  console.log(
    `[Lumo] Local plugins ready in ${((performance.now() - started) / 1000).toFixed(2)}s (${reused}/${plans.length} cached).`,
  );
  return plugins.map((plugin) => plugin.directory);
}
