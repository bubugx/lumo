import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { c as tarCreate } from "tar";
import WebSocket from "ws";
import { createApp } from "../src/app.ts";
import {
  encryptPacket,
  decryptPacket,
  encode64,
  pairingLink,
  parsePairingLink,
} from "@lumo/protocol";
import { Header } from "tar";
import { gzipSync } from "node:zlib";
const headers = { "x-lumo-client": "web", origin: "http://127.0.0.1:1430" };
const admin = { email: "admin@test.local", password: "Lumo-test-admin-98765" };
async function login(app, email = admin.email, password = admin.password) {
  const r = await app.inject({
    method: "POST",
    url: "/v1/auth/login",
    headers,
    payload: { email, password },
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.cookies.find((c) => c.name === "lumo_session").value;
}
async function signup(app, email = "publisher@test.local") {
  const r = await app.inject({
    method: "POST",
    url: "/v1/auth/register",
    headers,
    payload: { name: "开发者", email, password: "Lumo-publisher-pass-82" },
  });
  assert.equal(r.statusCode, 200, r.body);
  return { cookie: r.cookies[0].value, id: r.json().user.id };
}
const auth = (cookie) => ({ ...headers, cookie: `lumo_session=${cookie}` });
async function packageFixture(id, overrides = {}) {
  const temp = await mkdtemp(join(tmpdir(), "lumo-npm-"));
  const dir = join(temp, "package");
  await import("node:fs/promises").then((fs) => fs.mkdir(dir));
  const manifest = {
    apiVersion: 1,
    id: "test.knowledge",
    name: "测试知识空间",
    version: "1.0.0",
    description: "可安装的知识插件",
    permissions: ["knowledge.read", "storage"],
    panel: "panel.html",
    entry: "index.js",
    ...overrides,
  };
  await writeFile(join(dir, "lumo.plugin.json"), JSON.stringify(manifest));
  await writeFile(join(dir, "panel.html"), "<h1>知识</h1>");
  await writeFile(join(dir, "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(join(dir, "index.js"), 'console.log("plugin")');
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "@test/knowledge", version: "1.0.0" }),
  );
  const chunks = [];
  for await (const chunk of tarCreate({ gzip: true, cwd: temp }, ["package"])) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  await rm(temp, { recursive: true, force: true });
  return {
    manifest,
    bytes,
    meta: {
      name: "@test/knowledge",
      version: "1.0.0",
      lumo: { publisherId: id, manifest },
      dist: {
        tarball: "https://registry.npmjs.org/@test/knowledge/-/knowledge-1.0.0.tgz",
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      },
    },
  };
}

test("concurrent registrations of the same address return one account and one conflict", async () => {
  const app = await createApp({ database: ":memory:" });
  try {
    const register = () =>
      app.inject({
        method: "POST",
        url: "/v1/auth/register",
        headers,
        payload: { email: "same@test.local", password: "Lumo-publisher-pass-82" },
      });
    const replies = await Promise.all([register(), register()]);
    assert.deepEqual(replies.map((reply) => reply.statusCode).sort(), [200, 409]);
    assert.equal(replies.filter((reply) => reply.cookies.length).length, 1);
  } finally {
    await app.close();
  }
});

test("publisher auth is optional for catalog and mandatory for publishing; secure cookie sessions and CSRF checks", async () => {
  const app = await createApp({ database: ":memory:", admin });
  try {
    assert.equal((await app.inject("/v1/plugins")).statusCode, 200);
    assert.equal((await app.inject("/v1/publisher/plugins")).statusCode, 401);
    const u = await signup(app);
    assert.equal(
      (await app.inject({ url: "/v1/admin/plugins", headers: auth(u.cookie) })).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/auth/logout",
          headers: { cookie: `lumo_session=${u.cookie}`, origin: "https://evil.example" },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (await app.inject({ url: "/v1/auth/me", headers: auth(u.cookie) })).json().user.id,
      u.id,
    );
    await app.inject({ method: "POST", url: "/v1/auth/logout", headers: auth(u.cookie) });
    assert.equal(
      (await app.inject({ url: "/v1/auth/me", headers: auth(u.cookie) })).statusCode,
      401,
    );
  } finally {
    await app.close();
  }
});

test("npm ownership + tar integrity + immutable release + admin review + update catalog", async () => {
  let fixture;
  const app = await createApp({
    database: ":memory:",
    admin,
    fetch: async (url) =>
      String(url).endsWith(".tgz") ? new Response(fixture.bytes) : Response.json(fixture.meta),
  });
  try {
    const publisher = await signup(app);
    fixture = await packageFixture("wrong-id");
    const submit = () =>
      app.inject({
        method: "POST",
        url: "/v1/publisher/plugins",
        headers: auth(publisher.cookie),
        payload: { packageName: "@test/knowledge", version: "1.0.0" },
      });
    assert.equal((await submit()).statusCode, 400);
    fixture.meta.lumo.publisherId = publisher.id;
    fixture.meta.lumo.manifest = Object.fromEntries(
      Object.entries(fixture.meta.lumo.manifest).reverse(),
    );
    const valid = await submit();
    assert.equal(valid.statusCode, 200, valid.body);
    assert.equal((await app.inject("/v1/plugins")).json().plugins.length, 0);
    assert.equal((await submit()).statusCode, 409);
    const cookie = await login(app);
    const review = await app.inject({
      method: "POST",
      url: "/v1/admin/plugins/test.knowledge/review",
      headers: auth(cookie),
      payload: { version: "1.0.0", status: "published", notes: "通过功能与权限检查" },
    });
    assert.equal(review.statusCode, 200, review.body);
    const catalog = (await app.inject("/v1/plugins")).json();
    assert.equal(catalog.plugins[0].manifest.name, "测试知识空间");
    assert.equal(catalog.plugins[0].integrity, fixture.meta.dist.integrity);
    const updates = await app.inject({
      method: "POST",
      url: "/v1/plugins/updates",
      payload: { installed: [{ id: "test.knowledge", version: "0.9.0" }] },
    });
    assert.equal(updates.json().updates.length, 1);
    await app.inject({
      method: "POST",
      url: "/v1/admin/plugins/test.knowledge/official",
      headers: auth(cookie),
      payload: { official: true },
    });
    assert.equal((await app.inject("/v1/plugins/test.knowledge")).json().plugin.official, true);
    await app.inject({
      method: "POST",
      url: "/v1/admin/plugins/test.knowledge/review",
      headers: auth(cookie),
      payload: { version: "1.0.0", status: "withdrawn" },
    });
    assert.equal((await app.inject("/v1/plugins")).json().plugins.length, 0);
  } finally {
    await app.close();
  }
});

test("registry checksum mismatch and package metadata tampering are rejected", async () => {
  const fixture = await packageFixture("pending");
  const app = await createApp({
    database: ":memory:",
    fetch: async (url) =>
      String(url).endsWith(".tgz") ? new Response(fixture.bytes) : Response.json(fixture.meta),
  });
  try {
    const p = await signup(app);
    fixture.meta.lumo.publisherId = p.id;
    fixture.meta.dist.integrity = "sha512-" + Buffer.alloc(64).toString("base64");
    const r = await app.inject({
      method: "POST",
      url: "/v1/publisher/plugins",
      headers: auth(p.cookie),
      payload: { packageName: "@test/knowledge", version: "1.0.0" },
    });
    assert.equal(r.statusCode, 400);
    assert.match(r.json().error, /完整性/);
  } finally {
    await app.close();
  }
});

test("npm metadata and archive entry counts are bounded before a release is stored", async () => {
  const fixture = await packageFixture("pending");
  let mode = "large";
  const app = await createApp({
    database: ":memory:",
    fetch: async (url) =>
      String(url).endsWith(".tgz")
        ? new Response(fixture.bytes)
        : mode === "large"
          ? new Response(" ".repeat(256 * 1024 + 1))
          : mode === "invalid"
            ? new Response("null")
            : Response.json(fixture.meta),
  });
  try {
    const p = await signup(app);
    fixture.meta.lumo.publisherId = p.id;
    const submit = () =>
      app.inject({
        method: "POST",
        url: "/v1/publisher/plugins",
        headers: auth(p.cookie),
        payload: { packageName: "@test/knowledge", version: "1.0.0" },
      });
    let r = await submit();
    assert.equal(r.statusCode, 400);
    assert.match(r.json().error, /256 KB/);
    mode = "invalid";
    r = await submit();
    assert.equal(r.statusCode, 400);
    assert.match(r.json().error, /有效 JSON/);
    const blocks = Array.from({ length: 2001 }, (_, i) => {
      const h = new Header({ path: `package/file-${i}`, size: 0, mode: 0o644, type: "File" });
      h.encode();
      return h.block;
    });
    fixture.bytes = gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
    fixture.meta.dist.integrity = `sha512-${createHash("sha512").update(fixture.bytes).digest("base64")}`;
    mode = "archive";
    r = await submit();
    assert.equal(r.statusCode, 400, r.body);
    assert.match(r.json().error, /2000/);
    assert.equal(
      (await app.inject({ url: "/v1/publisher/plugins", headers: auth(p.cookie) })).json().plugins
        .length,
      0,
    );
  } finally {
    await app.close();
  }
});

test("telemetry contains only allowed numeric metrics, active installations dedupe by day, admin sees aggregate counts", async () => {
  const app = await createApp({ database: ":memory:", admin });
  try {
    const body = {
      installationId: "installation-test-123456",
      platform: "macos",
      metrics: {
        launch: 1,
        task_completed: 2,
        feature_task: 2,
        feature_team: 1,
        feature_schedule: 1,
        feature_plugin: 3,
        feature_knowledge: 4,
        agent_codex: 1,
        agent_cursor: 1,
      },
    };
    for (let i = 0; i < 2; i++)
      assert.equal(
        (await app.inject({ method: "POST", url: "/v1/telemetry", payload: body })).statusCode,
        202,
      );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/telemetry",
          payload: { ...body, conversation: "private" },
        })
      ).statusCode,
      400,
    );
    const cookie = await login(app);
    const stats = (await app.inject({ url: "/v1/admin/analytics", headers: auth(cookie) })).json();
    assert.equal(stats.days.find((d) => d.metric === "active_installations").value, 1);
    assert.equal(stats.days.find((d) => d.metric === "launch").value, 2);
    assert.equal(stats.days.find((d) => d.metric === "task_completed").value, 4);
    for (const metric of [
      "feature_task",
      "feature_team",
      "feature_schedule",
      "feature_plugin",
      "feature_knowledge",
      "agent_codex",
      "agent_cursor",
    ])
      assert.equal(stats.days.find((d) => d.metric === metric).value, body.metrics[metric] * 2);
    for (const metrics of [
      { agent_codex: 101 },
      { agent_unknown: 1 },
      { feature_task: 101 },
      { feature_team: -1 },
      { feature_knowledge: "private query" },
      { feature_plugin: 1, query: "private" },
    ])
      assert.equal(
        (await app.inject({ method: "POST", url: "/v1/telemetry", payload: { ...body, metrics } }))
          .statusCode,
        400,
      );
    assert.deepEqual(stats.retention, { rawEvents: 0, aggregates: 400, audit: 90 });
    assert.equal(stats.estimatedInstallations, 1);
    assert(!JSON.stringify(stats).includes(body.installationId));
  } finally {
    await app.close();
  }
});

