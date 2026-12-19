import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { buildDevPlugins } from "../desktop-dev-plugins.mjs";
import { pluginPackages } from "../plugin-packages.mjs";

test("desktop versions agree and support every bundled development plugin", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const pkg = JSON.parse(await readFile(join(root, "apps/desktop/package.json"), "utf8"));
  const tauri = JSON.parse(
    await readFile(join(root, "apps/desktop/src-tauri/tauri.conf.json"), "utf8"),
  );
  const cargo = await readFile(join(root, "apps/desktop/src-tauri/Cargo.toml"), "utf8");
  const { gte } = createRequire(new URL("../../apps/desktop/package.json", import.meta.url))(
    "semver",
  );
  assert.equal(tauri.version, pkg.version);
  assert.equal(cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1], pkg.version);
  for (const { manifest } of await pluginPackages(root))
    if (manifest.minimumClientVersion)
      assert.ok(
        gte(pkg.version, manifest.minimumClientVersion),
        `${manifest.id} requires client ${manifest.minimumClientVersion}, desktop is ${pkg.version}`,
      );
});

test("desktop only rebuilds stale plugins and retries failed builds", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lumo-desktop-plugins-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "packages"));
  await writeFile(join(root, "package.json"), '{"private":true}');
  await writeFile(join(root, "pnpm-workspace.yaml"), "packages:\n  - 'plugins/*'\n");
  await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  const shared = join(root, "packages/shared.js");
  await writeFile(shared, "shared");

  const dirs = await Promise.all(
    ["first", "second"].map(async (name) => {
      const directory = join(root, "plugins", name);
      await mkdir(directory, { recursive: true });
      const manifest = {
        version: "1.0.0",
        entry: "index.js",
        panel: "panel.html",
      };
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify({
          name: "@lumo-app/" + name,
          version: manifest.version,
          scripts: { build: "node build.mjs" },
          lumo: { publisherId: "test" },
        }),
      );
      await writeFile(join(directory, "lumo.plugin.json"), JSON.stringify(manifest));
      await writeFile(join(directory, "source.js"), name);
      await writeFile(
        join(directory, "build.mjs"),
        `
      import { readFileSync, writeFileSync } from "node:fs";
      const source = readFileSync("source.js", "utf8");
      if (source === "fail") process.exit(1);
      const shared = readFileSync("../../packages/shared.js", "utf8");
      writeFileSync("index.js", source + shared);
      writeFileSync("panel.html", "<div></div>");
      console.log("BUILT " + source);
    `,
      );
      return directory;
    }),
  );
  const assets = (directory) => readFile(join(directory, "index.js"), "utf8");
  const builds = t.mock.method(childProcess, "spawnSync");
  const log = t.mock.method(console, "log", () => {});
  const build = () => buildDevPlugins(root, process.env);
  const ready = (cached) =>
    assert.match(log.mock.calls.at(-1).arguments[0], new RegExp(`\\(${cached}/2 cached\\)`));

  assert.deepEqual(await build(), dirs);
  ready(0);
  assert.ok(builds.mock.calls[0].arguments[1].includes("--workspace-concurrency=2"));
  await build();
  ready(2);
  assert.equal(builds.mock.callCount(), 1);

  const firstSource = join(dirs[0], "source.js");
  await writeFile(firstSource, "changed");
  await build();
  ready(1);
  assert.equal(await assets(dirs[0]), "changedshared");

  await rm(join(dirs[1], "panel.html"));
  await build();
  ready(1);
  assert.equal(await readFile(join(dirs[1], "panel.html"), "utf8"), "<div></div>");

  await writeFile(firstSource, "fail");
  await assert.rejects(build, /Local plugin build failed/);
  await writeFile(firstSource, "recovered");
  await writeFile(shared, "new-shared");
  await build();
  ready(0);
  assert.deepEqual(await Promise.all(dirs.map(assets)), [
    "recoverednew-shared",
    "secondnew-shared",
  ]);
});
