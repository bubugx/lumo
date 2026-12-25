import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { database } from "../src/database.ts";
import { createApp } from "../src/app.ts";
import { retireOfficePlugin } from "../src/retired-plugins.ts";

test("existing office releases are withdrawn from catalog, details and updates without losing history", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lumo-retired-"));
  const path = join(dir, "catalog.sqlite");
  let app: Awaited<ReturnType<typeof createApp>> | undefined = undefined;
  t.after(async () => {
    // Windows cannot unlink the catalog while the server still holds it open.
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const db = database(path);
  db.prepare(
    "INSERT INTO users(id,email,name,password,created) VALUES('owner','owner','Owner','unused',0)",
  ).run();
  for (const [id, name] of [
    ["lumo.office", "office"],
    ["lumo.team-console", "team-console"],
  ]) {
    db.prepare(
      "INSERT INTO plugins(id,package_name,owner,status,created,updated) VALUES(?,?,'owner','published',0,0)",
    ).run(id, `@lumo-app/${name}`);
    for (const version of ["1.0.0", "2.0.0"]) {
      db.prepare(
        "INSERT INTO releases(plugin_id,version,manifest,tarball,integrity,status,created) VALUES(?,?,?,?,?,'published',0)",
      ).run(
        id,
        version,
        JSON.stringify({ name, version }),
        "https://registry.npmjs.org/example.tgz",
        "sha512-example",
      );
    }
  }
  db.close();
  app = await createApp({ database: path });
  assert.deepEqual(
    (await app.inject("/v1/plugins")).json().plugins.map((p) => p.id),
    ["lumo.team-console"],
  );
  assert.equal((await app.inject("/v1/plugins/lumo.office")).statusCode, 404);
  const response = await app.inject({
    method: "POST",
    url: "/v1/plugins/updates",
    payload: {
      installed: [
        { id: "lumo.office", version: "0.1.0" },
        { id: "lumo.team-console", version: "0.1.0" },
      ],
    },
  });
  assert.deepEqual(
    response.json().updates.map((p) => p.id),
    ["lumo.team-console"],
  );
  const migrated = database(path);
  try {
    assert.equal(
      migrated
        .prepare(
          "SELECT COUNT(*) AS count FROM releases WHERE plugin_id='lumo.office' AND status='withdrawn'",
        )
        .get().count,
      2,
    );
    assert.deepEqual(retireOfficePlugin(migrated), { plugins: 0, releases: 0 });
  } finally {
    migrated.close();
  }
});
