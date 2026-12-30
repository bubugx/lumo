import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TaskInboxItem, TaskInboxPage } from "@lumo/protocol/task-inbox";
import { taskInboxNeedsAttention } from "../src/lib/task-inbox-attention";

const fixture = vi.hoisted(() => ({
  call: vi.fn(),
  syncHostEvents: vi.fn(async () => {}),
  syncHostProjection: vi.fn(async () => {}),
  syncTaskConfiguration: vi.fn<() => Promise<void> | undefined>(),
  listeners: new Map<string, (event: { payload: any }) => void>(),
}));
vi.mock("../src/lib/bridge", () => ({ desktop: true, call: fixture.call }));
vi.mock("../src/lib/store", () => ({
  useHub: {},
  syncHostEvents: fixture.syncHostEvents,
  syncHostProjection: fixture.syncHostProjection,
  syncTaskConfiguration: fixture.syncTaskConfiguration,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: any }) => void) => {
    fixture.listeners.set(name, handler);
    return () => fixture.listeners.delete(name);
  }),
}));

const page = (status = "completed", runId = "original"): TaskInboxPage => ({
  items: [
    {
      id: "task",
      state: "started",
      sessionId: "conversation",
      revision: 3,
      runId,
      executionStatus: status,
      stage: status === "completed" ? "review" : "running",
    } as TaskInboxItem,
  ],
  total: 1,
  counts: { pending: 0, started: 1, dismissed: 0 },
});
const deliver = (channel: string, payload: unknown) =>
  fixture.listeners.get(channel)?.({ payload });
const agentEvent = (kind: string) => ({
  sequence: 10,
  event: { sessionId: "conversation", runId: "continued", kind, data: {} },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  fixture.listeners.clear();
  fixture.call.mockReset().mockResolvedValue(page());
  fixture.syncHostEvents.mockClear();
  fixture.syncHostProjection.mockClear();
  fixture.syncTaskConfiguration.mockReset();
});
afterEach(() => vi.useRealTimers());

test.each([
  ["task-inbox-session-changed", "conversation"],
  ["task-inbox-item-changed", "task"],
  ["host-record", { kind: "queue.enqueued", sessionId: "conversation" }],
  ["host-record", { kind: "queue.turn", sessionId: "conversation" }],
  ["host-record", { kind: "queue.finished", sessionId: "conversation" }],
  ...["approval", "approval_resolved", "done"].map(
    (kind) => ["host-event", agentEvent(kind)] as const,
  ),
] as const)("refreshes only the affected task immediately on %s %j", async (channel, payload) => {
  const { initTaskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  await initTaskInbox();
  expect(taskInboxNeedsAttention(useTaskInbox.getState().page.items[0])).toBe(true);
  fixture.call.mockClear().mockResolvedValue(page("running", "continued").items[0]);
  deliver(channel, payload);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.call).toHaveBeenCalledOnce();
  expect(fixture.call).toHaveBeenCalledWith("task_inbox_get", { id: "task", compact: true });
  const [task] = useTaskInbox.getState().page.items;
  expect(task).toMatchObject({
    runId: "continued",
    stage: "running",
  });
  expect(taskInboxNeedsAttention(task)).toBe(false);
});

test("coalesces lifecycle notifications without querying on streamed text and tool output", async () => {
  const { initTaskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  await initTaskInbox();
  const initial = useTaskInbox.getState().page;
  fixture.call.mockClear().mockResolvedValue(initial.items[0]);
  for (let index = 0; index < 50; index++)
    for (const kind of ["text", "thought", "tool", "usage", "health", "status"])
      deliver("host-event", agentEvent(kind));
  deliver("host-record", { kind: "queue.turn", sessionId: "untracked" });
  deliver("host-record", { kind: "message.updated", sessionId: "conversation" });
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.call).not.toHaveBeenCalled();
  deliver("host-record", { kind: "queue.turn", sessionId: "conversation" });
  deliver("host-record", { kind: "queue.enqueued", sessionId: "conversation" });
  deliver("host-event", agentEvent("approval"));
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.call).toHaveBeenCalledOnce();
  expect(useTaskInbox.getState().page).toBe(initial);
});

