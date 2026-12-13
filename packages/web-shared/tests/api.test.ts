import test from "node:test";
import assert from "node:assert/strict";
import { api, ApiError } from "../api.ts";

test("bodyless logout omits JSON content type while preserving credential and CSRF headers", async () => {
  const fetcher = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, options) => {
      assert.equal(options.method, "POST");
      assert.equal(options.credentials, "include");
      assert.equal(options.headers["X-Lumo-Client"], "web");
      assert.equal(options.headers["Content-Type"], undefined);
      return Response.json({ ok: true });
    };
    assert.deepEqual(await api("/v1/auth/logout", { method: "POST" }), { ok: true });
    globalThis.fetch = async (_url, options) => {
      assert.equal(options.headers["Content-Type"], "application/json");
      assert.equal(options.body, JSON.stringify({ email: "test@example.invalid" }));
      return Response.json({ error: "请先登录插件管理账户" }, { status: 401 });
    };
    await assert.rejects(
      api("/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "test@example.invalid" }),
      }),
      (error) => error instanceof ApiError && error.status === 401 && /登录/.test(error.message),
    );
  } finally {
    globalThis.fetch = fetcher;
  }
});
