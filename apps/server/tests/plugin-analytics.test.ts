import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { database } from "../src/database.ts";
import { addRegister } from "../src/analytics.ts";
import { createHash } from "node:crypto";

const admin = { email: "plugin-analytics@test.local", password: "Plugin-analytics-test-12345" };
async function login(app) {
  const response = await app.inject({
    method: "POST",
    url: "/v1/auth/admin/login",
    headers: { "x-lumo-client": "web" },
    payload: admin,
  });
  assert.equal(response.statusCode, 200);
  return { cookie: `lumo_session=${response.cookies[0].value}` };
}
const usage = (id, opens = 0, tool_completed = 0, tool_failed = 0) => ({
  id,
  opens,
  tool_completed,
  tool_failed,
});

test("plugin ingestion is idempotent, excludes zero usage from activity, and exposes only aggregate administrator data", async () => {
  const app = await createApp({ database: ":memory:", admin });
  try {
    const body = {
      installationId: "plugin-installation-123456",
      batchId: "plugin-batch-original-123456",
      platform: "macos",
      metrics: { feature_plugin: 3, plugins: [usage("lumo.figma", 3, 2, 1), usage("lumo.office")] },
    };
    for (let i = 0; i < 2; i++)
      assert.equal(
        (await app.inject({ method: "POST", url: "/v1/telemetry", payload: body })).statusCode,
        202,
      );
    const headers = await login(app);
    const path = "/v1/admin/analytics/plugins?days=7";
    assert.equal((await app.inject({ url: path })).statusCode, 401);
    const response = await app.inject({ url: path, headers });
    assert.equal(response.statusCode, 200);
    const data = response.json();
    assert.deepEqual(data.summary, {
      opens: 3,
      toolCompleted: 2,
      toolFailed: 1,
      activeInstallations: 1,
      lastUsedAt: data.summary.lastUsedAt,
    });
    assert.equal(data.items.length, 1);
    assert.equal(data.daily.length, 7);
    assert.equal(data.daily.at(-1).opens, 3);
    assert(
      data.daily.slice(0, -1).every((row) => row.opens === 0 && row.activeInstallations === 0),
    );
    assert(data.firstReportAt > 0);
    assert(!response.body.includes(body.installationId));
    assert(!response.body.includes(body.batchId));
    assert(!response.body.includes("registers"));
    for (const plugins of [
      [{ ...usage("lumo.figma"), path: "/private" }],
      [usage("/private/path", 1)],
      [usage("lumo.figma", 101)],
      [usage("lumo.figma", -1)],
      [usage("lumo.figma", 0, 1.5)],
      [usage("lumo.figma", 1), usage("lumo.figma", 2)],
      Array.from({ length: 21 }, (_, i) => usage(`plugin-${i}`, 1)),
    ])
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/v1/telemetry",
            payload: { ...body, batchId: undefined, metrics: { plugins } },
          })
        ).statusCode,
        400,
      );
    const global = (await app.inject({ url: "/v1/admin/analytics", headers })).json();
    assert.equal(global.days.find((row) => row.metric === "feature_plugin").value, 3);
    assert(!global.days.some((row) => row.metric === "plugins"));
    assert.equal((await app.inject({ url: path + "&platform=unknown", headers })).statusCode, 400);
    assert.equal(
      (await app.inject({ url: path + "&pluginId=private/path", headers })).statusCode,
      400,
    );
  } finally {
    await app.close();
  }
});

test("plugin period estimates union across dates, platforms and plugins and show zero-use catalog entries", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T12:00:00Z") });
  const temp = await mkdtemp(join(tmpdir(), "lumo-plugin-analytics-"));
  const path = join(temp, "db.sqlite");
  const app = await createApp({ database: path, admin });
  const db = database(path);
  try {
    const owner = db.prepare("SELECT id FROM users WHERE role='admin'").get().id;
    db.prepare("INSERT INTO plugins VALUES(?,?,?,?,?,?,?)").run(
      "lumo.office",
      "@lumo-app/office",
      owner,
      1,
      "published",
      Date.now(),
      Date.now(),
    );
    db.prepare(
      "INSERT INTO releases(plugin_id,version,manifest,tarball,integrity,created) VALUES(?,?,?,?,?,?)",
    ).run("lumo.office", "1.0.0", JSON.stringify({ name: "Office 文档" }), "qa", "qa", Date.now());
    for (const [day, plugin, platform, ids, opens] of [
      ["2026-12-14", "lumo.figma", "macos", ["a", "b"], 3],
      ["2026-12-13", "lumo.figma", "macos", ["a"], 1],
      ["2026-12-14", "lumo.figma", "windows", ["b", "c"], 2],
      ["2026-12-14", "lumo.git-workspace", "macos", ["a", "d"], 4],
      ["2026-12-01", "lumo.figma", "macos", ["older"], 9],
      ["2026-12-15", "lumo.figma", "macos", ["future"], 9],
    ] as const) {
      db.prepare("INSERT INTO plugin_daily_stats VALUES(?,?,?,?,?,?,?)").run(
        day,
        plugin,
        platform,
        opens,
        0,
        0,
        Date.now(),
      );
      let sketch;
      for (const id of ids)
        sketch = addRegister(sketch, createHash("sha256").update(id).digest("hex")).registers;
      db.prepare("INSERT INTO plugin_daily_sketches VALUES(?,?,?,?)").run(
        day,
        plugin,
        platform,
        sketch,
      );
    }
    const headers = await login(app);
    for (const [query, opens, active] of [
      ["days=7", 10, 4],
      ["days=7&pluginId=lumo.figma", 6, 3],
      ["days=7&pluginId=lumo.figma&platform=macos", 4, 2],
      ["days=7&platform=linux", 0, 0],
      ["days=7&pluginId=lumo.office", 0, 0],
    ]) {
      const response = await app.inject({ url: `/v1/admin/analytics/plugins?${query}`, headers });
      assert.equal(response.statusCode, 200);
      const data = response.json();
      assert.equal(data.summary.opens, opens, String(query));
      assert.equal(data.summary.activeInstallations, active, String(query));
      assert.equal(data.items.find((row) => row.id === "lumo.office").name, "Office 文档");
      assert.equal(data.items.find((row) => row.id === "lumo.office").lastUsedAt, null);
    }
  } finally {
    db.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});
