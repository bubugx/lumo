import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addRegister, mergeRegisters, estimate } from "../src/analytics.ts";
import { createApp } from "../src/app.ts";
import { database } from "../src/database.ts";

test("period activity unions sketches across dates/platforms without counting an installation twice", () => {
  const sketch = (ids) =>
    ids.reduce(
      (registers, id) =>
        addRegister(registers, createHash("sha256").update(id).digest("hex")).registers,
      undefined,
    );
  const monday = sketch(["a", "b"]);
  const tuesday = sketch(["a", "c"]);
  const windows = sketch(["c"]);
  assert.equal(estimate(monday) + estimate(tuesday) + estimate(windows), 5);
  const period = estimate(mergeRegisters([monday, tuesday, windows]));
  assert.equal(period, 3);
  assert.equal(estimate(mergeRegisters([monday, monday])), 2);
  assert.equal(estimate(mergeRegisters([])), 0);
  assert.ok(period <= estimate(sketch(["a", "b", "c", "older-installation"])));
  assert.throws(() => mergeRegisters([Buffer.alloc(1)]));
});

test("user estimates dedupe UTC windows and platforms independently of the selected chart range", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-13T00:00:00Z") });
  const temp = await mkdtemp(join(tmpdir(), "lumo-user-estimates-"));
  const path = join(temp, "analytics.sqlite");
  const db = database(path);
  const admin = { email: "estimate-admin@test.local", password: "Lumo-estimate-test-12345" };
  let app;
  try {
    app = await createApp({ database: path, admin });
    const day = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
    const insert = db.prepare("INSERT INTO daily_sketches VALUES(?,?,?)");
    for (const [offset, platform, ids] of [
      [0, "macos", ["a", "b"]],
      [1, "macos", ["a"]],
      [6, "macos", ["c"]],
      [7, "macos", ["d"]],
      [29, "macos", ["e"]],
      [30, "macos", ["f"]],
      [-1, "macos", ["future"]],
      [0, "windows", ["b", "w"]],
    ] as const) {
      const registers = ids.reduce<Buffer | undefined>(
        (previous, id) =>
          addRegister(previous, createHash("sha256").update(id).digest("hex")).registers,
        undefined,
      );
      insert.run(day(offset), platform, registers);
    }
    const lifetime = ["a", "b", "c", "d", "e", "f", "w", "older"].reduce<Buffer | undefined>(
      (previous, id) =>
        addRegister(previous, createHash("sha256").update(id).digest("hex")).registers,
      undefined,
    );
    insert.run("all", "all", lifetime);
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers: { "x-lumo-client": "web" },
      payload: admin,
    });
    assert.equal(login.statusCode, 200);
    const headers = { cookie: `lumo_session=${login.cookies[0].value}` };
    const allUsers = { today: 3, last7Days: 4, last30Days: 6 };
    for (const [query, active, users] of [
      ["days=1", 3, allUsers],
      ["days=7", 4, allUsers],
      ["days=30", 6, allUsers],
      ["days=90", 7, allUsers],
      ["days=7&platform=macos", 3, { today: 2, last7Days: 3, last30Days: 5 }],
      ["days=1&platform=windows", 2, { today: 2, last7Days: 2, last30Days: 2 }],
      ["days=90&platform=linux", 0, { today: 0, last7Days: 0, last30Days: 0 }],
    ] as const) {
      const response = await app.inject({ url: `/v1/admin/analytics?${query}`, headers });
      assert.equal(response.statusCode, 200);
      const data = response.json();
      assert.deepEqual(data.estimatedUsers, users, query);
      assert.equal(data.activeInstallations, active, query);
      assert.equal(data.estimatedInstallations, 8);
      const count = Number(new URLSearchParams(query).get("days"));
      assert.equal(data.dailyActiveUsers.length, count);
      assert.equal(data.dailyActiveUsers[0].day, day(count - 1));
      assert.equal(data.dailyActiveUsers.at(-1).day, day(0));
      assert.equal(data.dailyActiveUsers.at(-1).value, users.today);
      if (query === "days=7")
        assert.deepEqual(
          data.dailyActiveUsers.map((row) => row.value),
          [1, 0, 0, 0, 0, 1, 3],
        );
      if (query.includes("platform=linux"))
        assert(data.dailyActiveUsers.every((row) => row.value === 0));
      assert(!response.body.includes("registers"));
    }
  } finally {
    await app?.close();
    db.close();
    await rm(temp, { recursive: true, force: true });
  }
});
