import { test } from "node:test";
import assert from "node:assert/strict";
import { timelineFor, stateAt, framesFor, pipelineFor } from "../src/model.ts";
const data = {
  session: { id: "s" },
  roles: [
    { id: "a", name: "产品" },
    { id: "b", name: "产品经理" },
  ],
  activities: [],
  run: {
    id: "r",
    tasks: [
      {
        id: "t",
        roleId: "a",
        status: "completed",
        title: "最终改名",
        instruction: "未来任务说明",
        dependsOn: [],
      },
    ],
    timeline: [
      { id: "1", taskId: "t", roleId: "a", status: "running", title: "最初工作", at: 10 },
      { id: "2", taskId: "t", roleId: "a", status: "completed", title: "完成工作", at: 30 },
    ],
  },
  messages: [
    {
      id: "m",
      roleId: "a",
      name: "产品",
      time: 12,
      finishedAt: 25,
      text: "请 @产品经理：检查",
      taskId: "t",
      tools: [{ name: "private" }],
    },
  ],
};
type TimelineEvent = Omit<(typeof data.run.timeline)[number], "title"> & {
  title?: string;
  phase?: string;
};
type TestFixture = Omit<typeof data, "run"> & {
  run: Omit<typeof data.run, "timeline"> & {
    timeline: TimelineEvent[];
    selectionMode?: string;
    coordinatorId?: string;
    planning?: { brief: string; reason: string };
  };
};
const cloneFixture = (): TestFixture => structuredClone(data);

test("Chinese mentions respect full role names and punctuation", () => {
  const e = timelineFor(data).find((e) => e.kind === "mention");
  assert.deepEqual(e.to, ["b"]);
  assert.equal(e.at, 25);
});
test("replay does not leak future instruction, output, tools, or task title", () => {
  const e = timelineFor(data),
    v = stateAt(data, e, 0);
  assert.equal(v.run.tasks[0].title, "最初工作");
  assert.equal(v.run.tasks[0].instruction, undefined);
  assert.equal(v.messages.length, 0);
  const middle = stateAt(
    data,
    [...e, { id: "mid", at: 20, kind: "other" }].sort((a, b) => a.at - b.at),
    1,
  );
  assert.equal(middle.messages[0].text, "此时输出尚未完成");
  assert.deepEqual(middle.messages[0].tools, []);
});
test("final historical frame includes only completed output; live mode preserved", () => {
  const e = timelineFor(data);
  assert.equal(stateAt(data, e, e.length - 1).messages[0].text, data.messages[0].text);
  assert.equal(stateAt(data, e, null).historical, false);
});
test("old session reconstruction sorts boundaries chronologically", () => {
  const d = cloneFixture();
  d.run.timeline = [];
  assert.deepEqual(
    framesFor(d).map((e) => e.at),
    [12, 25],
  );
});
test("same millisecond transitions retain host order", () => {
  const d = cloneFixture();
  d.run.timeline = [
    { id: "z", taskId: "t", roleId: "a", status: "running", at: 10 },
    { id: "a", taskId: "t", roleId: "a", status: "completed", at: 10 },
  ];
  d.messages = [];
  const e = timelineFor(d);
  assert.equal(stateAt(d, e, 1).run.tasks[0].status, "completed");
});
test("automatic role replay shows participants only after their first actual assignment", () => {
  const d = cloneFixture();
  d.run.selectionMode = "auto";
  d.messages = [];
  d.roles.push({ id: "unused", name: "未调用角色" });
  d.run.timeline.push({
    id: "3",
    taskId: "later",
    roleId: "b",
    status: "running",
    title: "后续复核",
    at: 40,
  });
  const events = timelineFor(d);
  assert.deepEqual(
    stateAt(d, events, 0).roles.map((r) => r.id),
    ["a"],
  );
  assert.deepEqual(
    stateAt(d, events, events.length - 1).roles.map((r) => r.id),
    ["a", "b"],
  );
  assert.equal(
    stateAt(d, events, 0).run.tasks.some((t) => t.roleId === "b"),
    false,
  );
});
test("pipeline follows real task states including return to execution and discards superseded work", () => {
  const view = {
    run: {
      tasks: [
        { phase: "plan", status: "completed" },
        { phase: "work", status: "completed" },
        { phase: "work", status: "running" },
        { phase: "work", status: "superseded" },
        { phase: "coordinate", status: "completed" },
        { phase: "review", status: "completed" },
      ],
    },
  };
  const stages = pipelineFor(view);
  assert.equal(stages.find((s) => s.phase === "work").status, "running");
  assert.equal(stages.find((s) => s.phase === "work").total, 2);
  assert.equal(stages.find((s) => s.phase === "deliver").status, "idle");
});
test("historical office never shows the final global brief or a future manager", () => {
  const d = cloneFixture();
  d.run.selectionMode = "auto";
  d.run.coordinatorId = "b";
  d.run.planning = { brief: "未来整合决策", reason: "未来选人" };
  d.run.timeline[0].phase = "plan";
  const view = stateAt(d, timelineFor(d), 0);
  assert.equal(view.run.coordinatorId, "a");
  assert.equal(view.run.planning, undefined);
  d.run.timeline = [];
  d.messages = [];
  const empty = stateAt(d, [], 0);
  assert.deepEqual(empty.roles, []);
  assert.equal(empty.run.planning, undefined);
});
