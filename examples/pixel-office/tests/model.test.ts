import { test } from "node:test";
import assert from "node:assert/strict";
import { office } from "../src/model.ts";
test("no active team", () => assert.deepEqual(office(null), { tasks: [], members: [] }));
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
