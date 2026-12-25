import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createApp } from "../src/app.ts";

const path = "/v1/admin/sponsors";
const web = { "x-lumo-client": "web", origin: "http://127.0.0.1:1431" };
const admin = { email: "sponsors-admin@test.local", password: "sponsors-test-password" };

test("the public sponsor catalog follows admin visibility and ordering across database restarts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lumo-sponsors-"));
  const options = { database: join(dir, "sponsors.sqlite"), admin };
  let app = await createApp(options);
  const catalog = async () => (await app.inject("/v1/sponsors")).json();
  try {
    const original = await catalog();
    assert.deepEqual(original.sponsors, []);
    assert.deepEqual(original.supporters, []);
    assert.equal((await app.inject(path)).statusCode, 401);
    const publisher = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: web,
      payload: {
        email: "sponsor-publisher@test.local",
        password: "sponsors-publisher-password",
        name: "Publisher",
      },
    });
    const publisherCookie = `lumo_session=${publisher.cookies[0].value}`;
    assert.equal(
      (await app.inject({ url: path, headers: { cookie: publisherCookie } })).statusCode,
      403,
    );
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers: web,
      payload: admin,
    });
    const headers = { ...web, cookie: `lumo_session=${login.cookies[0].value}` };
    const write = (payload: object) => app.inject({ method: "POST", url: path, headers, payload });
    const yuzuResult = await write({
      kind: "sponsor",
      name: "Yuzu",
      description: "Model partner",
      url: "https://yuzuapi.com/auth.html?ref=ZNETVQRNBSQ3",
      imageUrl: "https://yuzuapi.com/assets/logo.svg",
      position: 10,
      enabled: true,
    });
    assert.equal(yuzuResult.statusCode, 200, yuzuResult.body);
    const yuzuId = yuzuResult.json().entries.find((entry) => entry.name === "Yuzu").id;
    const sample = { kind: "sponsor", name: "Example", position: 5, enabled: true };
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: path,
          headers: { cookie: headers.cookie },
          payload: sample,
        })
      ).statusCode,
      403,
    );
    assert.equal((await write({ ...sample, imageUrl: "javascript:alert(1)" })).statusCode, 400);
    assert.equal(
      (await write({ ...sample, url: "https://user:password@example.com" })).statusCode,
      400,
    );
    const sponsorResult = await write(sample);
    assert.equal(sponsorResult.statusCode, 200, sponsorResult.body);
    assert.deepEqual(
      (await catalog()).sponsors.map((entry) => entry.name),
      ["Example", "Yuzu"],
    );
    assert.ok(
      (await catalog()).sponsors.every((entry) => !("enabled" in entry) && !("position" in entry)),
    );

    const supporter = { ...sample, kind: "supporter", name: "Example supporter", enabled: false };
    const supporterResult = await write(supporter);
    assert.equal(supporterResult.statusCode, 200, supporterResult.body);
    const id = supporterResult.json().entries.find((entry) => entry.kind === "supporter").id;
    assert.deepEqual((await catalog()).supporters, []);
    assert.equal((await write({ ...supporter, id, enabled: true })).statusCode, 200);
    assert.deepEqual(
      (await catalog()).supporters.map((entry) => entry.name),
      [supporter.name],
    );
    assert.equal((await write({ id: yuzuId, remove: true })).statusCode, 200);
    assert.equal((await write({ id: yuzuId, remove: true })).statusCode, 404);
    await app.close();
    app = await createApp(options);
    assert.deepEqual(
      (await catalog()).sponsors.map((entry) => entry.name),
      ["Example"],
    );
    assert.equal((await catalog()).supporters[0].id, id);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("retiring legacy demo entries does not delete matching listings created by an administrator", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lumo-sponsor-migration-"));
  const options = { database: join(dir, "platform.sqlite"), admin };
  let app = await createApp(options);
  try {
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers: web,
      payload: admin,
    });
    const headers = { ...web, cookie: `lumo_session=${login.cookies[0].value}` };
    const recommendationPath = "/v1/admin/recommendations";
    const logoUrl = "https://yuzuapi.com/assets/logo.svg";
    const common = { url: "https://yuzuapi.com/auth.html?ref=ZNETVQRNBSQ3", position: 10 };
    const sponsor = {
      ...common,
      kind: "sponsor",
      name: "Yuzu",
      description:
        "提供 OpenAI 和 Anthropic 兼容接口。通过赞助商链接注册，基础与邀请体验额度合计最高 $1，以 Yuzu 实际发放为准。",
      imageUrl: logoUrl,
    };
    const recommendation = {
      ...common,
      placement: "model",
      title: "Yuzu",
      description: "注册可获 $0.50，通过此邀请链接额外可获 $0.50，合计最高 $1 体验额度。",
      logoUrl,
    };
    const save = async (url: string, fields: object, enabled: boolean) => {
      const result = await app.inject({
        method: "POST",
        url,
        headers,
        payload: { ...fields, enabled },
      });
      assert.equal(result.statusCode, 200, result.body);
    };
    const restart = async () => {
      await app.close();
      app = await createApp(options);
    };
    const publicCounts = async () => [
      (await app.inject("/v1/sponsors")).json().sponsors.length,
      (await app.inject("/v1/recommendations?placement=model")).json().items.length,
    ];

    await save(path, sponsor, true);
    await save(path, sponsor, false);
    await save(recommendationPath, recommendation, true);
    await save(recommendationPath, recommendation, false);
    await app.close();
    const db = new DatabaseSync(options.database);
    try {
      db.exec("INSERT INTO meta VALUES ('seed_yuzu','1'),('seed_sponsor_yuzu','1')");
    } finally {
      db.close();
    }
    app = await createApp(options);
    assert.deepEqual(await publicCounts(), [0, 0]);
    assert.equal((await app.inject({ url: path, headers })).json().entries[0].enabled, false);
    assert.equal(
      (await app.inject({ url: recommendationPath, headers })).json().items[0].enabled,
      0,
    );

    await save(path, sponsor, true);
    await save(recommendationPath, recommendation, true);
    await restart();
    assert.deepEqual(await publicCounts(), [1, 1]);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("sponsor analytics count each activation once and deduplicate visitors across days and entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lumo-sponsor-clicks-"));
  const database = join(dir, "sponsors.sqlite");
  const app = await createApp({ database, admin, secret: "sponsor-analytics-test-secret" });
  const clicks = "/v1/sponsors/clicks";
  const analytics = "/v1/admin/analytics/sponsors";
  try {
    assert.equal((await app.inject(analytics)).statusCode, 401);
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers: web,
      payload: admin,
    });
    const headers = { ...web, cookie: `lumo_session=${login.cookies[0].value}` };
    const write = (url: string, payload: object) =>
      app.inject({ method: "POST", url, headers, payload });
    const stats = async (query = "") =>
      (await app.inject({ url: analytics + query, headers })).json();
    assert.equal((await stats()).summary.clicks, 0);
    const website = (
      await write(path, {
        kind: "sponsor",
        name: "Website sponsor",
        url: "https://example.com",
        position: 1,
        enabled: true,
      })
    ).json().entries[0];
    const recPath = "/v1/admin/recommendations";
    const rec = {
      placement: "model",
      title: "Desktop partner",
      description: "",
      url: "https://example.com",
      enabled: true,
    };
    const desktop = (await write(recPath, rec)).json().items[0];
    const second = (await write(recPath, { ...rec, title: "Second partner" })).json().items[1];
    assert.equal(desktop.id, website.id);
    const activation = {
      entryId: desktop.id,
      source: "desktop",
      action: "setup",
      visitorId: "same-visitor-on-desktop-001",
      eventId: "sponsor-click-original-001",
    };
    const report = (fields: object = {}, headers = {}) =>
      app.inject({ method: "POST", url: clicks, headers, payload: { ...activation, ...fields } });
    const first = await Promise.all([report(), report()]);
    assert.deepEqual(
      first.map((result) => result.statusCode),
      [202, 202],
    );
    const priorDay = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const db = new DatabaseSync(database);
    try {
      db.prepare("UPDATE sponsor_daily_clicks SET day=?").run(priorDay);
    } finally {
      db.close();
    }
    assert.equal(
      (await report({ eventId: "sponsor-click-today-002", action: "docs" })).statusCode,
      202,
    );
    assert.equal(
      (await report({ eventId: "sponsor-click-today-003", entryId: second.id })).statusCode,
      202,
    );
    assert.equal(
      (await report({ eventId: "sponsor-click-today-004", entryId: 999 })).statusCode,
      404,
    );
    assert.equal(
      (await report({ eventId: "sponsor-click-today-005", url: rec.url })).statusCode,
      400,
    );
    const webClick = { source: "web", action: "website", eventId: "sponsor-click-website-006" };
    assert.equal((await report(webClick)).statusCode, 403);
    assert.equal((await report(webClick, web)).statusCode, 202);
    assert.equal((await report({ ...webClick, action: "setup" }, web)).statusCode, 400);
    await write(path, { id: website.id, remove: true });
    await write(recPath + "/state", { id: desktop.id, enabled: false });
    assert.equal((await report({ eventId: "sponsor-disabled-click-007" })).statusCode, 404);

    const all = await stats("?days=7");
    assert.deepEqual(all.summary, { clicks: 4, visitors: 2, setup: 2, website: 1, docs: 1 });
    assert.equal(all.daily.find((day) => day.day === priorDay).clicks, 1);
    assert.equal(all.daily.at(-1).clicks, 3);
    assert.equal(all.items.find((item) => item.source === "web").name, website.name);
    assert.deepEqual((await stats("?days=7&source=desktop")).summary, {
      clicks: 3,
      visitors: 1,
      setup: 2,
      website: 0,
      docs: 1,
    });
    assert.equal((await stats("?days=1&source=desktop")).summary.clicks, 2);
    assert.deepEqual((await stats("?days=7&action=setup")).summary, {
      clicks: 2,
      visitors: 1,
      setup: 2,
      website: 0,
      docs: 0,
    });
    assert.equal(
      (await app.inject({ url: analytics + "?source=unknown", headers })).statusCode,
      400,
    );
    assert.doesNotMatch(JSON.stringify(all), /same-visitor|sponsor-click-original|registers/);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
