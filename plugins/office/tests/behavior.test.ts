import { test } from "node:test";
import assert from "node:assert/strict";
import { employeeActivity, pathBetween } from "../src/behavior.ts";
import { routeLength, sampleRoute, workstation } from "../src/layout.ts";
const view = (phase = "work", status = "running") => ({
  roles: [{ id: "a" }, { id: "b" }, { id: "leader" }],
  activities: [],
  run: {
    coordinatorId: "leader",
    status: "active",
    tasks: [{ id: "t", roleId: "a", phase, status }],
  },
});
test("real task phases direct employees to meeting, desk, board and seated rest", () => {
  assert.equal(employeeActivity(view("plan"), 0).zone, "meeting");
  assert.equal(employeeActivity(view("coordinate"), 0).pose, "talk");
  assert.equal(employeeActivity(view(), 0).zone, "desk");
  assert.equal(employeeActivity(view("review"), 0).zone, "board");
  assert.equal(employeeActivity(view("work", "completed"), 0).zone, "desk");
  assert.equal(employeeActivity(view("work", "pending"), 0).pose, "read");
  assert.equal(employeeActivity(view("work", "pending"), 0).zone, "desk");
  assert.equal(employeeActivity({ ...view(), run: null }, 1).pose, "rest");
  const paused = view();
  paused.run.status = "paused";
  assert.equal(employeeActivity(paused, 0).label, "暂停工作");
});
test("@ participants discuss then return to their execution workstations", () => {
  const v: ReturnType<typeof view> & { event?: { kind: string; roleId: string; to: string[] } } =
    view();
  v.event = { kind: "mention", roleId: "a", to: ["b"] };
  assert.equal(employeeActivity(v, 0).zone, "meeting");
  assert.equal(employeeActivity(v, 1).zone, "meeting");
  assert.equal(employeeActivity(v, 0, false).zone, "desk");
  const meeting = employeeActivity(v, 0).point,
    desk = employeeActivity(v, 0, false).point,
    route = pathBetween(meeting, desk, 2);
  assert.deepEqual(route[0], meeting);
  assert.deepEqual(route.at(-1), desk);
  assert.ok(routeLength(route) > 0);
  assert.equal(routeLength(pathBetween(desk, desk, 2)), 0);
});
test("routing between social zones and desks avoids every work surface", () => {
  for (const count of [4, 10, 24])
    for (let i = 0; i < count; i++) {
      const h = workstation(i, count),
        desk = [h[0], h[2] + 0.82];
      for (const target of [
        [1.2, 1],
        [5.2, 3],
        [-3.3, 1],
        [6.7, -4.1],
      ])
        for (const route of [pathBetween(desk, target, count), pathBetween(target, desk, count)]) {
          for (let d = 0; d <= routeLength(route); d += 0.13) {
            const p = sampleRoute(route, d);
            for (let j = 0; j < count; j++) {
              const w = workstation(j, count);
              assert.ok(
                !(Math.abs(p.x - w[0]) < 1.25 && Math.abs(p.z - w[2]) < 0.67),
                "walking through desk",
              );
              assert.ok(
                !(Math.abs(p.x - w[0]) < 0.53 && Math.abs(p.z - w[2] - 1.1) < 0.24),
                "walking through chair back",
              );
            }
          }
        }
    }
});
