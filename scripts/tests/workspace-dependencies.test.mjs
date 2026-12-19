import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

test("dependency check rejects competing lockfiles and registry ranges for internal packages", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lumo-dependencies-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const write = (path, content) => {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  };
  const init = spawnSync("git", ["init", "--quiet", root], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  const check = "scripts/check-workspace-dependencies.mjs";
  write(check, readFileSync(new URL("../check-workspace-dependencies.mjs", import.meta.url)));
  write("package.json", '{"name":"lumo-fixture"}');
  write("packages/library/package.json", '{"name":"@lumo/fixture-lib"}');
  write("pnpm-lock.yaml", "");
  write(".gitignore", "node_modules/\n");
  write("node_modules/example/package-lock.json", "");
  write("apps/client/Cargo.lock", "");

  const app = "apps/client/package.json";
  const lock = "apps/client/pnpm-lock.yaml";
  write(app, '{"name":"@lumo/fixture-app","optionalDependencies":{"@lumo/fixture-lib":"^1.0.0"}}');
  write(lock, "");
  write("apps/client/package-lock.json", "");
  const invalid = spawnSync(process.execPath, [check], { cwd: root, encoding: "utf8" });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /apps\/client\/pnpm-lock\.yaml/);
  assert.match(invalid.stderr, /apps\/client\/package-lock\.json/);
  assert.match(invalid.stderr, /optionalDependencies\.@lumo\/fixture-lib must use workspace:\*/);
  assert.doesNotMatch(invalid.stderr, /node_modules|Cargo.lock/);

  write(
    app,
    '{"name":"@lumo/fixture-app","optionalDependencies":{"@lumo/fixture-lib":"workspace:*"}}',
  );
  rmSync(join(root, lock));
  rmSync(join(root, "apps/client/package-lock.json"));
  const valid = spawnSync(process.execPath, [check], { cwd: root, encoding: "utf8" });
  assert.equal(valid.status, 0, valid.stderr);
  write("plugins/removed/package.json", '{"name":"removed-plugin"}');
  write("plugins/removed/package-lock.json", "");
  assert.equal(spawnSync("git", ["add", "plugins/removed"], { cwd: root }).status, 0);
  rmSync(join(root, "plugins/removed"), { recursive: true });
  const deleted = spawnSync(process.execPath, [check], { cwd: root, encoding: "utf8" });
  assert.equal(deleted.status, 0, deleted.stderr);
});