test("shows a background role match without changing the active run or task revision", async () => {
  const { initTaskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  const initial = page("running");
  fixture.call.mockResolvedValueOnce(initial);
  await initTaskInbox();
  const item = initial.items[0];
  const role = { id: "reviewer", name: "Reviewer", version: 1, reason: "Review the result" };
  fixture.call.mockClear().mockResolvedValue({
    ...item,
    management: { attempt: 1, rulesSnapshot: "", nextRole: role },
  });
  deliver("task-inbox-item-changed", item.id);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.call).toHaveBeenCalledOnce();
  expect(useTaskInbox.getState().page.items[0]).toMatchObject({
    revision: item.revision,
    runId: item.runId,
    stage: "running",
    management: { nextRole: role },
  });
});

test("refreshes checkpoint and notification metadata for one task at the same revision", async () => {
  const { initTaskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  await initTaskInbox();
  const [task] = useTaskInbox.getState().page.items;
  const management = {
    attempt: 1,
    rulesSnapshot: "",
    checkpointRun: task.runId,
    notificationError: "通知未确认",
  };
  fixture.call.mockClear().mockResolvedValue({ ...task, management });
  deliver("task-inbox-item-changed", task.id);
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.call.mock.calls).toEqual([["task_inbox_get", { id: task.id, compact: true }]]);
  expect(useTaskInbox.getState().page.items[0].management).toEqual(management);
});

