import { test } from "node:test";
import assert from "node:assert/strict";
import { canOfferRecovery, consoleView, workspaceView, taskPresentation } from "../src/model.ts";
test("console distinguishes upstream failure, task wait and verified acceptance", () => {
  const snapshot = {
    roles: [],
    messages: [
      {
        taskId: "plan",
        health: { state: "retrying", detail: "HTTP 502" },
        configuration: { model: "configured", reasoningEffort: "medium" },
      },
      { taskId: "build", text: "真实文件未通过" },
    ],
    run: {
      status: "active",
      tasks: [
        { id: "plan", status: "running", roleId: "lead" },
        { id: "build", status: "error", roleId: "dev" },
        { id: "later", status: "pending", dependsOn: ["build"] },
      ],
      requirements: [{ id: "r", description: "完整交付", taskIds: ["build"] }],
      review: { checks: [{ requirementId: "r", passed: false, evidence: "缺少测试" }] },
    },
  };
  const view = consoleView(snapshot, 1000);
  assert.equal(view.alerts.length, 2);
  assert.equal(view.alerts[0].detail, "HTTP 502");
  assert.equal(view.alerts[1].detail, "真实文件未通过");
  assert.equal(view.summary.completed, 0);
  assert.equal(view.checks[0].passed, false);
  assert.equal(view.latest.get("plan").configuration.reasoningEffort, "medium");
  assert.equal(consoleView(null).tasks.length, 0);
});

test("a late message from a past attempt cannot replace live role health or trigger an alert", () => {
  const current = { taskId: "build", attemptId: "new", text: "Running" };
  const previous = {
    taskId: "build",
    attemptId: "old",
    health: { state: "retrying", detail: "HTTP 502" },
  };
  const view = workspaceView({
    messages: [current, previous],
    run: { tasks: [{ id: "build", roleId: "dev", status: "running", attemptId: "new" }] },
    attempts: [
      { id: "new", taskId: "build" },
      { id: "old", taskId: "build" },
    ],
  });
  assert.equal(view.taskById.get("build").message, current);
  assert.deepEqual(view.alerts, []);
  assert.equal(view.latest.get("build"), current);
  assert.deepEqual(view.messages, [current, previous]);
});

test("workspace groups actual task locations and preserves uncertain remote execution", () => {
  const snapshot = {
    roles: [{ id: "dev", name: "工程师" }],
    devices: [{ id: "linux", name: "Linux", status: "offline" }],
    messages: [],
    run: {
      status: "active",
      tasks: [
        { id: "local", roleId: "dev", status: "running", phase: "work" },
        { id: "remote", roleId: "dev", status: "running", phase: "work", attemptId: "new" },
      ],
    },
    attempts: [
      { id: "old", taskId: "remote", deviceId: "linux", status: "stopped" },
      {
        id: "new",
        taskId: "remote",
        deviceId: "linux",
        acceptanceStatus: "uncertain",
        status: "running",
      },
    ],
    capabilities: { actions: ["focus", "reconcile"] },
  };
  const view = workspaceView(snapshot);
  assert.deepEqual(
    view.deviceGroups.map((device) => [device.id, device.tasks.map((task) => task.id)]),
    [
      ["linux", ["remote"]],
      ["local", ["local"]],
    ],
  );
  assert.equal(view.taskById.get("remote").attempt.id, "new");
  assert.equal(view.taskById.get("remote").attempts.length, 2);
  assert.equal(view.taskById.get("remote").label, "待核对");
  assert.equal(view.taskById.get("remote").deviceName, "Linux");
  assert.equal(view.roleGroups.length, 1);
  assert.equal(view.capabilities.has("supplement"), false);
  assert.equal(view.exactExecutionNavigation, false);
});

test("only actionable current requests count as needing the user", () => {
  const snapshot = {
    roles: [{ id: "dev", name: "工程师" }],
    devices: [{ id: "linux", name: "Linux", status: "offline" }],
    messages: [{ id: "message", taskId: "cli", attemptId: "attempt", status: "approval" }],
    attempts: [{ id: "attempt", taskId: "cli", deviceId: "linux", roleId: "dev" }],
    run: {
      tasks: [
        { id: "cli", roleId: "dev", title: "核对参数", status: "running", attemptId: "attempt" },
        { id: "later", roleId: "dev", title: "交付", status: "pending", dependsOn: ["cli"] },
      ],
    },
    actionRequests: [
      {
        id: "permission",
        kind: "permission",
        taskId: "cli",
        attemptId: "attempt",
        status: "pending",
      },
      { id: "question", kind: "question", status: "pending", roleName: "协调者" },
      { id: "confirmation", kind: "confirmation", status: "pending" },
      { id: "resolved", kind: "approval", status: "resolved" },
      { id: "reconcile", kind: "reconcile", status: "pending", taskId: "cli" },
      { id: "waiting", kind: "waiting", status: "pending", taskId: "later" },
    ],
    capabilities: { exactExecutionNavigation: true },
  };
  const view = workspaceView(snapshot);
  assert.deepEqual(
    view.requests.map((item) => item.id),
    ["permission", "question", "confirmation"],
  );
  assert.deepEqual(
    view.recoveryRequests.map((item) => item.id),
    ["reconcile"],
  );
  assert.equal(view.exactExecutionNavigation, true);
  assert.equal(view.taskById.get("cli").label, "等待授权");
  const [permission, question] = view.requests;
  assert.equal(permission.attemptId, "attempt");
  assert.equal(permission.taskTitle, "核对参数");
  assert.equal(permission.roleName, "工程师");
  assert.equal(permission.deviceName, "Linux");
  assert.equal(question.roleName, "协调者");
  assert.equal(workspaceView({ ...snapshot, actionRequests: [] }).requests.length, 0);
  assert.equal(
    workspaceView({ ...snapshot, actionRequests: undefined }).requests[0].attemptId,
    "attempt",
  );
  const staleMessage = workspaceView({
    ...snapshot,
    messages: [{ id: "old", taskId: "cli", attemptId: "older-attempt", status: "approval" }],
    actionRequests: undefined,
  });
  assert.equal(staleMessage.requests.length, 0);
  assert.equal(staleMessage.taskById.get("cli").state, "running");
});

