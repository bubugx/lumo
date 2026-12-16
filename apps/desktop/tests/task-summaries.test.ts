import { beforeEach, expect, test, vi } from "vitest";
import type { TaskSummaryJob } from "@lumo/protocol/task-inbox";
import type { Session } from "../src/lib/types";

const fixture = vi.hoisted(() => ({
  call: vi.fn(),
  sync: vi.fn(),
  message: vi.fn(),
  listen: vi.fn(),
  state: { sessions: [] as Session[], agents: [{ id: "codex", name: "Codex" }] },
  handlers: new Map<string, (event: { payload: TaskSummaryJob }) => void>(),
  next: 0,
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: fixture.call,
  errorText: String,
  uid: () => `draft-${++fixture.next}`,
}));
vi.mock("../src/lib/store", () => ({
  useHub: { getState: () => fixture.state },
  syncHostProjection: fixture.sync,
}));
vi.mock("@lumo/ui", () => ({ message: fixture.message }));
vi.mock("@tauri-apps/api/event", () => ({ listen: fixture.listen }));
const source = (id = "source") =>
  ({ id, name: `会话 ${id}`, agentId: "codex", mode: "single" }) as Session;
const job = (id: string, patch: Partial<TaskSummaryJob> = {}): TaskSummaryJob => ({
  id,
  sessionId: "source",
  phase: "queued",
  revision: 1,
  startedAt: 1,
  updatedAt: 1,
  sourceName: "",
  agentName: "",
  ...patch,
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const deliver = (value: TaskSummaryJob) =>
  fixture.handlers.get("task-summary-update")!({ payload: value });
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fixture.next = 0;
  fixture.handlers.clear();
  fixture.state.sessions = [source(), source("second")];
  fixture.sync.mockResolvedValue(undefined);
  fixture.listen.mockImplementation(async (name, callback) => {
    fixture.handlers.set(name, callback);
    return () => fixture.handlers.delete(name);
  });
  fixture.call.mockImplementation(async (command, args) => {
    if (command === "task_inbox_summary_list") return [];
    if (command === "task_inbox_summary_start")
      return job(args.requestId, { sessionId: args.sessionId, messageId: args.messageId });
  });
});

test("closing the review dialog keeps the native generation running and reopening reuses the job", async () => {
  const api = await import("../src/lib/task-summaries");
  const id = api.startTaskSummary(source());
  await vi.waitFor(() =>
    expect(fixture.call).toHaveBeenCalledWith("task_inbox_summary_start", expect.anything()),
  );
  api.selectTaskSummary(undefined);
  expect(api.useTaskSummaries.getState()).toMatchObject({ selectedId: undefined, jobs: [{ id }] });
  expect(api.startTaskSummary(source())).toBe(id);
  expect(
    fixture.call.mock.calls.filter(([name]) => name === "task_inbox_summary_start"),
  ).toHaveLength(1);
  expect(
    fixture.call.mock.calls.some(([name]) => /cancel|dismiss|create|from_session/.test(name)),
  ).toBe(false);
});

test("a ready event arriving before the start reply survives the older response and remains editable", async () => {
  const start = deferred<TaskSummaryJob>();
  fixture.call.mockImplementation(async (command) =>
    command === "task_inbox_summary_list" ? [] : start.promise,
  );
  const api = await import("../src/lib/task-summaries");
  const id = api.startTaskSummary(source());
  await vi.waitFor(() =>
    expect(fixture.call).toHaveBeenCalledWith("task_inbox_summary_start", expect.anything()),
  );
  deliver(
    job(id, {
      phase: "ready",
      revision: 5,
      result: { title: "生成名称", instruction: "生成说明" },
    }),
  );
  api.editTaskSummary(id, { title: "审查后改名", linked: false });
  start.resolve(job(id));
  await vi.waitFor(() => expect(api.useTaskSummaries.getState().jobs[0].title).toBe("审查后改名"));
  deliver(
    job(id, {
      phase: "ready",
      revision: 6,
      result: { title: "生成名称", instruction: "生成说明" },
    }),
  );
  expect(api.useTaskSummaries.getState().jobs[0]).toMatchObject({
    phase: "ready",
    title: "审查后改名",
    linked: false,
  });
  expect(fixture.message).toHaveBeenCalledTimes(1);
});

test("different sources and selected messages keep separate results and source identity", async () => {
  const api = await import("../src/lib/task-summaries");
  const first = api.startTaskSummary(source(), "one");
  const second = api.startTaskSummary(source("second"), "two");
  await vi.waitFor(() =>
    expect(
      fixture.call.mock.calls.filter(([name]) => name === "task_inbox_summary_start"),
    ).toHaveLength(2),
  );
  deliver(
    job(second, {
      sessionId: "second",
      messageId: "two",
      phase: "ready",
      revision: 5,
      result: { title: "B", instruction: "B说明" },
    }),
  );
  deliver(
    job(first, {
      messageId: "one",
      phase: "ready",
      revision: 5,
      result: { title: "A", instruction: "A说明" },
    }),
  );
  expect(api.useTaskSummaries.getState().jobs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: first,
        sessionId: "source",
        title: "A",
        linked: false,
        sourceName: "会话 source",
      }),
      expect.objectContaining({
        id: second,
        sessionId: "second",
        title: "B",
        linked: false,
        sourceName: "会话 second",
      }),
    ]),
  );
});

