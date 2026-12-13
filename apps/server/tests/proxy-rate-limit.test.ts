import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/app.ts";

test("one trusted proxy hop isolates pairing limits and ignores spoofed earlier hops", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lumo-proxy-limit-"));
  const app = await createApp({
    database: join(temp, "db.sqlite"),
    trustedProxyIps: ["127.0.0.1", "::1"],
  });
  try {
    const pair = (forwarded) =>
      app.inject({
        method: "POST",
        url: "/v1/pairings",
        headers: { "x-forwarded-for": forwarded },
      });
    for (let i = 0; i < 30; i++) assert.equal((await pair("192.0.2.10")).statusCode, 200);
    assert.equal((await pair("192.0.2.10")).statusCode, 429);
    assert.equal((await pair("192.0.2.20")).statusCode, 200);
    assert.equal((await pair("198.51.100.99, 192.0.2.10")).statusCode, 429);
  } finally {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});
test("default direct deployments cannot bypass pairing limits using forwarded headers", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lumo-direct-limit-"));
  const app = await createApp({ database: join(temp, "db.sqlite"), trustedProxyIps: [] });
  try {
    for (let i = 0; i < 30; i++)
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/v1/pairings",
            headers: { "x-forwarded-for": `192.0.2.${i + 1}` },
          })
        ).statusCode,
        200,
      );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/pairings",
          headers: { "x-forwarded-for": "203.0.113.99" },
        })
      ).statusCode,
      429,
    );
  } finally {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});