function next(ws, predicate: (message: Record<string, any>) => boolean = () => true) {
  return new Promise<Record<string, any>>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", handler);
      reject(new Error("websocket timeout"));
    }, 5000);
    const handler = (data) => {
      const msg = JSON.parse(data.toString());
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off("message", handler);
        resolve(msg);
      }
    };
    ws.on("message", handler);
  });
}
async function socket(address, authData) {
  const ws = new WebSocket(address);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const ready = next(ws, (m) => m.type === "ready");
  ws.send(JSON.stringify({ type: "auth", ...authData }));
  await ready;
  return ws;
}
test("anonymous pairing relays only encrypted packets; AEAD rejects wrong key/room/tampering and revocation closes devices", async () => {
  const app = await createApp({ database: ":memory:" });
  let desktop, mobile;
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json();
    const key = encode64(randomBytes(32));
    const link = pairingLink(base, pair.room, pair.mobileToken, key);
    assert.equal(parsePairingLink(link).key, key);
    desktop = await socket(base.replace("http", "ws") + "/v1/relay", {
      room: pair.room,
      token: pair.desktopToken,
      role: "desktop",
    });
    mobile = await socket(base.replace("http", "ws") + "/v1/relay", {
      room: pair.room,
      token: pair.mobileToken,
      role: "mobile",
    });
    const value = {
      type: "request",
      id: "req-1",
      method: "new_session",
      args: { text: "private task" },
    };
    const packet = encryptPacket(key, pair.room, value, (n) => randomBytes(n));
    const received = next(desktop, (m) => m.type === "packet");
    mobile.send(JSON.stringify({ type: "packet", payload: packet }));
    const relayed = await received;
    assert(!JSON.stringify(relayed).includes("private task"));
    assert.deepEqual(decryptPacket(key, pair.room, relayed.payload), value);
    assert.throws(() => decryptPacket(encode64(randomBytes(32)), pair.room, packet));
    assert.throws(() => decryptPacket(key, "wrong-room", packet));
    assert.throws(() =>
      decryptPacket(key, pair.room, { ...packet, data: packet.data.slice(0, -4) + "AAAA" }),
    );
    const closed = new Promise((resolve) => mobile.once("close", resolve));
    const revoke = await app.inject({
      method: "DELETE",
      url: `/v1/pairings/${pair.room}`,
      headers: { authorization: `Bearer ${pair.desktopToken}` },
    });
    assert.equal(revoke.statusCode, 200);
    await closed;
  } finally {
    desktop?.close();
    mobile?.close();
    await app.close();
  }
});