test("stop before synchronization finishes prevents a native generation from starting", async () => {
  const sync = deferred<void>();
  fixture.sync.mockReturnValue(sync.promise);
  const api = await import("../src/lib/task-summaries");
  const id = api.startTaskSummary(source());
  await vi.waitFor(() => expect(fixture.sync).toHaveBeenCalled());
  await api.stopTaskSummary(id);
  sync.resolve();
  await Promise.resolve();
  expect(api.useTaskSummaries.getState().jobs[0].phase).toBe("cancelled");
  expect(fixture.call.mock.calls.some(([name]) => name === "task_inbox_summary_start")).toBe(false);
});

test("stop during native registration cancels the returned job and rejects late completion", async () => {
  const start = deferred<TaskSummaryJob>();
  fixture.call.mockImplementation(async (command) => {
    if (command === "task_inbox_summary_list") return [];
    if (command === "task_inbox_summary_start") return start.promise;
  });
  const api = await import("../src/lib/task-summaries");
  const id = api.startTaskSummary(source());
  await vi.waitFor(() =>
    expect(fixture.call).toHaveBeenCalledWith("task_inbox_summary_start", expect.anything()),
  );
  await api.stopTaskSummary(id);
  deliver(
    job(id, {
      phase: "ready",
      revision: 8,
      result: { title: "迟到结果", instruction: "不应显示" },
    }),
  );
  start.resolve(job(id));
  await vi.waitFor(() =>
    expect(
      fixture.call.mock.calls.filter(([name]) => name === "task_inbox_cancel_summary"),
    ).toHaveLength(2),
  );
  expect(api.useTaskSummaries.getState().jobs[0]).toMatchObject({ phase: "cancelled", title: "" });
  expect(fixture.message).not.toHaveBeenCalled();
});

test("dismissing during registration removes the native job even when it starts late", async () => {
  const start = deferred<TaskSummaryJob>();
  fixture.call.mockImplementation(async (command) =>
    command === "task_inbox_summary_list"
      ? []
      : command === "task_inbox_summary_start"
        ? start.promise
        : undefined,
  );
  const api = await import("../src/lib/task-summaries");
  const id = api.startTaskSummary(source());
  await vi.waitFor(() =>
    expect(fixture.call).toHaveBeenCalledWith("task_inbox_summary_start", expect.anything()),
  );
  await api.dismissTaskSummary(id);
  start.resolve(job(id));
  await vi.waitFor(() =>
    expect(
      fixture.call.mock.calls.filter(([name]) => name === "task_inbox_summary_dismiss"),
    ).toHaveLength(2),
  );
  deliver(job(id, { phase: "ready", revision: 5 }));
  expect(api.useTaskSummaries.getState().jobs).toEqual([]);
});

test("restores native background jobs after page reload and reminds once without selecting a dialog", async () => {
  fixture.call.mockResolvedValue([
    job("recovered", {
      phase: "ready",
      revision: 5,
      result: { title: "恢复草稿", instruction: "恢复说明" },
    }),
  ]);
  const api = await import("../src/lib/task-summaries");
  await api.initTaskSummaries();
  await api.refreshTaskSummaries();
  expect(api.useTaskSummaries.getState().selectedId).toBeUndefined();
  expect(api.useTaskSummaries.getState()).toMatchObject({
    jobs: [{ id: "recovered", title: "恢复草稿" }],
  });
  expect(fixture.message).toHaveBeenCalledTimes(1);
  expect(fixture.call.mock.calls.every(([name]) => name === "task_inbox_summary_list")).toBe(true);
});

test("a failed initial refresh can retry without adding another event subscription", async () => {
  fixture.call.mockRejectedValueOnce(Error("offline"));
  const api = await import("../src/lib/task-summaries");
  await expect(api.initTaskSummaries()).rejects.toThrow("offline");
  await api.initTaskSummaries();
  expect(fixture.listen).toHaveBeenCalledTimes(1);
});

test("a start failure keeps an editable recovery entry associated with the source", async () => {
  fixture.call.mockImplementation(async (command) => {
    if (command === "task_inbox_summary_list") return [];
    throw Error("Agent 配置已移除");
  });
  const api = await import("../src/lib/task-summaries");
  const id = api.startTaskSummary(source());
  await vi.waitFor(() => expect(api.useTaskSummaries.getState().jobs[0].phase).toBe("error"));
  api.editTaskSummary(id, { manual: true, title: "手动名称", instruction: "手动说明" });
  expect(api.useTaskSummaries.getState().jobs[0]).toMatchObject({
    sessionId: "source",
    manual: true,
    title: "手动名称",
    error: "Error: Agent 配置已移除",
  });
});
