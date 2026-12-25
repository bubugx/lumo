import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/app.ts";
const admin = {
  email: "feedback-admin@test.local",
  password: "feedback-test-password-2026",
};
const headers = { "x-lumo-client": "web", origin: "http://127.0.0.1:1431" };
const auth = (cookie) => ({ ...headers, cookie: `lumo_session=${cookie}` });
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
function body() {
  return {
    id: randomUUID(),
    description: "测试反馈：点击工具按钮后出现异常，请检查布局。",
    version: "0.1.0",
    platform: "macos",
    logs: {
      text:
        JSON.stringify({
          timestamp: Date.now(),
          event: "native_error",
          operation: "save_state",
          durationMs: 8,
        }) + "\n",
      start: Date.now() - 7200000,
      end: Date.now(),
      truncated: false,
    },
    images: [{ name: "问题.png", mime: "image/png", data: png }],
  };
}
const submit = (app, payload, ip = "127.0.0.1") =>
  app.inject({
    method: "POST",
    url: "/v1/feedback",
    headers: { "x-lumo-client": "desktop" },
    payload,
    remoteAddress: ip,
  });
async function login(app) {
  const r = await app.inject({
    method: "POST",
    url: "/v1/auth/admin/login",
    headers,
    payload: admin,
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.cookies[0].value;
}
test("feedback workflow: anonymous submit, privileged inspection, update, retry, images and deletion", async () => {
  const app = await createApp({ database: ":memory:", admin });
  try {
    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/v1/admin/feedback/test",
      headers: {
        origin: "http://127.0.0.1:1431",
        "access-control-request-method": "PATCH",
        "access-control-request-headers": "x-lumo-client,content-type",
      },
    });
    assert.equal(preflight.headers["access-control-allow-origin"], "http://127.0.0.1:1431");
    assert.match(preflight.headers["access-control-allow-methods"], /PATCH/);
    const b = body();
    const r = await submit(app, b);
    assert.equal(r.statusCode, 202, r.body);
    assert.equal(r.json().id, b.id);
    assert.equal((await app.inject("/v1/admin/feedback")).statusCode, 401);
    assert.equal((await app.inject(`/v1/admin/feedback/${b.id}`)).statusCode, 401);
    const p = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers,
      payload: {
        email: "publisher-feedback@test.local",
        password: "publisher-password-2026",
      },
    });
    assert.equal(
      (
        await app.inject({
          url: "/v1/admin/feedback",
          headers: auth(p.cookies[0].value),
        })
      ).statusCode,
      403,
    );
    const cookie = await login(app);
    const list = (
      await app.inject({
        url: "/v1/admin/feedback?status=all&offset=0",
        headers: auth(cookie),
      })
    ).json();
    assert.equal(list.total, 1);
    assert.equal("logs" in list.issues[0], false);
    assert.equal("images" in list.issues[0], false);
    const page = await app.inject({
      url: "/v1/admin/feedback?status=all&page=3&pageSize=10",
      headers: auth(cookie),
    });
    assert.equal(page.statusCode, 200, page.body);
    assert.deepEqual(page.json(), { ...list, page: 1, pageSize: 10 });
    const detail = (
      await app.inject({
        url: `/v1/admin/feedback/${b.id}`,
        headers: auth(cookie),
      })
    ).json().issue;
    assert.equal(detail.description, b.description);
    assert.equal(detail.logs, b.logs.text);
    assert.equal(detail.images.length, 1);
    const path = `/v1/admin/feedback/${b.id}/images/${detail.images[0].id}`;
    assert.equal((await app.inject(path)).statusCode, 401);
    const picture = await app.inject({ url: path, headers: auth(cookie) });
    assert.equal(picture.statusCode, 200);
    assert.equal(picture.headers["content-type"], "image/png");
    assert.deepEqual(picture.rawPayload, Buffer.from(png, "base64"));
    const update = {
      method: "PATCH",
      url: `/v1/admin/feedback/${b.id}`,
      payload: { status: "investigating", notes: "复现成功，检查面板尺寸。" },
    };
    assert.equal(
      (
        await app.inject({
          ...update,
          headers: {
            cookie: `lumo_session=${cookie}`,
            origin: "https://evil.example",
          },
        })
      ).statusCode,
      403,
    );
    assert.equal((await app.inject({ ...update, headers: auth(cookie) })).statusCode, 200);
    assert.equal(
      (
        await app.inject({
          url: "/v1/admin/feedback?status=resolved",
          headers: auth(cookie),
        })
      ).json().total,
      0,
    );
    assert.equal((await submit(app, b)).statusCode, 202);
    assert.equal(
      (await app.inject({ url: "/v1/admin/feedback", headers: auth(cookie) })).json().total,
      1,
    );
    const changed = (
      await app.inject({
        url: `/v1/admin/feedback/${b.id}`,
        headers: auth(cookie),
      })
    ).json().issue;
    assert.equal(changed.status, "investigating");
    assert.match(changed.notes, /复现成功/);
    assert.equal(
      (
        await app.inject({
          method: "DELETE",
          url: `/v1/admin/feedback/${b.id}`,
          headers: auth(cookie),
        })
      ).statusCode,
      200,
    );
    assert.equal((await app.inject({ url: path, headers: auth(cookie) })).statusCode, 404);
  } finally {
    await app.close();
  }
});
test("feedback accepts optional descriptions and stores short and long descriptions", async () => {
  const app = await createApp({ database: ":memory:", admin });
  try {
    const cookie = await login(app);
    const long = "排查步骤".repeat(2501);
    const examples = [undefined, "", "  \n  ", "卡顿", long];
    const submitted = new Map();
    for (const description of examples) {
      const payload = body();
      if (description === undefined) {
        delete payload.description;
        payload.logs.text = "";
        payload.images = [];
      } else payload.description = description;
      const response = await submit(app, payload);
      assert.equal(response.statusCode, 202, response.body);
      assert.equal(response.json().id, payload.id);
      const expected = description?.trim() ?? "";
      submitted.set(payload.id, expected);
      const detail = await app.inject({
        url: `/v1/admin/feedback/${payload.id}`,
        headers: auth(cookie),
      });
      assert.equal(detail.statusCode, 200, detail.body);
      assert.equal(detail.json().issue.description, expected);
    }
    const list = await app.inject({ url: "/v1/admin/feedback", headers: auth(cookie) });
    assert.equal(list.statusCode, 200, list.body);
    assert.equal(list.json().total, examples.length);
    for (const issue of list.json().issues)
      assert.equal(issue.summary, submitted.get(issue.id)?.slice(0, 120));
  } finally {
    await app.close();
  }
});
test("feedback rejects unknown data, invalid ranges, disguised images, oversize requests and abuse", async () => {
  const app = await createApp({ database: ":memory:" });
  try {
    let index = 1;
    for (const change of [
      (b) => ({ ...b, conversation: "private chat" }),
      (b) => ({ ...b, logs: { ...b.logs, start: b.logs.end + 1 } }),
      (b) => ({ ...b, logs: { ...b.logs, text: "中".repeat(200000) } }),
      (b) => ({
        ...b,
        images: [
          {
            name: "x.png",
            mime: "image/png",
            data: Buffer.from("<svg>not an image</svg>").toString("base64"),
          },
        ],
      }),
      (b) => ({ ...b, images: Array.from({ length: 6 }, () => b.images[0]) }),
      (b) => ({ ...b, description: "a".repeat(5 * 1024 * 1024 + 1) }),
      (b) => ({
        ...b,
        images: [
          {
            name: "large.png",
            mime: "image/png",
            data: Buffer.alloc(2 * 1024 * 1024 + 1).toString("base64"),
          },
        ],
      }),
    ]) {
      const r = await submit(app, change(body()), `192.0.2.${index++}`);
      assert.equal(r.statusCode, 400, r.body);
    }
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/feedback",
          payload: body(),
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/feedback",
          headers: {
            "content-type": "application/json",
            "x-lumo-client": "desktop",
          },
          payload: " ".repeat(8 * 1024 * 1024 + 1),
          remoteAddress: "192.0.2.100",
        })
      ).statusCode,
      413,
    );
    for (let i = 0; i < 5; i++)
      assert.equal((await submit(app, body(), "192.0.2.200")).statusCode, 202);
    assert.equal((await submit(app, body(), "192.0.2.200")).statusCode, 429);
  } finally {
    await app.close();
  }
});
test("feedback survives restart and purges expired issues with their attachments", async () => {
  const root = await mkdtemp(join(tmpdir(), "lumo-feedback-"));
  const path = join(root, "test.sqlite");
  let app;
  try {
    app = await createApp({ database: path, admin });
    const b = body();
    assert.equal((await submit(app, b)).statusCode, 202);
    await app.close();
    app = null;
    app = await createApp({ database: path, admin });
    const cookie = await login(app);
    assert.equal(
      (
        await app.inject({
          url: `/v1/admin/feedback/${b.id}`,
          headers: auth(cookie),
        })
      ).statusCode,
      200,
    );
    await app.close();
    app = null;
    const db = new DatabaseSync(path);
    db.prepare("UPDATE feedback SET created=0").run();
    db.close();
    app = await createApp({ database: path, admin });
    const second = await login(app);
    assert.equal(
      (await app.inject({ url: "/v1/admin/feedback", headers: auth(second) })).json().total,
      0,
    );
    const inspect = new DatabaseSync(path);
    assert.equal(inspect.prepare("SELECT count(*) AS n FROM feedback_images").get().n, 0);
    inspect.close();
  } finally {
    if (app) await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