test("reads again when a run completes during an outstanding task refresh", async () => {
  const { initTaskInbox, refreshTaskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  await initTaskInbox();
  let finish!: (value: TaskInboxPage) => void;
  fixture.call
    .mockClear()
    .mockImplementationOnce(() => new Promise<TaskInboxPage>((resolve) => (finish = resolve)))
    .mockResolvedValue(page("completed", "continued").items[0]);
  const active = refreshTaskInbox();
  await Promise.resolve();
  deliver("host-event", agentEvent("done"));
  finish(page("running", "continued"));
  await active;
  expect(fixture.call.mock.calls.map(([method]) => method)).toEqual([
    "task_inbox_list",
    "task_inbox_get",
  ]);
  expect(useTaskInbox.getState().page.items[0]).toMatchObject({
    runId: "continued",
    stage: "review",
  });
});

test("patches local task edits from the mutation response and fences stale list reads", async () => {
  const { refreshTaskInbox, taskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  const original = page();
  const changed = { ...original.items[0], title: "更新后的任务", revision: 4 };
  const updated = { ...original, items: [changed] };
  useTaskInbox.setState({ page: original });
  let finish!: (value: TaskInboxPage) => void;
  fixture.call.mockImplementation((method: string) =>
    method === "task_inbox_update" ? Promise.resolve(changed) : Promise.resolve(updated),
  );
  fixture.call.mockImplementationOnce(
    () =>
      new Promise<TaskInboxPage>((resolve) => {
        finish = resolve;
      }),
  );
  const olderRead = refreshTaskInbox();
  await Promise.resolve();
  await expect(taskInbox.update(original.items[0], "edit")).resolves.toBe(changed);
  expect(useTaskInbox.getState().page.items[0]).toBe(changed);
  expect(fixture.call.mock.calls.map(([method]) => method)).toEqual([
    "task_inbox_list",
    "task_inbox_update",
  ]);
  finish(original);
  await olderRead;
  expect(useTaskInbox.getState().page.items[0]).toEqual(changed);
});

test("updates attention from committed review and rework receipts while event replay is pending", async () => {
  const { taskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  const original = page();
  const review = original.items[0];
  useTaskInbox.setState({ page: original });
  const approved = { ...review, stage: "done", revision: 4 } as TaskInboxItem;
  fixture.call.mockResolvedValueOnce(approved);
  await taskInbox.action(review, { action: "accept", commandId: "accept" });
  expect(taskInboxNeedsAttention(useTaskInbox.getState().page.items[0])).toBe(false);

  let synchronized!: () => void;
  fixture.syncHostEvents.mockImplementationOnce(
    () => new Promise<void>((done) => (synchronized = done)),
  );
  const queued = { ...review, ...page("queued", "continued").items[0], revision: 5 };
  useTaskInbox.setState({ page: original });
  fixture.call.mockClear().mockResolvedValueOnce(queued);
  await expect(taskInbox.action(review, { action: "rework", commandId: "rework" })).resolves.toBe(
    queued,
  );
  expect(useTaskInbox.getState().page.items[0]).toBe(queued);
  expect(taskInboxNeedsAttention(queued)).toBe(false);
  expect(fixture.call).toHaveBeenCalledOnce();
  synchronized();
  expect(fixture.syncHostProjection).not.toHaveBeenCalled();
});

test("starts from the committed receipt while conversation replay is still pending", async () => {
  const { taskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  const queued = page("queued", "next").items[0];
  const pending = {
    ...queued,
    state: "pending",
    stage: "ready",
    revision: 2,
    sessionId: undefined,
  } as const;
  useTaskInbox.setState({
    page: { items: [pending], total: 1, counts: { pending: 1, started: 0, dismissed: 0 } },
  });
  let finish!: () => void;
  fixture.syncHostEvents.mockImplementationOnce(() => new Promise<void>((done) => (finish = done)));
  fixture.call.mockClear().mockResolvedValueOnce(queued);
  await expect(taskInbox.start(pending, pending)).resolves.toBe(queued);
  expect(fixture.call.mock.calls.map(([method]) => method)).toEqual(["task_inbox_start"]);
  expect(useTaskInbox.getState().page).toMatchObject({
    items: [queued],
    counts: { pending: 0, started: 1 },
  });
  expect(fixture.syncHostProjection).not.toHaveBeenCalled();
  finish();
});

test("persists pending executor configuration before requesting a start", async () => {
  const { taskInbox } = await import("../src/lib/task-inbox");
  const item = page("queued").items[0];
  let save!: () => void;
  fixture.syncTaskConfiguration.mockImplementationOnce(
    () => new Promise<void>((resolve) => (save = resolve)),
  );
  fixture.call.mockClear().mockResolvedValueOnce(item);
  const start = taskInbox.start(item, item);
  expect(fixture.call).not.toHaveBeenCalled();
  save();
  await expect(start).resolves.toBe(item);
  expect(fixture.call.mock.calls.map(([method]) => method)).toEqual(["task_inbox_start"]);
});

test("an automatic start updates cached task counts without reloading the board", async () => {
  const { initTaskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  const queued = page("queued", "next").items[0];
  const pending = {
    ...queued,
    state: "pending",
    stage: "ready",
    revision: 2,
    sessionId: undefined,
  } as const;
  fixture.call.mockResolvedValueOnce({
    items: [pending],
    total: 1,
    counts: { pending: 1, started: 0, dismissed: 0 },
  });
  await initTaskInbox();
  fixture.call.mockClear().mockResolvedValueOnce(queued);
  deliver("task-inbox-item-changed", "task");
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.call.mock.calls).toEqual([["task_inbox_get", { id: "task", compact: true }]]);
  expect(useTaskInbox.getState().page).toMatchObject({
    items: [queued],
    counts: { pending: 0, started: 1 },
  });
});

test("acknowledges committed task deletion without waiting for a workspace save or list reload", async () => {
  const { taskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  const original = page();
  useTaskInbox.setState({ page: original });
  fixture.call.mockResolvedValueOnce(original.items[0]);

  await taskInbox.action(original.items[0], { action: "delete", commandId: "delete-receipt" });

  expect(fixture.call).toHaveBeenCalledOnce();
  expect(fixture.syncHostEvents).toHaveBeenCalledOnce();
  expect(fixture.syncHostProjection).not.toHaveBeenCalled();
  expect(useTaskInbox.getState().page).toMatchObject({
    items: [],
    total: 0,
    counts: { started: 0 },
  });
});