test("stop receipts and scheduling pause cannot turn in-flight execution into stopped", () => {
  assert.equal(
    taskPresentation({ status: "running", attempt: { stopStatus: "requested" } }).label,
    "正在请求停止",
  );
  assert.equal(
    taskPresentation({ status: "running", attempt: { stopStatus: "uncertain" } }).label,
    "停止待核对",
  );
  assert.equal(
    taskPresentation({ status: "running", attempt: { status: "stopped" } }).label,
    "已停止",
  );
  assert.equal(taskPresentation({ status: "running" }, { status: "paused" }).label, "执行中");
  assert.equal(taskPresentation({ status: "pending" }, { status: "paused" }).label, "调度已暂停");
});

test("remote recovery is offered only for latest failed or uncertain execution", () => {
  const remote = { deviceId: "linux", state: "error", status: "error" };
  assert.equal(canOfferRecovery(remote, { deviceId: "linux", status: "error" }), true);
  assert.equal(canOfferRecovery(remote, { deviceId: "linux", status: "error" }, true), false);
  assert.equal(
    canOfferRecovery({ ...remote, deviceId: "local" }, { deviceId: "local", status: "error" }),
    false,
  );
  assert.equal(
    canOfferRecovery(
      { ...remote, state: "completed", status: "completed", device: { status: "offline" } },
      { deviceId: "linux", status: "completed" },
    ),
    false,
  );
  assert.equal(
    canOfferRecovery(
      { deviceId: "linux", state: "cancelled", status: "cancelled" },
      { deviceId: "linux", stopStatus: "confirmed" },
    ),
    true,
  );
});

test("legacy handoff does not invent consumption or a delivery version", () => {
  const view = workspaceView({
    roles: [],
    messages: [{ taskId: "a", text: "阶段记录" }],
    run: {
      tasks: [
        { id: "a", roleId: "writer", status: "running" },
        { id: "b", roleId: "reviewer", status: "pending", handoffFrom: ["a"] },
      ],
    },
  });
  assert.equal(view.handoffs.length, 1);
  assert.equal(view.handoffs[0].summary, "阶段记录");
  assert.equal(view.handoffs[0].partial, true);
  assert.equal(view.handoffs[0].consumedByTaskIds, undefined);
  assert.equal(view.handoffs[0].artifactVersion, undefined);
  assert.equal(view.capabilities.size, 0);
});

test("one card per role keeps opposite directions and attributes only owned deliveries", async () => {
  const { roleNetwork } = await import("../src/role-network.ts");
  const tasks = [
    { id: "plan", roleId: "lead", phase: "plan", status: "completed" },
    { id: "draft", roleId: "writer", phase: "work", status: "completed", handoffFrom: ["plan"] },
    {
      id: "revise",
      roleId: "writer",
      phase: "work",
      status: "running",
      handoffFrom: ["plan"],
      dependsOn: ["draft", "plan"],
    },
    { id: "review", roleId: "lead", phase: "review", status: "pending", handoffFrom: ["draft"] },
    { id: "old", roleId: "lead", phase: "work", status: "superseded" },
  ];
  const view = {
    roles: [{ id: "lead" }, { id: "writer" }, { id: "waiting" }],
    run: {
      coordinatorId: "lead",
      artifacts: [{ path: "draft.md", taskId: "draft" }, { path: "unattributed.md" }],
      tasks,
    },
    resources: [{ key: "owned", createdByRoleId: "writer" }, { key: "shared" }],
    messages: [{ taskId: "revise", health: { state: "retrying" } }],
  };
  const graph = roleNetwork(view, consoleView(view));
  assert.equal(graph.nodes.length, 3);
  assert.deepEqual(
    graph.roles.get("lead").tasks.map((task) => task.id),
    ["plan", "review", "old"],
  );
  assert.equal(graph.roles.get("lead").total, 2);
  assert.equal(graph.roles.get("waiting").total, 0);
  assert.deepEqual(
    graph.roles.get("writer").artifacts.map((item) => item.path),
    ["draft.md"],
  );
  assert.deepEqual(
    graph.roles.get("writer").resources.map((item) => item.key),
    ["owned"],
  );
  assert.equal(graph.edges.length, 2);
  const outgoing = graph.edges.find((edge) => edge.from === "lead");
  const incoming = graph.edges.find((edge) => edge.to === "lead");
  assert.equal(outgoing.kind, "assignment");
  assert.equal(outgoing.taskIds.size, 2);
  assert.equal(outgoing.flowing, false);
  assert.equal(incoming.kind, "handoff");
  assert.notEqual(outgoing.path, incoming.path);
  const revised = roleNetwork({ ...view, messages: [] }, consoleView({ ...view, messages: [] }));
  assert.equal(revised.edges.find((edge) => edge.from === "lead").flowing, true);
  assert.deepEqual(
    revised.nodes.map(({ x, y }) => [x, y]),
    graph.nodes.map(({ x, y }) => [x, y]),
  );
});
