import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TaskInboxItem, TaskInboxPage } from "@lumo/protocol/task-inbox";

const fixture = vi.hoisted(() => ({
  call: vi.fn(),
  listeners: new Map<string, (event: { payload: any }) => void>(),
}));
vi.mock("../src/lib/bridge", () => ({ desktop: true, call: fixture.call }));
vi.mock("../src/lib/store", () => ({ useHub: {}, syncHostProjection: vi.fn() }));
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
});
afterEach(() => vi.useRealTimers());

test.each(["ready", "status", "approval", "approval_resolved", "done"])(
  "refreshes task receipts on live agent %s from an ordinary conversation",
  async (kind) => {
    const { initTaskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
    await initTaskInbox();
    fixture.call.mockClear().mockResolvedValue(page("running", "continued"));
    deliver("host-event", agentEvent(kind));
    await vi.advanceTimersByTimeAsync(350);
    expect(fixture.call).toHaveBeenCalledOnce();
    expect(useTaskInbox.getState().page.items[0]).toMatchObject({
      runId: "continued",
      stage: "running",
    });
  },
);

test("coalesces lifecycle notifications without querying on streamed text and tool output", async () => {
  const { initTaskInbox } = await import("../src/lib/task-inbox");
  await initTaskInbox();
  fixture.call.mockClear();
  for (let index = 0; index < 50; index++)
    for (const kind of ["text", "thinking", "tool", "usage", "health"])
      deliver("host-event", agentEvent(kind));
  await vi.advanceTimersByTimeAsync(1000);
  expect(fixture.call).not.toHaveBeenCalled();
  deliver("host-record", { kind: "queue.turn", sessionId: "conversation" });
  deliver("host-event", agentEvent("ready"));
  deliver("host-event", agentEvent("approval"));
  await vi.advanceTimersByTimeAsync(350);
  expect(fixture.call).toHaveBeenCalledOnce();
});

test("reads again when a run completes during an outstanding task refresh", async () => {
  const { initTaskInbox, refreshTaskInbox, useTaskInbox } = await import("../src/lib/task-inbox");
  await initTaskInbox();
  let finish!: (value: TaskInboxPage) => void;
  fixture.call
    .mockClear()
    .mockImplementationOnce(() => new Promise<TaskInboxPage>((resolve) => (finish = resolve)))
    .mockResolvedValue(page("completed", "continued"));
  const active = refreshTaskInbox();
  deliver("host-event", agentEvent("done"));
  await vi.advanceTimersByTimeAsync(350);
  finish(page("running", "continued"));
  await active;
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.call).toHaveBeenCalledTimes(2);
  expect(useTaskInbox.getState().page.items[0]).toMatchObject({
    runId: "continued",
    stage: "review",
  });
});
