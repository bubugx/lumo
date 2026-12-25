import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { busy, cleanupCandidates, isRollbackBundle } from "../lib/development-cleanup.mjs";

test("open paths protect only the instance itself and its descendants", () => {
  const instance = join(tmpdir(), "studio.lumo.qa.active");
  assert.equal(busy(instance, [instance]), true);
  assert.equal(busy(instance, [join(instance, "data", "workspace.json")]), true);
  assert.equal(busy(instance, [join(instance + ".old", "workspace.json")]), false);
  assert.equal(busy(instance, [tmpdir()]), false);
  if (process.platform === "win32")
    assert.equal(busy(instance, [instance.toUpperCase().replaceAll("\\", "/") + "/data"]), true);
});

test("development cleanup keeps history backups and active QA instances", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lumo-development-cleanup-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, ".lumo");
  const inactive = join(root, "instances/studio.lumo.qa.finished");
  const active = join(root, "instances/studio.lumo.qa.active");
  const backup = join(root, "backups/studio.lumo.qa.backup");
  const stable = join(root, "instances/studio.lumo.production");
  const preserved = [active, backup, stable, join(root, "storage-backups/migration")];
  for (const path of [inactive, ...preserved]) {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "workspace.json"), "saved");
  }
  if (process.platform !== "win32")
    await symlink(backup, join(root, "instances/studio.lumo.qa.link"));
  const candidates = await cleanupCandidates(home, [join(active, "workspace.json")]);
  assert.deepEqual(
    candidates.map((entry) => entry.path),
    [inactive],
  );
  for (const path of preserved)
    assert.equal(await readFile(join(path, "workspace.json"), "utf8"), "saved");
});

test("rollback matching only considers Lumo bundles inside the development work tree", () => {
  const work = join(tmpdir(), "backups", "work");
  assert.equal(isRollbackBundle(work, join(work, "Lumo.app")), false);
  assert.equal(isRollbackBundle(work, join(work, "rollback", "Other.app")), false);
  assert.equal(isRollbackBundle(work, join(work, "..", "rollback", "Lumo.app")), false);
  assert.equal(isRollbackBundle(work, join(work, "backups", "Lumo.app")), true);
  assert.equal(isRollbackBundle(work, join(work, "Lumo-previous.app")), true);
});