test("fixed-size cardinality sketch stays bounded for 100,000 devices and is within expected error", async () => {
  const { addRegister, estimate } = await import("../src/analytics.ts");
  let registers;
  for (let i = 0; i < 100000; i++)
    registers = addRegister(
      registers,
      createHash("sha256")
        .update("device-" + i)
        .digest("hex"),
    ).registers;
  assert.equal(registers.length, 4096);
  assert(Math.abs(estimate(registers) - 100000) / 100000 < 0.05);
  const before = Buffer.from(registers);
  for (let i = 0; i < 100; i++)
    registers = addRegister(
      registers,
      createHash("sha256")
        .update("device-" + i)
        .digest("hex"),
    ).registers;
  assert.deepEqual(registers, before);
});

test("plugin releases accept sidebar, tool, logic and packaged custom icons", async () => {
  for (const overrides of [
    {
      contributes: {
        sidebar: { id: "space", label: "知识空间" },
        tool: { id: "search", label: "检索" },
      },
      icon: "logo.svg",
    },
    { panel: undefined },
    { icon: "../logo.svg", invalid: true },
    { panel: undefined, contributes: { tool: { id: "search", label: "检索" } }, invalid: true },
  ]) {
    let fixture;
    const app = await createApp({
      database: ":memory:",
      admin,
      fetch: async (url) =>
        String(url).endsWith(".tgz") ? new Response(fixture.bytes) : Response.json(fixture.meta),
    });
    try {
      const publisher = await signup(app);
      fixture = await packageFixture(publisher.id, overrides);
      const result = await app.inject({
        method: "POST",
        url: "/v1/publisher/plugins",
        headers: auth(publisher.cookie),
        payload: { packageName: "@test/knowledge", version: "1.0.0" },
      });
      assert.equal(result.statusCode, overrides.invalid ? 400 : 200, result.body);
      if (overrides.icon && !overrides.invalid) {
        const adminCookie = await login(app);
        const review = await app.inject({
          method: "POST",
          url: "/v1/admin/plugins/test.knowledge/review",
          headers: auth(adminCookie),
          payload: { version: "1.0.0", status: "published" },
        });
        assert.equal(review.statusCode, 200, review.body);
        const plugin = (await app.inject("/v1/plugins")).json().plugins[0];
        assert.equal(
          plugin.iconData,
          `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64")}`,
        );
      }
    } finally {
      await app.close();
    }
  }
});

