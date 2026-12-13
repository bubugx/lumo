import { test } from "node:test";
import assert from "node:assert/strict";
import { EmployeeJourney } from "../src/journey.ts";
const view = (event, phase = "work") => ({
  session: { id: "s" },
  roles: [
    { id: "chief", name: "统领者" },
    { id: "dev", name: "开发" },
    { id: "qa", name: "测试" },
  ],
  activities: [],
  messages: [],
  historical: true,
  event,
  run: {
    coordinatorId: "chief",
    tasks: [{ id: "t", roleId: "dev", phase, status: event?.status || "running" }],
  },
});
function finish(journey, max = 3000) {
  const stops = [];
  for (let i = 0; i < max; i++) {
    const s = journey.tick(0.05);
    if (!s.walking && (!stops.length || stops.at(-1).label !== s.action.label))
      stops.push({ ...s.action, point: [...s.point] });
    if (!s.busy) return stops;
  }
  throw Error("journey never completed");
}
test("leader is seated on sofa, workers collect tasks there and return to their own desks", () => {
  const v = view({ id: "run", kind: "task", roleId: "dev", status: "running", at: 1 });
  const chief = new EmployeeJourney(v, 0);
  assert.equal(chief.base.zone, "sofa");
  assert.deepEqual(chief.point, [-4, 4.45]);
  const worker = new EmployeeJourney(v, 1),
    stops = finish(worker);
  assert.ok(stops.some((s) => s.zone === "reception" && s.label === "领取任务"));
  assert.equal(stops.at(-1).zone, "desk");
  assert.ok(
    Math.hypot(worker.point[0] - worker.base.point[0], worker.point[1] - worker.base.point[1]) <
      0.001,
  );
});
test("rapid completion cannot turn a worker around before task collection actually finishes", () => {
  const running = view({ id: "start", kind: "task", roleId: "dev", status: "running", at: 1 });
  const j = new EmployeeJourney(running, 1);
  j.tick(0.5);
  const destination = [...j.active.action.point];
  j.observe(view({ id: "done", kind: "task", roleId: "dev", status: "completed", at: 2 }));
  assert.deepEqual(j.active.action.point, destination);
  const stops = finish(j);
  assert.ok(stops.some((s) => s.label === "领取任务"));
  assert.ok(stops.some((s) => s.label === "提交交付内容"));
  assert.equal(stops.at(-1).zone, "desk");
});
test("conversation dwell starts after arrival and lasts for the full interaction", () => {
  const v = view({ id: "chat", kind: "mention", roleId: "dev", to: ["qa"], at: 1 });
  const j = new EmployeeJourney(v, 1);
  let arrived = false;
  for (let i = 0; i < 1500; i++) {
    const s = j.tick(0.02);
    if (!s.walking && s.action.zone === "meeting") {
      arrived = true;
      break;
    }
  }
  assert.ok(arrived);
  assert.ok(j.active.remaining > 3.9);
  for (let i = 0; i < 150; i++) j.tick(0.02);
  assert.equal(j.action.zone, "meeting");
  const stops = finish(j);
  assert.equal(stops.at(-1).zone, "desk");
});
test("pausing freezes a journey, seeking snaps to state, and returning live does not replay old history", () => {
  const v = view({ id: "start", kind: "task", roleId: "dev", status: "running", at: 1 });
  const j = new EmployeeJourney(v, 1);
  j.tick(0.5);
  const before = [...j.point];
  j.tick(100, { animate: false });
  assert.deepEqual(j.point, before);
  j.tick(0, { snap: true });
  assert.deepEqual(j.point, j.base.point);
  const live = {
    ...v,
    historical: false,
    run: { ...v.run, timeline: [{ ...v.event, taskId: "t" }] },
  };
  j.observe(live);
  assert.equal(j.queue.length, 0);
});
test("live batched task events are retained, once each, in host order", () => {
  const initial = { ...view(null), historical: false };
  const j = new EmployeeJourney(initial, 1);
  const timeline = [
    { id: "a", taskId: "t", roleId: "dev", at: 1, status: "running" },
    { id: "b", taskId: "t", roleId: "dev", at: 2, status: "completed" },
  ];
  const next = { ...initial, run: { ...initial.run, timeline } };
  j.observe(next);
  const labels = j.queue.map((a) => a.label);
  assert.ok(labels.includes("领取任务"));
  assert.ok(labels.includes("提交交付内容"));
  j.observe(next);
  assert.deepEqual(
    j.queue.map((a) => a.label),
    labels,
  );
});
