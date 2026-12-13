import test from "node:test";
import assert from "node:assert/strict";
import { reconcileDocument } from "../src/reconcile.ts";

test("a large save snapshot retains every unchanged node and asset without losing edits or deletions", () => {
  const previous = {
    id: "design",
    revision: 1,
    nodes: Object.fromEntries(
      Array.from({ length: 1300 }, (_, i) => [
        "node-" + i,
        { id: "node-" + i, x: i, children: [], style: { fill: "#fff" } },
      ]),
    ) as Record<string, { id: string; x: number; children: string[]; style?: { fill: string } }>,
    assets: { image: { mime: "image/png", data: "image-data" } },
  };
  const incoming = structuredClone(previous);
  incoming.revision = 2;
  incoming.nodes["node-5"].x = 900;
  delete incoming.nodes["node-6"];
  incoming.nodes.new = { id: "new", x: 0, children: [] };
  const result = reconcileDocument(previous, incoming);
  assert.equal(result.revision, 2);
  assert.equal(result.nodes["node-5"].x, 900);
  assert.notEqual(result.nodes["node-5"], previous.nodes["node-5"]);
  assert.equal(result.nodes["node-6"], undefined);
  assert.equal(result.nodes.new, incoming.nodes.new);
  assert.equal(result.assets.image, previous.assets.image);
  assert.equal(
    Object.entries(result.nodes).filter(([id, node]) => node === previous.nodes[id]).length,
    1298,
  );
  assert.equal(previous.nodes["node-5"].x, 5);
  assert.ok(previous.nodes["node-6"]);
});
test("nested changes and different projects cannot reuse stale entries, property order alone does not invalidate a node", () => {
  const previous = {
    id: "one",
    nodes: { a: { x: 2, children: ["b"], style: { fill: "white" } } },
    assets: {},
  };
  const reordered = {
    id: "one",
    nodes: { a: { style: { fill: "white" }, children: ["b"], x: 2 } },
    assets: {},
  };
  assert.equal(reconcileDocument(previous, reordered).nodes.a, previous.nodes.a);
  reordered.nodes.a.style.fill = "black";
  assert.notEqual(reconcileDocument(previous, reordered).nodes.a, previous.nodes.a);
  reordered.id = "two";
  assert.equal(reconcileDocument(previous, reordered), reordered);
});