test("admin sign-in checks role before issuing a cookie; sign-in rotates sessions and expiry is enforced", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = await mkdtemp(join(tmpdir(), "lumo-auth-"));
  const path = join(dir, "auth.sqlite");
  const app = await createApp({ database: path, admin, production: true });
  try {
    const publisher = await signup(app);
    const forbidden = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers,
      payload: { email: "publisher@test.local", password: "Lumo-publisher-pass-82" },
    });
    assert.equal(forbidden.statusCode, 403);
    assert.equal(forbidden.cookies.length, 0);
    const signed = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers,
      payload: admin,
    });
    assert.equal(signed.statusCode, 200);
    assert.equal(signed.json().user.role, "admin");
    assert.equal("password" in signed.json().user, false);
    const cookieHeader = signed.headers["set-cookie"] as string;
    assert.match(cookieHeader, /HttpOnly/i);
    assert.match(cookieHeader, /Secure/i);
    assert.match(cookieHeader, /SameSite=Lax/i);
    const first = signed.cookies[0].value;
    const rotated = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers: auth(first),
      payload: admin,
    });
    assert.equal(rotated.statusCode, 200);
    assert.notEqual(rotated.cookies[0].value, first);
    assert.equal((await app.inject({ url: "/v1/auth/me", headers: auth(first) })).statusCode, 401);
    const inspect = new DatabaseSync(path);
    inspect.prepare("UPDATE sessions SET expires=0 WHERE user_id=?").run(signed.json().user.id);
    inspect.close();
    assert.equal(
      (await app.inject({ url: "/v1/admin/analytics", headers: auth(rotated.cookies[0].value) }))
        .statusCode,
      401,
    );
    assert.equal(
      (await app.inject({ url: "/v1/admin/analytics", headers: auth(publisher.cookie) }))
        .statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/auth/register",
          headers,
          payload: { email: "role@test.local", password: "safe-password-2026", role: "admin" },
        })
      ).statusCode,
      400,
    );
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("publisher releases remain isolated; review feedback preserves original notes and analytics filter by platform", async () => {
  let fixture;
  const app = await createApp({
    database: ":memory:",
    admin,
    fetch: async (url) =>
      String(url).endsWith(".tgz") ? new Response(fixture.bytes) : Response.json(fixture.meta),
  });
  try {
    const publisher = await signup(app);
    fixture = await packageFixture(publisher.id);
    const submitted = await app.inject({
      method: "POST",
      url: "/v1/publisher/plugins",
      headers: auth(publisher.cookie),
      payload: {
        packageName: "@test/knowledge",
        version: "1.0.0",
        notes: "Original release notes",
      },
    });
    assert.equal(submitted.statusCode, 200, submitted.body);
    const other = await signup(app, "another@test.local");
    assert.equal(
      (await app.inject({ url: "/v1/publisher/plugins", headers: auth(other.cookie) })).json()
        .plugins.length,
      0,
    );
    const cookie = await login(app);
    const review = (payload) =>
      app.inject({
        method: "POST",
        url: "/v1/admin/plugins/test.knowledge/review",
        headers: auth(cookie),
        payload: { version: "1.0.0", ...payload },
      });
    assert.equal((await review({ status: "rejected" })).statusCode, 400);
    assert.equal(
      (await review({ status: "rejected", notes: "Please describe the permissions." })).statusCode,
      200,
    );
    let release = (
      await app.inject({ url: "/v1/publisher/plugins", headers: auth(publisher.cookie) })
    ).json().plugins[0];
    assert.equal(release.notes, "Original release notes");
    assert.equal(release.reviewNotes, "Please describe the permissions.");
    assert(release.reviewedAt >= release.submittedAt);
    assert.equal((await app.inject("/v1/plugins")).json().plugins.length, 0);
    await review({ status: "published", notes: "Verified." });
    release = (await app.inject("/v1/plugins")).json().plugins[0];
    assert.equal(release.notes, "Original release notes");
    assert.equal(release.reviewNotes, "Verified.");
    for (const [platform, installationId, metrics] of [
      ["macos", "mac-test-installation-0001", { launch: 1, task_completed: 3 }],
      ["windows", "win-test-installation-0001", { launch: 1, task_failed: 2 }],
    ]) {
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/v1/telemetry",
            payload: { platform, installationId, metrics },
          })
        ).statusCode,
        202,
      );
    }
    const stats = (
      await app.inject({ url: "/v1/admin/analytics?days=7&platform=macos", headers: auth(cookie) })
    ).json();
    assert.equal(stats.range.days, 7);
    assert.equal(stats.range.platform, "macos");
    assert(stats.days.every((row) => row.platform === "macos"));
    assert(
      stats.platforms.some(
        (row) => row.platform === "windows" && row.metric === "task_failed" && row.value === 2,
      ),
    );
    assert.equal(stats.publishers, 2);
    const log = (await app.inject({ url: "/v1/admin/audit", headers: auth(cookie) })).json()
      .entries;
    assert(log.some((row) => row.action === "rejected" && row.actor === "管理员"));
    assert.equal(
      (await app.inject({ url: "/v1/admin/analytics?platform=unknown", headers: auth(cookie) }))
        .statusCode,
      400,
    );
  } finally {
    await app.close();
  }
});

