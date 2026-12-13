import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import {
  pluginPackages,
  preparedPluginPackages,
  waitForPluginPublication,
} from "../plugin-packages.mjs";
import { verifyPluginArchive } from "../../apps/server/src/plugin-package.mjs";

const { c: tarCreate } = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("tar");

test("publication verification waits for npm metadata propagation without publishing again", async () => {
  const statuses = [404, 404, 200];
  let calls = 0,
    waits = 0;
  const response = await waitForPluginPublication(
    "https://registry.npmjs.org/@lumo-app/example/1.0.0",
    async () => new Response(null, { status: statuses[calls++] }),
    async () => {
      waits++;
    },
  );
  assert.equal(response.status, 200);
  assert.equal(calls, 3);
  assert.equal(waits, 2);
});

test("publication verification returns permanent errors immediately and bounds missing metadata", async () => {
  let waits = 0;
  const wait = async () => {
    waits++;
  };
  assert.equal(
    (
      await waitForPluginPublication(
        "https://registry.npmjs.org/example",
        async () => new Response(null, { status: 403 }),
        wait,
      )
    ).status,
    403,
  );
  assert.equal(waits, 0);
  assert.equal(
    (
      await waitForPluginPublication(
        "https://registry.npmjs.org/example",
        async () => new Response(null, { status: 404 }),
        wait,
      )
    ).status,
    404,
  );
  assert.equal(waits, 59);
});

async function fixture(t, { mismatchedManifest = false } = {}) {
  const root = await mkdtemp(resolve(tmpdir(), "lumo-prepared-plugins-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = resolve(root, "release");
  await mkdir(directory);
  await mkdir(resolve(root, "package"));
  const manifest = {
    apiVersion: 1,
    id: "lumo.example",
    name: "Example",
    version: "1.0.0",
    permissions: [],
    panel: "panel.html",
  };
  const pkg = {
    name: "@lumo-app/example",
    version: "1.0.0",
    lumo: {
      publisherId: "publisher",
      manifest: mismatchedManifest
        ? { ...manifest, name: "Different" }
        : manifest,
    },
  };
  await writeFile(resolve(root, "package/package.json"), JSON.stringify(pkg));
  await writeFile(
    resolve(root, "package/lumo.plugin.json"),
    JSON.stringify(manifest),
  );
  await writeFile(resolve(root, "package/panel.html"), "<h1>Example</h1>");
  const chunks = [];
  for await (const chunk of tarCreate({ cwd: root, gzip: true }, ["package"]))
    chunks.push(chunk);
  const bytes = Buffer.concat(chunks),
    file = resolve(directory, "lumo-app-example-1.0.0.tgz");
  const item = {
    name: pkg.name,
    version: pkg.version,
    file,
    bytes: bytes.length,
    integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64"),
  };
  await writeFile(file, bytes);
  await writeFile(resolve(directory, "packages.json"), JSON.stringify([item]));
  return { root, directory, file, pkg, manifest };
}

test("a prepared release keeps its packaged version after workspace development advances", async (t) => {
  const { root, directory, pkg, manifest } = await fixture(t);
  const source = resolve(root, "plugins/example");
  await mkdir(source, { recursive: true });
  const nextManifest = { ...manifest, version: "2.0.0" };
  await writeFile(
    resolve(source, "lumo.plugin.json"),
    JSON.stringify(nextManifest),
  );
  await writeFile(
    resolve(source, "package.json"),
    JSON.stringify({
      ...pkg,
      version: "2.0.0",
      lumo: { ...pkg.lumo, manifest: nextManifest },
    }),
  );
  assert.equal((await pluginPackages(root))[0].package.version, "2.0.0");
  const frozen = await preparedPluginPackages(directory);
  assert.equal(frozen[0].package.version, "1.0.0");
  assert.deepEqual(frozen[0].manifest, manifest);
});

test("a modified archive cannot resume an approved prepared release", async (t) => {
  const { directory, file } = await fixture(t);
  await writeFile(
    file,
    Buffer.concat([await readFile(file), Buffer.from([0])]),
  );
  await assert.rejects(
    preparedPluginPackages(directory),
    /Prepared package changed/,
  );
});

test("a valid archive hash cannot hide divergent npm and plugin manifests", async (t) => {
  const { directory } = await fixture(t, { mismatchedManifest: true });
  await assert.rejects(
    preparedPluginPackages(directory),
    /Prepared package metadata differs/,
  );
});

test("official TypeScript sources build and pack the JavaScript entries declared to the desktop host", async (t) => {
  const root = resolve(import.meta.dirname, "../..");
  const plugins = await pluginPackages(root);
  for (const plugin of plugins) {
    const { manifest, package: pkg } = plugin;
    assert.deepEqual(
      pkg.lumo.manifest,
      manifest,
      `${pkg.name}: publication manifests differ`,
    );
    assert.equal(
      manifest.entry,
      "index.js",
      `${pkg.name}: entry must name the JavaScript build output`,
    );
    assert(
      pkg.files.includes(manifest.entry),
      `${pkg.name}: package files omit the runtime entry`,
    );
    assert(
      pkg.files.includes(manifest.panel),
      `${pkg.name}: package files omit the runtime panel`,
    );
  }

  const plugin = plugins.find(
    (item) => item.package.name === "@lumo-app/knowledge-studio",
  );
  assert(plugin, "the previously broken knowledge plugin must be checked");
  const directory = await mkdtemp(resolve(tmpdir(), "lumo-runtime-plugin-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // Pack runs the real prepack build, then applies package.json.files to its outputs.
  execFileSync(
    "pnpm",
    ["--dir", plugin.directory, "pack", "--pack-destination", directory],
    {
      cwd: root,
      env: process.env,
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 120000,
    },
  );
  const filename = `${plugin.package.name.slice(1).replace("/", "-")}-${plugin.package.version}.tgz`;
  const bytes = await readFile(resolve(directory, filename));
  const packaged = await verifyPluginArchive(bytes, plugin.manifest);
  assert.deepEqual(packaged.metadata.lumo.manifest, plugin.manifest);
  assert.equal(packaged.manifest.entry, "index.js");
});
