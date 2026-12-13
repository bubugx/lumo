import test from "node:test";
import assert from "node:assert/strict";
import {
  marqueeNodes,
  worldMatrix,
  localPoint,
  transformPoint,
  penPath,
  pathHandles,
  movePathHandle,
} from "../src/interaction.ts";
import { emptyDocument, baseNode, tokenApplyProps } from "../src/document.ts";

test("marquee selects nested children, prunes fully selected ancestors and skips locked or hidden layers", () => {
  const doc = emptyDocument(),
    page = doc.pageIds[0];
  const add = (id, parent, props = {}) => {
    doc.nodes[id] = baseNode("RECTANGLE", parent, { id, width: 20, height: 20, ...props });
    doc.nodes[parent].children.push(id);
  };
  add("frame", page, { type: "FRAME", x: 100, y: 100, width: 200, height: 200 });
  add("a", "frame", { x: 20, y: 20 });
  add("b", "frame", { x: 60, y: 20 });
  add("hidden", "frame", { visible: false, x: 20, y: 20 });
  add("locked", "frame", { locked: true, x: 20, y: 20 });
  assert.deepEqual(marqueeNodes(doc, page, { x: 110, y: 110 }, { x: 185, y: 145 }), ["a", "b"]);
  assert.deepEqual(marqueeNodes(doc, page, { x: 90, y: 90 }, { x: 310, y: 310 }), ["frame"]);
  assert.deepEqual(marqueeNodes(doc, page, { x: 310, y: 310 }, { x: 90, y: 90 }), ["frame"]);
  assert.deepEqual(marqueeNodes(doc, page, { x: 0, y: 0 }, { x: 400, y: 400 }, "frame"), [
    "a",
    "b",
  ]);
});
test("path editing maps nested rotated nodes into their own coordinates", () => {
  const doc = emptyDocument(),
    page = doc.pageIds[0];
  doc.nodes.parent = baseNode("FRAME", page, { id: "parent", x: 80, y: 20, rotation: 30 });
  doc.nodes.vector = baseNode("VECTOR", "parent", { id: "vector", x: 18, y: 22, rotation: 65 });
  const p = { x: 32, y: 48 },
    world = transformPoint(worldMatrix(doc, "vector"), p),
    local = localPoint(doc, "vector", world);
  assert.ok(Math.abs(p.x - local.x) < 1e-8);
  assert.ok(Math.abs(p.y - local.y) < 1e-8);
});
test("pen creates cubic geometry and moving an anchor preserves adjacent tangent offsets", () => {
  const path = penPath(
    [
      { x: 0, y: 0, hx: 10, hy: 20 },
      { x: 80, y: 60, hx: 15, hy: 5 },
      { x: 120, y: 20 },
    ],
    true,
  );
  assert.match(path, /C/);
  assert.match(path, /Z$/);
  const { handles } = pathHandles(path);
  assert.ok(handles.some((h) => h.kind === "control"));
  const moved = movePathHandle(path, 1, 5, { x: 90, y: 80 }),
    after = pathHandles(moved).segments;
  assert.deepEqual(after[1].slice(3), [75, 75, 90, 80]);
  assert.deepEqual(after[2].slice(1, 3), [105, 85]);
});
test("manual typography and dimension styles apply to chosen design properties", () => {
  assert.deepEqual(tokenApplyProps({ type: "dimension", value: 16 }, "gap"), { gap: 16 });
  assert.deepEqual(tokenApplyProps({ type: "dimension", value: 16 }, "padding"), { padding: 16 });
  assert.deepEqual(
    tokenApplyProps({
      type: "typography",
      value: {
        fontFamily: "Inter",
        fontSize: 24,
        fontWeight: 600,
        lineHeight: 1.3,
        arbitrary: true,
      },
    }),
    { fontFamily: "Inter", fontSize: 24, fontWeight: 600, lineHeight: 1.3 },
  );
});