test("telemetry batches are idempotent across lost acknowledgments and retain only receipt hashes", async () => {
  const app = await createApp({ database: ":memory:", admin });
  try {
    const body = {
      installationId: "retry-installation-2026",
      batchId: "retry-batch-original-2026",
      platform: "macos",
      metrics: { launch: 1, task_completed: 2, task_failed: 1 },
    };
    for (let i = 0; i < 2; i++)
      assert.equal(
        (await app.inject({ method: "POST", url: "/v1/telemetry", payload: body })).statusCode,
        202,
      );
    const cookie = await login(app);
    let stats = (await app.inject({ url: "/v1/admin/analytics", headers: auth(cookie) })).json();
    assert.equal(stats.days.find((r) => r.metric === "launch").value, 1);
    assert.equal(stats.days.find((r) => r.metric === "task_completed").value, 2);
    assert.equal(stats.days.find((r) => r.metric === "task_failed").value, 1);
    assert.ok(stats.lastReportAt > 0);
    assert.ok(!JSON.stringify(stats).includes(body.batchId));
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/telemetry",
          payload: { ...body, batchId: "retry-batch-second-2026" },
        })
      ).statusCode,
      202,
    );
    stats = (await app.inject({ url: "/v1/admin/analytics", headers: auth(cookie) })).json();
    assert.equal(stats.days.find((r) => r.metric === "task_completed").value, 4);
    assert.equal(stats.estimatedInstallations, 1);
  } finally {
    await app.close();
  }
});

