import { test } from "node:test";
import assert from "node:assert/strict";
import {
  officeLayout,
  workstation,
  characterStyle,
  sampleRoute,
  routeLength,
} from "../src/layout.ts";
test("workstations have unique seats inside the room for 1–24 members", () => {
  for (const count of [1, 4, 10, 16, 24]) {
    const { width, depth } = officeLayout(count),
      seats = new Set();
    for (let i = 0; i < count; i++) {
      const h = workstation(i, count);
      assert.ok(Math.abs(h[0]) + 1.1 < width / 2);
      assert.ok(Math.abs(h[2]) + 0.55 < depth / 2);
      seats.add(h.join(","));
    }
    assert.equal(seats.size, count);
  }
});
test("route sampling is continuous across corners and clamps at destination", () => {
  const route = [
    [0, 0],
    [2, 0],
    [2, 3],
  ];
  assert.equal(routeLength(route), 5);
  assert.deepEqual(sampleRoute(route, 99), { x: 2, z: 3, angle: Math.PI });
  const a = sampleRoute(route, 1.99),
    b = sampleRoute(route, 2.01);
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.03);
});
test("character designs are stable and offer six different silhouettes/accessories", () => {
  const styles = Array.from({ length: 6 }, (_, i) => characterStyle("role-" + i, i));
  assert.equal(new Set(styles.map((s) => s.variant)).size, 6);
  assert.deepEqual(characterStyle("designer", 2), characterStyle("designer", 2));
  assert.ok(new Set(styles.map((s) => s.fur)).size > 1);
});
