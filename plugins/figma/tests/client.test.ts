import { test } from "node:test";
import assert from "node:assert/strict";
import { createDesignClient } from "../src/client.ts";

test("12 thumbnails use one image API request; switching to a detail reuses it", async () => {
  const calls = [];
  const client = createDesignClient(async (action, args) => {
    calls.push({ action, args });
    return {
      images: Object.fromEntries(args.ids.map((id) => [id, { nodeId: id, data: "preview" }])),
    };
  });
  const args = { fileKey: "fixture", version: "v1", format: "png" };
  const images = await Promise.all(
    Array.from({ length: 12 }, (_, i) => client.request("render", { ...args, nodeId: `1:${i}` })),
  );
  assert.equal(images.length, 12);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "renders");
  assert.equal(calls[0].args.ids.length, 12);
  assert.equal((await client.request("render", { ...args, nodeId: "1:0" })).data, "preview");
  assert.equal(calls.length, 1);
  await client.request("render", { ...args, nodeId: "1:0", force: true });
  assert.equal(calls.length, 2);
  await client.request("render", { ...args, nodeId: "1:0" });
  assert.equal(calls.length, 2);
});

test("deduplicates pending calls, separates designs and versions, clears on account change", async () => {
  const calls = [];
  const client = createDesignClient(async (action, args) => {
    calls.push(args);
    return { version: args.version };
  });
  const args = { fileKey: "a", ids: ["1:2"], version: "v1" };
  await Promise.all([client.request("nodes", args), client.request("nodes", args)]);
  assert.equal(calls.length, 1);
  await client.request("nodes", { ...args, fileKey: "b" });
  await client.request("nodes", { ...args, version: "v2" });
  assert.equal(calls.length, 3);
  client.clear();
  await client.request("nodes", args);
  assert.equal(calls.length, 4);
});

test("failed previews do not poison the cache or hide sibling results", async () => {
  let count = 0;
  const client = createDesignClient(async () => {
    count++;
    return { images: { good: { data: "image" } }, errors: { bad: "节点不可见" } };
  });
  const results = await Promise.allSettled(
    ["good", "bad"].map((nodeId) => client.request("render", { fileKey: "a", nodeId })),
  );
  assert.equal(results[0].status, "fulfilled");
  const failure = results[1];
  assert(failure.status === "rejected");
  assert.match(failure.reason.message, /不可见/);
  await assert.rejects(client.request("render", { fileKey: "a", nodeId: "bad" }), /不可见/);
  assert.equal(count, 2);
});