test("client versions use the selected range and platform, with anonymous counts per version", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T12:00:00Z") });
  const app = await createApp({ database: ":memory:", admin, secret: "qa-client-version-metrics" });
  const device = "client-version-device-1";
  const report = async (installationId, platform, version?, batchId?) => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/telemetry",
      headers: version ? { "x-lumo-app-version": version } : undefined,
      payload: { installationId, platform, batchId, metrics: { launch: 1 } },
    });
    assert.equal(response.statusCode, 202, response.body);
  };
  try {
    await report(device, "macos", "0.2.14");
    t.mock.timers.setTime(Date.parse("2026-12-23T12:00:00Z"));
    await report(device, "macos", "0.2.15");
    t.mock.timers.setTime(Date.parse("2026-12-25T12:00:00Z"));
    await report(device, "macos", "0.2.15+build.27", "client-version-batch-1");
    await report(device, "macos", "0.2.15+build.27", "client-version-batch-1");
    await report(device, "macos", "0.2.16");
    await report("client-version-device-2", "windows", "0.2.16");
    await report("client-version-device-3", "windows");
    await report("client-version-device-4", "ios", "/private/user/path");
    assert.equal((await app.inject("/v1/admin/analytics")).statusCode, 401);
    const cookie = await login(app);
    const versions = async (query) =>
      (await app.inject({ url: "/v1/admin/analytics?" + query, headers: auth(cookie) })).json()
        .clientVersions;
    assert.deepEqual(await versions("days=7"), {
      rows: [
        { version: "0.2.16", activeInstallations: 2 },
        { version: "0.2.15", activeInstallations: 1 },
      ],
      unreported: 2,
    });
    assert.deepEqual(await versions("days=30&platform=macos"), {
      rows: [
        { version: "0.2.16", activeInstallations: 1 },
        { version: "0.2.15", activeInstallations: 1 },
        { version: "0.2.14", activeInstallations: 1 },
      ],
      unreported: 0,
    });
    assert.deepEqual(await versions("days=7&platform=windows"), {
      rows: [{ version: "0.2.16", activeInstallations: 1 }],
      unreported: 1,
    });
    assert.deepEqual(await versions("days=7&platform=ios"), { rows: [], unreported: 1 });
    assert.deepEqual(await versions("days=7&platform=android"), { rows: [], unreported: 0 });
  } finally {
    await app.close();
  }
});

