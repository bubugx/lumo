import { test } from "node:test";
import assert from "node:assert/strict";
import { taskGraph, timingFor, pipelineSummary, durationLabel } from "../src/pipeline.ts";
import { stateAt, timelineFor } from "../src/model.ts";
const task = (id, deps = [], handoff = []) => ({
  id,
  title: id,
  roleId: id,
  status: "pending",
  phase: "work",
  dependsOn: deps,
  handoffFrom: handoff,
});
test("task pipeline draws actual forks and joins and preserves dependency edges", () => {
  const view = {
    run: {
      tasks: [
        task("lead"),
        task("build", ["lead"]),
        task("design", ["lead"]),
        task("qa", ["build", "design"], ["lead"]),
        task("deliver", ["qa"]),
      ],
    },
  };
  const graph = taskGraph(view),
    nodes = new Map(graph.nodes.map((t) => [t.id, t]));
  assert.equal(nodes.get("build").x, nodes.get("design").x);
  assert.notEqual(nodes.get("build").y, nodes.get("design").y);
  assert(nodes.get("qa").x > nodes.get("build").x);
  assert(nodes.get("deliver").x > nodes.get("qa").x);
  assert.deepEqual(
    graph.edges.map((e) => [e.from, e.to]),
    [
      ["lead", "build"],
      ["lead", "design"],
      ["build", "qa"],
      ["design", "qa"],
      ["qa", "deliver"],
    ],
  );
  assert(graph.edges.every((e) => e.path.startsWith("M ") && e.path.includes(" V ")));
});
test("handoffs connect orchestration without converting them to scheduling dependencies", () => {
  const graph = taskGraph({
    run: {
      tasks: [
        task("plan"),
        task("work", [], ["plan"]),
        task("coordinate", [], ["plan", "work"]),
        task("review", [], ["work", "coordinate"]),
      ],
    },
  });
  assert.deepEqual(
    graph.edges.map((e) => [e.from, e.to, e.kind]),
    [
      ["plan", "work", "handoff"],
      ["work", "coordinate", "handoff"],
      ["coordinate", "review", "handoff"],
    ],
  );
});
test("cycles and missing legacy references cannot hang the layout", () => {
  const graph = taskGraph({ run: { tasks: [task("a", ["b"]), task("b", ["a", "removed"])] } });
  assert.equal(graph.cyclic, true);
  assert.equal(graph.nodes.length, 2);
  assert.equal(graph.edges.length, 0);
});
test("dependencies spanning stages bypass the intervening nodes and omitted relations are explicit", () => {
  const graph = taskGraph({
    run: {
      tasks: [
        task("a"),
        task("b", ["a"]),
        { ...task("c", ["a", "b", "removed"]), dependencyCount: 5, handoffCount: 1 },
      ],
    },
  });
  assert.equal(graph.edges.length, 3);
  assert.equal(graph.missing, 4);
  const shortcut = graph.edges.find((e) => e.from === "a" && e.to === "c"),
    numbers = shortcut.path.match(/[\d.]+/g).map(Number),
    minY = Math.min(...graph.nodes.map((n) => n.y));
  assert(numbers[3] < minY, "the bypass runs above every task card");
  assert.equal(graph.nodes.find((n) => n.id === "c").rank, 2);
});
test("timing adds execution attempts and excludes paused time and repeated metadata frames", () => {
  const view = {
    run: { tasks: [{ ...task("a"), status: "completed" }] },
    frames: [
      ["pending", 1],
      ["running", 10],
      ["running", 15],
      ["pending", 20],
      ["running", 50],
      ["completed", 80],
      ["completed", 90],
    ].map(([status, at]) => ({ taskId: "a", status, at })),
    messages: [],
  };
  const time = timingFor(view, 100).get("a");
  assert.equal(time.startedAt, 10);
  assert.equal(time.endedAt, 80);
  assert.equal(time.elapsedMs, 40);
  assert.equal(time.attempts, 2);
  assert.equal(
    pipelineSummary(
      { ...view, run: { ...view.run, status: "complete" } },
      new Map([["a", time]]),
      100,
    ).elapsedMs,
    70,
  );
});
test("live timing advances while waiting work and unknown timings stay explicit", () => {
  const view = {
    run: { tasks: [{ ...task("a"), status: "running" }, task("b"), task("old")] },
    frames: [
      { taskId: "a", status: "running", at: 1000 },
      { taskId: "b", status: "pending", at: 2000 },
    ],
    messages: [],
  };
  const times = timingFor(view, 5000);
  assert.equal(times.get("a").elapsedMs, 4000);
  assert.equal(times.get("b").waitMs, 3000);
  assert.equal(times.get("old").elapsedMs, undefined);
  assert.equal(durationLabel(undefined), "—");
  assert.equal(timingFor(view, 6000).get("a").elapsedMs, 5000);
});
test("replay uses only the elapsed time and tasks known at that event", () => {
  const data = {
    roles: [{ id: "a" }],
    activities: [],
    messages: [],
    run: {
      id: "r",
      selectionMode: "auto",
      tasks: [task("a"), task("future")],
      timeline: [
        {
          id: "1",
          taskId: "a",
          roleId: "a",
          title: "a",
          phase: "work",
          status: "running",
          at: 1000,
        },
        {
          id: "2",
          taskId: "a",
          roleId: "a",
          title: "a",
          phase: "work",
          status: "completed",
          at: 5000,
        },
        {
          id: "3",
          taskId: "future",
          roleId: "a",
          title: "future",
          phase: "review",
          status: "running",
          at: 8000,
        },
      ],
    },
  };
  const view = stateAt(data, timelineFor(data), 0),
    times = timingFor(view, 999999);
  assert.equal(times.get("a").elapsedMs, 0);
  assert.equal(times.get("a").endedAt, undefined);
  assert.equal(taskGraph(view).nodes.length, 1);
  assert.equal(timingFor(stateAt(data, timelineFor(data), 1), 999999).get("a").elapsedMs, 4000);
});
test("old sessions use recorded message start and finish without invented timestamps", () => {
  const view = {
    run: { tasks: [{ ...task("a"), status: "completed" }] },
    messages: [{ taskId: "a", time: 1000, finishedAt: 4000 }],
  };
  const time = timingFor(view, 5000).get("a");
  assert.equal(time.elapsedMs, 3000);
  assert.equal(time.startedAt, 1000);
  assert.equal(time.endedAt, 4000);
  assert.equal(
    pipelineSummary(
      { run: { status: "complete", tasks: view.run.tasks } },
      new Map([["a", { startedAt: 1000 }]]),
      5000,
    ).elapsedMs,
    undefined,
    "a completed flow without a recorded end has no known duration",
  );
  assert.equal(
    pipelineSummary(
      { run: { status: "complete", tasks: [...view.run.tasks, task("b")] } },
      new Map([
        ["a", time],
        ["b", {}],
      ]),
      5000,
    ).elapsedMs,
    undefined,
    "a partial set of recorded endings cannot prove total flow duration",
  );
});
