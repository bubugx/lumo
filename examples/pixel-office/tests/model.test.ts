import { test } from "node:test";
import assert from "node:assert/strict";
import { office } from "../src/model.ts";
test("no active team", () => assert.deepEqual(office(null), { tasks: [], members: [] }));
test("running takes priority over failures, then pending and completed tasks", () => {
  for (const failure of ["error", "failed"]) {
    for (const statuses of [
      [failure],
      [failure, "completed"],
      ["pending", failure],
      [failure, "pending"],
      [failure, "running"],
    ]) {
      const tasks = statuses.map((status) => ({ roleId: "a", status }));
      const { members } = office({
        session: { name: "test" },
        roles: [{ id: "a", name: "A" }],
        run: { tasks },
      });
      assert.equal(members[0].status, statuses.includes("running") ? "running" : "failed");
      assert.equal(tasks[statuses.indexOf(failure)].status, failure);
    }
  }
});
test("group tasks by role, keep idle members and ignore replaced tasks", () => {
  const { members, tasks } = office({
    session: { name: "test" },
    roles: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
      { id: "c", name: "C" },
    ],
    run: {
      tasks: [
        { roleId: "a", status: "failed" },
        { roleId: "a", status: "running" },
        { roleId: "b", status: "waiting", waitingReason: "input" },
        { roleId: "b", status: "completed" },
        { roleId: "c", status: "superseded" },
      ],
    },
  });
  assert.equal(tasks.length, 4);
  assert.deepEqual(
    members.map((m) => m.status),
    ["running", "waiting", "idle"],
  );
  assert.equal(members[1].task.waitingReason, "input");
  assert.equal(members[2].own.length, 0);
});