test("version statistics bound daily storage and keep counting installs and known versions", async () => {
  const app = await createApp({ database: ":memory:", admin });
  const report = async (installationId, platform, version) => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/telemetry",
      headers: { "x-lumo-app-version": version },
      payload: { installationId, platform, metrics: { launch: 1 } },
    });
    assert.equal(response.statusCode, 202, response.body);
  };
  try {
    for (let patch = 0; patch < 32; patch++)
      await report("version-catalog-device", "macos", `0.2.${patch}`);
    await report("version-overflow-device", "macos", "0.2.32");
    await report("version-known-device", "macos", "0.2.1+build.7");
    await report("version-catalog-device", "windows", "0.2.32");
    const headers = auth(await login(app));
    const mac = (await app.inject({ url: "/v1/admin/analytics?platform=macos", headers })).json();
    assert.equal(mac.activeInstallations, 3);
    assert.equal(mac.clientVersions.rows.length, 32);
    assert.deepEqual(mac.clientVersions.rows[0], { version: "0.2.1", activeInstallations: 2 });
    assert.equal(mac.clientVersions.unreported, 1);
    const windows = (
      await app.inject({ url: "/v1/admin/analytics?platform=windows", headers })
    ).json();
    assert.deepEqual(windows.clientVersions, {
      rows: [{ version: "0.2.32", activeInstallations: 1 }],
      unreported: 0,
    });
  } finally {
    await app.close();
  }
});

test("recommendations are scoped, ordered, admin-only to edit and paginated in audit", async () => {
  const app = await createApp({ database: ":memory:", admin });
  try {
    const headers = auth(await login(app));
    const url = "/v1/admin/recommendations";
    const save = (payload) => app.inject({ url, method: "POST", headers, payload });
    const models = async () =>
      (await app.inject("/v1/recommendations?placement=model")).json().items;
    assert.equal(
      (await app.inject({ url, headers: auth((await signup(app)).cookie) })).statusCode,
      403,
    );
    const initial = (await app.inject({ url, headers })).json();
    assert.deepEqual(initial.items, []);
    const seedPayload = {
      placement: "model",
      title: "Yuzu",
      description: "Model partner",
      url: "https://yuzuapi.com/auth.html?ref=ZNETVQRNBSQ3",
      position: 10,
      enabled: true,
    };
    const seed = (await save(seedPayload)).json().items[0];
    const item = {
      placement: "model",
      title: "Example",
      url: "https://example.org",
      description: "",
      position: 0,
      enabled: true,
    };
    assert.equal((await save({ ...item, url: "javascript:alert(1)" })).statusCode, 400);
    const created = await save(item);
    assert.equal(created.statusCode, 200, created.body);
    const id = created.json().items[0].id;
    assert.deepEqual(
      (await models()).map((row) => row.title),
      ["Example", "Yuzu"],
    );
    await save({ ...item, id, placement: "skill" });
    await save({ ...seed, enabled: false });
    assert.deepEqual(await models(), []);
    await save({ id, remove: true });
    assert.deepEqual((await app.inject("/v1/recommendations?placement=skill")).json().items, []);
    const page = (await app.inject({ url: "/v1/admin/audit?page=2&pageSize=2", headers })).json();
    assert.equal(page.total, 5);
    assert.equal(page.entries[1].action, "recommendation_created");
  } finally {
    await app.close();
  }
});

test("model cards persist their setup and limit, and move only within their category", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lumo-recommendations-"));
  const path = join(temp, "db.sqlite");
  let app = await createApp({ database: path, admin });
  const pathAdmin = "/v1/admin/recommendations";
  const modelCatalog = async () => (await app.inject("/v1/recommendations?placement=model")).json();
  try {
    const headers = auth(await login(app));
    const post = (suffix, payload, authHeaders = headers) =>
      app.inject({ url: pathAdmin + suffix, method: "POST", headers: authHeaders, payload });
    const original = await modelCatalog();
    assert.equal(original.visibleLimit, 2);
    assert.deepEqual(original.items, []);
    const yuzu = (
      await post("", {
        placement: "model",
        title: "Yuzu",
        description: "Model partner",
        url: "https://yuzuapi.com/auth.html?ref=ZNETVQRNBSQ3",
        position: 10,
        enabled: true,
        modelSetup: {
          endpoints: {
            responses: "https://api.yuzuapi.com/v1",
            anthropic: "https://api.yuzuapi.com",
          },
          docsUrl: "https://yuzuapi.com/docs.html",
        },
      })
    )
      .json()
      .items.find((row) => row.title === "Yuzu");
    assert.equal(yuzu.modelSetup.endpoints.responses, "https://api.yuzuapi.com/v1");
    assert.equal(yuzu.modelSetup.endpoints.anthropic, "https://api.yuzuapi.com/");
    const item = {
      placement: "model",
      title: "Example",
      description: "Model card",
      url: "https://example.org/join",
      position: 10,
      enabled: true,
      logoUrl: "https://example.org/logo.svg",
      modelSetup: { endpoints: { responses: "https://api.example.org/v1" } },
    };
    assert.equal(
      (await post("", { ...item, modelSetup: { endpoints: { responses: "http://example.org" } } }))
        .statusCode,
      400,
    );
    assert.equal(
      (await post("", { ...item, logoUrl: "http://example.org/logo.svg" })).statusCode,
      400,
    );
    const saved = await post("", item);
    assert.equal(saved.statusCode, 200, saved.body);
    const example = saved.json().items.find((row) => row.title === item.title);
    assert.equal(example.logoUrl, item.logoUrl);
    assert.equal(
      (await modelCatalog()).items.find((row) => row.title === item.title).logoUrl,
      item.logoUrl,
    );
    const agent = (await post("", { ...item, title: "Other", placement: "agent" }))
      .json()
      .items.find((row) => row.placement === "agent");
    assert.equal(agent.modelSetup, null);
    const publisher = auth((await signup(app)).cookie);
    const move = { id: example.id, neighborId: yuzu.id, direction: "up" };
    assert.equal((await post("/order", move, publisher)).statusCode, 403);
    assert.equal((await post("/order", { ...move, neighborId: agent.id })).statusCode, 409);
    assert.equal((await post("/order", move)).statusCode, 200);
    assert.equal((await post("/order", move)).statusCode, 409);
    assert.deepEqual(
      (await modelCatalog()).items.map((row) => row.id),
      [example.id, yuzu.id],
    );
    const extra = (await post("", { ...item, title: "Third", position: 3, enabled: false }))
      .json()
      .items.find((row) => row.title === "Third");
    const drag = {
      id: example.id,
      targetId: extra.id,
      expectedOrder: [example.id, yuzu.id, extra.id],
    };
    assert.equal((await post("/order", { ...drag, targetId: agent.id })).statusCode, 409);
    const reordered = await post("/order", drag);
    assert.equal(reordered.statusCode, 200, reordered.body);
    assert.deepEqual(
      reordered
        .json()
        .items.filter((row) => row.placement === "model")
        .map((row) => row.id),
      [yuzu.id, extra.id, example.id],
    );
    assert.equal((await post("/order", drag)).statusCode, 409);
    assert.deepEqual(
      (await modelCatalog()).items.map((row) => row.id),
      [yuzu.id, example.id],
    );
    assert.equal((await post("/visibility", { visibleLimit: -1 })).statusCode, 400);
    assert.equal(
      (await post("/visibility", { placement: "all", visibleLimit: 3 })).statusCode,
      400,
    );
    assert.equal((await post("/visibility", { visibleLimit: 0 })).statusCode, 200);
    assert.equal((await modelCatalog()).visibleLimit, 0);
    assert.equal((await post("/visibility", { visibleLimit: 1 })).statusCode, 200);
    const agentLimit = await post("/visibility", { placement: "agent", visibleLimit: 4 });
    assert.deepEqual(agentLimit.json().visibleLimits, { model: 1, agent: 4, skill: 2 });
    const skillLimit = await post("/visibility", { placement: "skill", visibleLimit: 0 });
    assert.deepEqual(skillLimit.json().visibleLimits, { model: 1, agent: 4, skill: 0 });
    assert.equal((await post("/state", { id: yuzu.id, enabled: false })).statusCode, 200);
    const edited = await post("", { ...item, id: yuzu.id, enabled: undefined, title: "Yuzu 更新" });
    assert.equal(edited.statusCode, 200, edited.body);
    assert.equal(edited.json().items.find((row) => row.id === yuzu.id).enabled, 0);
    await app.close();
    app = await createApp({ database: path, admin });
    const catalog = await modelCatalog();
    assert.equal(catalog.visibleLimit, 1);
    assert.equal(catalog.items.length, 1);
    assert.equal(catalog.items[0].modelSetup.endpoints.responses, "https://api.example.org/v1");
    assert.equal(catalog.items[0].url, item.url);
    assert.equal(catalog.items[0].logoUrl, item.logoUrl);
    assert.equal((await app.inject("/v1/recommendations?placement=agent")).json().visibleLimit, 4);
    assert.equal((await app.inject("/v1/recommendations?placement=skill")).json().visibleLimit, 0);
  } finally {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});
