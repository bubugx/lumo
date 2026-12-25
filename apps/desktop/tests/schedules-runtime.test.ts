import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledTask, Session } from "../src/lib/types";
// Delivery has separate transport/recovery tests. Keep schedule lifecycle failure
// injection independent from network side effects and asynchronous receipt saves.
vi.mock("../src/lib/schedule-notifications", () => ({
  flushScheduledNotifications: vi.fn(async () => {}),
}));
const fixture = vi.hoisted(() => ({
  state: {} as any,
  sequence: 0,
  receipt: null as any,
  executionViews: [] as any[],
  list: vi.fn(),
  seal: null as any,
  sync: undefined as (() => void) | undefined,
}));
vi.mock("../src/lib/store", () => ({
  useHub: { getState: () => fixture.state },
  syncHostProjection: async () => {
    fixture.sync?.();
  },
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: async (command: string) =>
    command === "host_execution_list"
      ? fixture.list()
      : command === "host_schedule_seal_unaccepted"
        ? fixture.seal
        : fixture.receipt,
  uid: () => `fixture-${++fixture.sequence}`,
  errorText: (e: unknown) => String(e instanceof Error ? e.message : e),
}));
import {
  deleteScheduledTask,
  isScheduledTaskBusy,
  nextOccurrence,
  reconcileScheduledRuns,
  refreshScheduledRuns,
  runDueSchedules,
  runScheduledTask,
  startScheduledTask,
  resolveUnacceptedScheduledRun,
  saveScheduledTask,
  scheduledRunState,
  scheduledRunResult,
  setScheduledTaskEnabled,
  clearScheduledRuns,
  cleanExpiredScheduledRuns,
} from "../src/lib/schedules";
const plan = (patch: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: "plan",
  name: "检查",
  prompt: "inspect",
  agentId: "codex",
  profileId: "",
  workspaceId: "",
  permissionMode: "ask",
  frequency: "once",
  time: "2020-01-01T09:00",
  intervalMinutes: 5,
  nextRun: 1,
  enabled: true,
  runs: [],
  ...patch,
});
const task = () => fixture.state.schedules[0] as ScheduledTask;
const session = () => fixture.state.sessions[0] as Session;
const patchSession = (patch: Partial<Session>) => {
  fixture.state.sessions[0] = { ...session(), ...patch };
};
const complete = () =>
  patchSession({
    status: "completed",
    messages: [
      {
        id: "reply",
        role: "assistant",
        name: "Agent",
        time: 1,
        blocks: [],
        runId: "native",
        status: "completed",
        finishedAt: 2,
      },
    ],
  });
beforeEach(() => {
  fixture.receipt = null;
  fixture.seal = null;
  fixture.sync = undefined;
  fixture.executionViews = [];
  fixture.list.mockReset().mockImplementation(() => fixture.executionViews);
  fixture.state = {
    schedules: [plan()],
    sessions: [],
    update: (data: any) => Object.assign(fixture.state, data),
    save: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn(),
    send: vi.fn().mockImplementation(async () => complete()),
  };
});
describe("schedule permission and trigger contract", () => {
  it("cleans only expired settled records while retaining busy and ambiguous dispatches", async () => {
    const now = 2_000_000_000_000;
    fixture.state.scheduleRunRetentionDays = 7;
    fixture.state.schedules = [
      plan({
        runs: [
          {
            id: "old",
            sessionId: "old-session",
            started: now - 10 * 86400000,
            status: "completed",
          },
          { id: "recent", sessionId: "recent-session", started: now - 86400000, status: "error" },
          {
            id: "unknown",
            sessionId: "unknown-session",
            started: now - 10 * 86400000,
            status: "thinking",
            dispatchState: "unknown",
          },
          {
            id: "active",
            sessionId: "active-session",
            started: now - 10 * 86400000,
            status: "thinking",
          },
        ],
      }),
    ];
    fixture.state.sessions = [
      { id: "active-session", scheduleId: "plan", messages: [], status: "thinking" },
    ];
    await cleanExpiredScheduledRuns(now);
    expect(task().runs.map((run) => run.id)).toEqual(["recent", "unknown", "active"]);
    await clearScheduledRuns("plan");
    expect(task().runs.map((run) => run.id)).toEqual(["unknown", "active"]);
    expect(fixture.state.sessions[0].id).toBe("active-session");
  });
  it("clears selected IDs or the eligible records after a boundary in history order", async () => {
    fixture.state.schedules = [
      plan({
        runs: [
          { id: "new", sessionId: "new-session", started: 10, status: "completed" },
          { id: "picked", sessionId: "picked-session", started: 9, status: "error" },
          { id: "boundary", sessionId: "boundary-session", started: 8, status: "completed" },
          { id: "same-time", sessionId: "same-time-session", started: 8, status: "cancelled" },
          { id: "approval", sessionId: "approval-session", started: 7, status: "approval" },
          {
            id: "unknown",
            sessionId: "unknown-session",
            started: 6,
            status: "idle",
            dispatchState: "unknown",
          },
          { id: "busy", sessionId: "busy-session", started: 5, status: "completed" },
          {
            id: "not-started",
            sessionId: "not-started-session",
            started: 4,
            status: "idle",
            dispatchState: "not-started",
          },
        ],
      }),
      plan({
        id: "other",
        runs: [{ id: "picked", sessionId: "other", started: 9, status: "completed" }],
      }),
    ];
    const sessions = [
      { id: "picked-session", status: "completed", messages: [] },
      { id: "busy-session", status: "thinking", messages: [] },
    ];
    fixture.state.sessions = sessions;
    const ids = () => task().runs.map((run) => run.id);
    expect(await clearScheduledRuns("plan", { runIds: ["picked", "unknown", "busy"] })).toBe(1);
    expect(fixture.state.schedules[1].runs).toHaveLength(1);
    expect(ids()).toEqual([
      "new",
      "boundary",
      "same-time",
      "approval",
      "unknown",
      "busy",
      "not-started",
    ]);
    await expect(
      clearScheduledRuns("plan", { beforeRunId: "boundary", expectedCount: 3 }),
    ).rejects.toThrow("已变化");
    await expect(
      clearScheduledRuns("plan", { beforeRunId: "picked", expectedCount: 2 }),
    ).rejects.toThrow("已移除");
    fixture.state.save.mockRejectedValueOnce(Error("write failed"));
    await expect(
      clearScheduledRuns("plan", { beforeRunId: "boundary", expectedCount: 2 }),
    ).rejects.toThrow("write failed");
    expect(ids()).toContain("same-time");
    expect(await clearScheduledRuns("plan", { beforeRunId: "boundary", expectedCount: 2 })).toBe(2);
    expect(ids()).toEqual(["new", "boundary", "approval", "unknown", "busy"]);
    expect(fixture.state.sessions).toBe(sessions);
  });
  it("routes selected check output through the proposal tool instructions while preserving the saved prompt", async () => {
    fixture.state.schedules = [plan({ outputTarget: "task-inbox" })];
    await runScheduledTask("plan");
    const prompt = fixture.state.send.mock.calls[0][0];
    expect(prompt).toContain("inspect");
    expect(prompt).toContain("本计划的输出目标是任务收件箱");
    expect(prompt).toContain("task_inbox_propose");
    expect(prompt).toContain("没有发现可执行工作时不提交任务");
    expect(task().prompt).toBe("inspect");
    expect(task().outputTarget).toBe("task-inbox");
    expect(session().scheduleId).toBe("plan");
  });
  it("keeps ordinary schedule prompts unchanged and rejects an invalid output target", async () => {
    await runScheduledTask("plan");
    expect(fixture.state.send.mock.calls[0][0]).toBe("inspect");
    await expect(
      saveScheduledTask(plan({ id: "other", outputTarget: "webhook" as any })),
    ).rejects.toThrow("输出目标无效");
  });
  it("runs in an isolated background context without changing the open conversation and persists delivery", async () => {
    fixture.state.activeSession = "personal-chat";
    fixture.state.page = "schedules";
    fixture.state.send.mockImplementation(async (_text, _files, options) => {
      expect(options.sessionId).toBe(session().id);
      expect(session().scheduleId).toBe("plan");
      complete();
      session().messages[0].blocks = [
        { id: "output", type: "text", text: "已完成日报：[报告](report.md)" },
      ];
      session().messages[0].fileChanges = [{ path: "report.md", status: "A" }];
    });
    await runScheduledTask("plan");
    expect(fixture.state.activeSession).toBe("personal-chat");
    expect(fixture.state.page).toBe("schedules");
    expect(task().runs[0].result).toEqual({
      text: "已完成日报：[报告](report.md)",
      finishedAt: 2,
      files: [{ path: "report.md", name: "report.md", extension: "MD" }],
    });
    const restored = JSON.parse(JSON.stringify(task()));
    expect(restored.runs[0].result.text).toContain("已完成日报");
  });
  it("legacy terminal records backfill delivery once, and later conversation turns cannot replace it", async () => {
    await runScheduledTask("plan");
    delete task().runs[0].result;
    session().messages[0].blocks = [{ id: "final", type: "text", text: "定时任务原始交付" }];
    session().messages.push(
      { id: "manual", role: "user", name: "你", blocks: [], time: 3 },
      {
        id: "new-reply",
        role: "assistant",
        name: "Agent",
        runId: "manual-run",
        blocks: [{ id: "new-text", type: "text", text: "后来普通对话的内容" }],
        time: 4,
        status: "completed",
        finishedAt: 5,
      },
    );
    await reconcileScheduledRuns();
    expect(task().runs[0].result?.text).toBe("定时任务原始交付");
    expect(scheduledRunResult(session())?.text).toBe("定时任务原始交付");
    session().messages = [];
    await reconcileScheduledRuns();
    expect(task().runs[0].result?.text).toBe("定时任务原始交付");
  });
  for (const manual of [false, true])
    for (const permissionMode of ["ask", "auto", "full"] as const) {
      it(`${manual ? "manual" : "automatic"} preserves ${permissionMode} in session and immutable run`, async () => {
        fixture.state.schedules = [plan({ permissionMode })];
        await runScheduledTask("plan", manual);
        expect(session().permissionMode).toBe(permissionMode);
        expect(task().runs[0]).toMatchObject({
          permissionMode,
          status: "completed",
          dispatchState: undefined,
        });
        expect(task().enabled).toBe(manual);
        expect(task().lastTriggeredAt !== undefined).toBe(!manual);
        expect(task().nextRun).toBe(manual ? 1 : nextOccurrence(task()));
        fixture.state.schedules[0].permissionMode = "full";
        expect(task().runs[0].permissionMode).toBe(permissionMode);
      });
    }
  for (const value of [undefined, null, "invalid", "full"])
    it(`normalizes persisted ${value}`, async () => {
      fixture.state.schedules = [plan({ permissionMode: value as any })];
      await runScheduledTask("plan");
      expect(session().permissionMode).toBe(value === "full" ? "full" : "auto");
      expect(task().runs[0].permissionMode).toBe(session().permissionMode);
    });
  it("no-op is not success and is never automatically replayed", async () => {
    fixture.state.send.mockResolvedValue(undefined);
    await runScheduledTask("plan");
    await runDueSchedules();
    expect(task().runs[0]).toMatchObject({
      dispatchState: "not-started",
      status: "idle",
    });
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
  });
  it("claim persistence failure starts no agent, consumes the occurrence and reports a second failure", async () => {
    fixture.state.save.mockRejectedValue(new Error("disk full"));
    await runScheduledTask("plan");
    await runDueSchedules();
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(task().enabled).toBe(false);
    expect(task().runs[0].dispatchState).toBe("not-started");
    expect(fixture.state.notify).toHaveBeenCalledTimes(2);
  });
  it("confirmed execution survives failure to persist its result", async () => {
    fixture.state.save
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("disk full"));
    await runScheduledTask("plan");
    expect(task().runs[0]).toMatchObject({
      status: "completed",
      dispatchState: undefined,
    });
    expect(task().runs[0].detail).toContain("结果保存未确认");
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
  });
  it("unknown dispatch cannot retry or delete, and authoritative done reconciles it", async () => {
    fixture.state.send.mockImplementation(async () => {
      patchSession({
        status: "error",
        messages: [
          {
            id: "a",
            role: "assistant",
            name: "Agent",
            blocks: [],
            time: 1,
            status: "error",
            runId: "before-ipc",
          },
        ],
      });
      throw new Error("IPC lost");
    });
    await runScheduledTask("plan");
    expect(task().runs[0].dispatchState).toBe("unknown");
    expect(isScheduledTaskBusy("plan")).toBe(true);
    await runScheduledTask("plan", true);
    await expect(deleteScheduledTask("plan")).rejects.toThrow("待核对");
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
    // A local running projection alone must not discard unknown provenance.
    patchSession({ status: "thinking" });
    await reconcileScheduledRuns();
    expect(task().runs[0].dispatchState).toBe("unknown");
    complete();
    await reconcileScheduledRuns();
    expect(task().runs[0]).toMatchObject({
      status: "completed",
      dispatchState: undefined,
    });
    expect(isScheduledTaskBusy("plan")).toBe(false);
  });
  it("restoring the persisted pre-dispatch claim cannot replay its consumed occurrence", async () => {
    let persistedClaim: any;
    fixture.state.save.mockImplementationOnce(async () => {
      persistedClaim = structuredClone({
        schedules: fixture.state.schedules,
        sessions: fixture.state.sessions,
      });
    });
    await runScheduledTask("plan");
    expect(persistedClaim.schedules[0].runs[0].dispatchState).toBe("unknown");
    Object.assign(fixture.state, persistedClaim);
    await runDueSchedules();
    await runScheduledTask("plan", true);
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
    expect(task().enabled).toBe(false);
    expect(task().runs[0].dispatchState).toBe("unknown");
  });
});
describe("field merge and lifecycle", () => {
  it("editing through a trigger preserves latest consumption and run index", async () => {
    const original = structuredClone(task());
    await runScheduledTask("plan");
    await saveScheduledTask({ ...original, name: "renamed" }, original);
    expect(task()).toMatchObject({ name: "renamed", enabled: false });
    expect(task().runs).toHaveLength(1);
    expect(task().lastTriggeredAt).toBeDefined();
  });
  it("ordinary editing keeps due nextRun; cadence editing alone recalculates", async () => {
    fixture.state.schedules = [plan({ frequency: "interval" })];
    const original = structuredClone(task());
    await saveScheduledTask({ ...original, prompt: "new", time: "unused" }, original);
    expect(task().nextRun).toBe(1);
    const current = structuredClone(task());
    await saveScheduledTask({ ...current, intervalMinutes: 10 }, current);
    expect(task().nextRun).toBeGreaterThan(Date.now());
  });
  it("rejects same-field conflict, preserves other concurrent edits, and never resurrects a deleted plan", async () => {
    const original = structuredClone(task());
    fixture.state.schedules[0].prompt = "concurrent";
    await expect(saveScheduledTask({ ...original, prompt: "mine" }, original)).rejects.toThrow(
      "已被修改",
    );
    await saveScheduledTask({ ...original, name: "new name" }, original);
    expect(task().prompt).toBe("concurrent");
    await deleteScheduledTask("plan");
    await expect(saveScheduledTask({ ...original, name: "ghost" }, original)).rejects.toThrow(
      "已删除",
    );
  });
  it("failed edit save can retry after memory already changed", async () => {
    const original = structuredClone(task()),
      draft = { ...original, name: "new" };
    fixture.state.save.mockRejectedValueOnce(new Error("disk"));
    await expect(saveScheduledTask(draft, original)).rejects.toThrow("保存未确认");
    await saveScheduledTask(draft, original);
    expect(fixture.state.save).toHaveBeenCalledTimes(2);
    expect(task().name).toBe("new");
  });
  it("once re-enable uses a future local time matching nextRun", async () => {
    fixture.state.schedules = [plan({ enabled: false, lastTriggeredAt: 2 })];
    await setScheduledTaskEnabled("plan", true);
    expect(task().nextRun).toBeGreaterThan(Date.now());
    expect(Math.abs(new Date(task().time).getTime() - task().nextRun)).toBeLessThan(60000);
    expect(task().lastTriggeredAt).toBeUndefined();
  });
  it.each([0, -1, Infinity, NaN])("rejects invalid interval %s", async (intervalMinutes) => {
    const draft = plan({ frequency: "interval", intervalMinutes });
    await expect(saveScheduledTask(draft, task())).rejects.toThrow();
  });
  it("deletion keeps sessions and can retry failed disk persistence", async () => {
    await runScheduledTask("plan");
    const history = structuredClone(session());
    fixture.state.save.mockRejectedValueOnce(new Error("disk"));
    await expect(deleteScheduledTask("plan")).rejects.toThrow("保存未确认");
    await deleteScheduledTask("plan");
    expect(fixture.state.schedules).toEqual([]);
    expect(session()).toEqual(history);
    await runScheduledTask("plan", true);
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
  });
});
describe("synchronous exclusion and sustained work", () => {
  it("submits separate plans while the first is preparing and keeps each running plan exclusive", async () => {
    fixture.state.schedules = [plan(), plan({ id: "other" })];
    const firstSave = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const dispatched: string[] = [];
    fixture.state.save.mockImplementationOnce(() => firstSave.promise);
    fixture.state.send.mockImplementation(async (_text, _files, { sessionId }) => {
      const current = fixture.state.sessions.find((s: Session) => s.id === sessionId)!;
      current.status = "thinking";
      dispatched.push(current.scheduleId);
      await finish.promise;
      current.status = "completed";
      current.messages = [{ role: "assistant", status: "completed", finishedAt: 2, blocks: [] }];
    });

    const first = startScheduledTask("plan");
    await expect(startScheduledTask("plan")).rejects.toThrow("仍在执行");
    expect(dispatched).toEqual([]);
    await startScheduledTask("other");
    expect(dispatched).toEqual(["other"]);
    firstSave.resolve();
    await first;
    expect(dispatched).toEqual(["other", "plan"]);
    expect(fixture.state.schedules.map((task: ScheduledTask) => task.runs.length)).toEqual([1, 1]);
    expect(isScheduledTaskBusy("plan")).toBe(true);
    expect(isScheduledTaskBusy("other")).toBe(true);

    finish.resolve();
    await vi.waitFor(() => {
      expect(fixture.state.schedules.map((task: ScheduledTask) => task.runs[0].status)).toEqual([
        "completed",
        "completed",
      ]);
    });
    expect(isScheduledTaskBusy("plan")).toBe(false);
    expect(isScheduledTaskBusy("other")).toBe(false);
  });

  it("rejects manual submission when the run record cannot be saved", async () => {
    fixture.state.save.mockRejectedValueOnce(Error("disk full"));
    await expect(startScheduledTask("plan")).rejects.toThrow("启动记录保存失败");
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(task().runs[0].dispatchState).toBe("not-started");
    expect(isScheduledTaskBusy("plan")).toBe(false);
  });

  it("double click, timer and delete are excluded before first await; pause does not stop current work", async () => {
    let release!: () => void;
    fixture.state.save.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const first = runScheduledTask("plan");
    expect(isScheduledTaskBusy("plan")).toBe(true);
    await runScheduledTask("plan", true);
    await runDueSchedules();
    await expect(deleteScheduledTask("plan")).rejects.toThrow();
    await setScheduledTaskEnabled("plan", false);
    release();
    await first;
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
    expect(task().enabled).toBe(false);
  });
  it.each(["goal", "loop", "queue", "approval", "thinking"])(
    "%s keeps busy beyond the last 50 run records",
    async (kind) => {
      const old = {
        id: "old",
        scheduleId: "plan",
        status: "idle",
        messages: [],
        execution: kind === "goal" || kind === "loop" ? { kind, status: "active" } : undefined,
        queuedMessages: kind === "queue" ? [{ hostQueued: true }] : [],
      } as unknown as Session;
      if (kind === "approval" || kind === "thinking") old.status = kind;
      fixture.state.sessions = [old];
      expect(task().runs).toEqual([]);
      expect(isScheduledTaskBusy("plan")).toBe(true);
      await runScheduledTask("plan", true);
      await expect(deleteScheduledTask("plan")).rejects.toThrow();
      expect(fixture.state.send).not.toHaveBeenCalled();
    },
  );
  it("legacy runs retain unknown permission rather than fabricating snapshots", () => {
    const run = {
      id: "legacy",
      sessionId: "missing",
      started: 1,
      status: "error" as const,
    };
    expect(scheduledRunState(run)).toMatchObject({ status: "error" });
    expect(run).not.toHaveProperty("permissionMode");
  });
});

it("durable receipt resolves ambiguous dispatch; absent receipt and local runId never prove completion", async () => {
  fixture.state.send.mockImplementation(async () => {
    patchSession({
      status: "error",
      messages: [
        {
          id: "a",
          role: "assistant",
          name: "Agent",
          time: 1,
          blocks: [],
          runId: "native-before-ipc",
          status: "error",
        },
      ],
    });
  });
  await runScheduledTask("plan");
  await reconcileScheduledRuns();
  expect(task().runs[0].dispatchState).toBe("unknown");
  fixture.receipt = {
    commandId: "native-before-ipc",
    sessionId: session().id,
    status: "failed",
    result: { reason: "native failure" },
  };
  await reconcileScheduledRuns();
  expect(task().runs[0]).toMatchObject({
    status: "error",
    dispatchState: undefined,
    detail: "native failure",
  });
  expect(isScheduledTaskBusy("plan")).toBe(false);
});

it("confirmed scheduled result is immutable across later conversation turns", async () => {
  await runScheduledTask("plan");
  const run = structuredClone(task().runs[0]);
  patchSession({ status: "approval" });
  expect(scheduledRunState(run, session()).status).toBe("completed");
});

it.each(["goal", "loop", "queue"])(
  "send resolve with %s still active does not declare success or release exclusion",
  async (kind) => {
    fixture.state.send.mockImplementation(async () => {
      complete();
      patchSession(
        kind === "queue"
          ? { status: "idle", queuedMessages: [{ hostQueued: true } as any] }
          : { status: "idle", execution: { kind, status: "active" } as any },
      );
    });
    await runScheduledTask("plan");
    expect(task().runs[0].status).toBe("thinking");
    expect(isScheduledTaskBusy("plan")).toBe(true);
    await runScheduledTask("plan", true);
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
  },
);

it("a later successful user turn cannot resolve the original ambiguous scheduled launch", async () => {
  fixture.state.send.mockImplementation(async () =>
    patchSession({
      status: "error",
      messages: [{ id: "u1", role: "user", name: "User", time: 1, blocks: [] }],
    }),
  );
  await runScheduledTask("plan");
  const original = session().messages;
  patchSession({
    status: "completed",
    messages: [
      ...original,
      { id: "u2", role: "user", name: "User", time: 2, blocks: [] },
      {
        id: "a2",
        role: "assistant",
        name: "Agent",
        time: 3,
        blocks: [],
        status: "completed",
        finishedAt: 4,
        runId: "unrelated",
      },
    ],
  });
  await reconcileScheduledRuns();
  expect(task().runs[0].dispatchState).toBe("unknown");
});

it.each(["active", "paused", "error", "complete", "blocked"])(
  "sustained execution %s is reconciled from execution authority, never its completed iteration",
  async (status) => {
    fixture.state.send.mockImplementation(async () => {
      complete();
      patchSession({
        status: "idle",
        execution: {
          id: "goal",
          kind: "goal",
          status: "paused",
          hostManaged: true,
        } as any,
      });
    });
    await runScheduledTask("plan");
    expect(task().runs[0].dispatchState).toBe("unknown");
    fixture.receipt = { status: "succeeded" };
    fixture.executionViews = [
      {
        id: "goal",
        sessionId: session().id,
        execution: { id: "goal", status },
      },
    ];
    await reconcileScheduledRuns();
    expect(task().runs[0].dispatchState).toBe(status === "active" ? "unknown" : undefined);
    expect(task().runs[0].status).toBe(
      (
        {
          active: "thinking",
          paused: "cancelled",
          error: "error",
          complete: "completed",
          blocked: "idle",
        } as any
      )[status],
    );
  },
);

it("a completed iteration remains insufficient after execution projection has cleared", async () => {
  fixture.state.send.mockImplementation(async () => {
    complete();
    session().messages[0].executionId = "goal";
  });
  await runScheduledTask("plan");
  fixture.receipt = { status: "succeeded" };
  fixture.executionViews = [
    {
      id: "goal",
      sessionId: session().id,
      execution: null,
      status: "completed",
    },
  ];
  await reconcileScheduledRuns();
  expect(task().runs[0].dispatchState).toBe("unknown");
});

it.each(["complete", "cleared"])(
  "workflow %s resolves null projection from durable lifecycle",
  async (lifecycle) => {
    fixture.state.send.mockImplementation(async () => {
      complete();
      session().messages[0].executionId = "goal";
    });
    await runScheduledTask("plan");
    fixture.executionViews = [
      {
        id: "goal",
        sessionId: session().id,
        revision: 3,
        lifecycle,
        execution: null,
        status: "completed",
      },
    ];
    await reconcileScheduledRuns();
    expect(task().runs[0]).toMatchObject({
      status: lifecycle === "complete" ? "completed" : "cancelled",
      dispatchState: undefined,
    });
  },
);
it("absent receipt cannot release a claim until host atomically seals delayed dispatch", async () => {
  fixture.state.send.mockImplementation(async () =>
    patchSession({
      status: "error",
      messages: [{ id: "u", role: "user", name: "User", time: 1, blocks: [] }],
    }),
  );
  await runScheduledTask("plan");
  await expect(resolveUnacceptedScheduledRun("plan", task().runs[0].id)).rejects.toThrow(
    "有效的封存回执",
  );
  expect(isScheduledTaskBusy("plan")).toBe(true);
  fixture.seal = { sessionId: "wrong", status: "not-started", sealedAt: 1 };
  await expect(resolveUnacceptedScheduledRun("plan", task().runs[0].id)).rejects.toThrow();
  fixture.seal = {
    sessionId: session().id,
    status: "not-started",
    sealedAt: 1,
  };
  await resolveUnacceptedScheduledRun("plan", task().runs[0].id);
  expect(task().runs[0]).toMatchObject({
    status: "idle",
    dispatchState: "not-started",
  });
  expect(isScheduledTaskBusy("plan")).toBe(false);
  expect(fixture.state.send).toHaveBeenCalledTimes(1);
  await deleteScheduledTask("plan");
  expect(fixture.state.schedules).toEqual([]);
});

it("explicit refresh replays a lost terminal event before checking a stale busy projection", async () => {
  fixture.state.send.mockImplementation(async () => {
    patchSession({
      status: "thinking",
      messages: [
        {
          id: "a",
          role: "assistant",
          name: "Agent",
          time: 1,
          blocks: [],
          runId: "native",
          status: "thinking",
        },
      ],
    });
  });
  await runScheduledTask("plan");
  expect(isScheduledTaskBusy("plan")).toBe(true);
  fixture.sync = complete;
  await refreshScheduledRuns();
  expect(task().runs[0]).toMatchObject({
    status: "completed",
    dispatchState: undefined,
  });
  expect(isScheduledTaskBusy("plan")).toBe(false);
  expect(fixture.state.send).toHaveBeenCalledTimes(1);
});
it("a receipt for another session cannot resolve the scheduled launch", async () => {
  fixture.state.send.mockImplementation(async () =>
    patchSession({
      status: "error",
      messages: [
        {
          id: "a",
          role: "assistant",
          name: "Agent",
          time: 1,
          blocks: [],
          runId: "native",
          status: "error",
        },
      ],
    }),
  );
  await runScheduledTask("plan");
  fixture.receipt = {
    commandId: "native",
    sessionId: "other",
    status: "succeeded",
  };
  await reconcileScheduledRuns();
  expect(task().runs[0].dispatchState).toBe("unknown");
});

it("persists structured references and commands without resetting the next time, then dispatches both", async () => {
  const original = plan({
    frequency: "daily",
    nextRun: Date.now() + 900000,
    time: "09:00",
    mentionIds: ["resource:knowledge"],
    commands: [
      {
        id: "c",
        name: "inspect",
        description: "检查",
        prompt: "Inspect $ARGUMENTS",
      },
    ],
  });
  fixture.state.schedules = [structuredClone(original)];
  await saveScheduledTask({ ...original, name: "重命名" }, original);
  expect(task().nextRun).toBe(original.nextRun);
  expect(task().mentionIds).toEqual(["resource:knowledge"]);
  await runScheduledTask("plan", true);
  expect(fixture.state.send).toHaveBeenCalledWith(
    "inspect",
    [],
    expect.objectContaining({
      mentionIds: ["resource:knowledge"],
      commands: original.commands,
    }),
  );
});

it("saves a fixed native model without moving the schedule, then uses it in the triggered session", async () => {
  const original = plan({
    frequency: "daily",
    nextRun: Date.now() + 900000,
    time: "09:00",
  });
  fixture.state.schedules = [structuredClone(original)];
  await saveScheduledTask(
    { ...original, nativeModel: "model-a", reasoningEffort: "high" },
    original,
  );
  expect(task().nextRun).toBe(original.nextRun);
  await runScheduledTask("plan", true);
  expect(session()).toMatchObject({
    profileId: "",
    nativeModel: "model-a",
    reasoningEffort: "high",
  });
  const fixed = structuredClone(task());
  await saveScheduledTask({ ...fixed, nativeModel: undefined, reasoningEffort: undefined }, fixed);
  await runScheduledTask("plan", true);
  expect(session().nativeModel).toBeUndefined();
  expect(session().reasoningEffort).toBeUndefined();
});

it("custom schedule profiles preserve reasoning depth while discarding native model overrides", async () => {
  fixture.state.schedules = [
    plan({
      profileId: "custom",
      nativeModel: "model-a",
      reasoningEffort: "high",
    }),
  ];
  await runScheduledTask("plan", true);
  expect(session().profileId).toBe("custom");
  expect(session().nativeModel).toBeUndefined();
  expect(session().reasoningEffort).toBe("high");
});

describe("automatic schedule exclusion lifecycle", () => {
  const at = (value: string) => new Date(value).getTime();
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(at("2026-12-18T22:05"));
    fixture.state.schedules = [
      plan({
        frequency: "interval",
        intervalMinutes: 15,
        nextRun: at("2026-12-18T21:45"),
        exclusions: [{ kind: "daily", start: "22:00", end: "08:00" }],
      }),
    ];
  });
  afterEach(() => vi.restoreAllMocks());
  it("skips when the actual start enters a disabled window and consumes no session or run", async () => {
    await runScheduledTask("plan");
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(fixture.state.sessions).toEqual([]);
    expect(task().runs).toEqual([]);
    expect(task().nextRun).toBe(at("2026-12-19T08:00"));
    expect(task().lastTriggeredAt).toBeUndefined();
    expect(fixture.state.save).toHaveBeenCalledTimes(1);
  });
  it("does not replay a blocked occurrence after the computer wakes outside the window", async () => {
    vi.mocked(Date.now).mockReturnValue(at("2026-12-19T08:05"));
    task().nextRun = at("2026-12-18T22:15");
    await runScheduledTask("plan");
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(task().nextRun).toBe(at("2026-12-19T08:15"));
    await runScheduledTask("plan");
    expect(fixture.state.save).toHaveBeenCalledTimes(1);
  });
  it("lets an explicit manual run bypass exclusions while preserving the automatic plan", async () => {
    const nextRun = task().nextRun;
    await runScheduledTask("plan", true);
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
    expect(task().nextRun).toBe(nextRun);
    expect(task().enabled).toBe(true);
    expect(task().lastTriggeredAt).toBeUndefined();
  });
  it("consumes an excluded one-off without starting it", async () => {
    fixture.state.schedules = [
      plan({
        frequency: "once",
        time: "2026-12-18T22:00",
        nextRun: at("2026-12-18T22:00"),
        exclusions: [{ kind: "once", at: "2026-12-18T22:00" }],
      }),
    ];
    await runScheduledTask("plan");
    expect(task().enabled).toBe(false);
    expect(task().nextRun).toBe(0);
    expect(task().runs).toEqual([]);
    expect(fixture.state.send).not.toHaveBeenCalled();
  });
  it("rechecks the boundary after the durable claim and before starting the agent", async () => {
    vi.mocked(Date.now).mockReturnValue(at("2026-12-18T21:59"));
    fixture.state.save.mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue(at("2026-12-18T22:00"));
    });
    await runScheduledTask("plan");
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(task().runs[0]).toMatchObject({
      status: "idle",
      dispatchState: "not-started",
      detail: expect.stringContaining("禁用时间"),
    });
  });
  it("pauses malformed persisted rules and releases its lock after a failed save", async () => {
    task().exclusions = [{ kind: "invalid" } as any];
    fixture.state.save.mockRejectedValueOnce(Error("disk full"));
    await runScheduledTask("plan");
    expect(task().enabled).toBe(false);
    expect(task().nextRun).toBe(0);
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(fixture.state.notify).toHaveBeenCalledWith(expect.stringContaining("保存未确认"));
    expect(isScheduledTaskBusy("plan")).toBe(false);
  });
  it("recomputes exclusions without moving a future interval grid, then persists clearing rules", async () => {
    vi.mocked(Date.now).mockReturnValue(at("2026-12-18T21:50"));
    const original = plan({
      frequency: "interval",
      intervalMinutes: 15,
      nextRun: at("2026-12-18T21:52"),
    });
    fixture.state.schedules = [original];
    await saveScheduledTask(
      { ...original, exclusions: [{ kind: "daily", start: "21:50", end: "22:00" }] },
      original,
    );
    expect(task().nextRun).toBe(at("2026-12-18T22:07"));
    const saved = structuredClone(task());
    await saveScheduledTask({ ...saved, exclusions: [] }, saved);
    expect(task().exclusions).toEqual([]);
    expect(task().nextRun).toBe(at("2026-12-18T22:07"));
  });
  it("rejects contradictory exclusions before mutating the saved plan", async () => {
    const original = structuredClone(task());
    await expect(
      saveScheduledTask(
        { ...original, exclusions: [{ kind: "daily", start: "00:00", end: "00:00" }] },
        original,
      ),
    ).rejects.toThrow("缩小禁用范围");
    expect(task()).toEqual(original);
    expect(fixture.state.save).not.toHaveBeenCalled();
  });
});

it("shares one host list per recovery pass, matches each session and refreshes on the next pass", async () => {
  fixture.state.sessions = ["a", "b"].map((id) => ({
    id,
    status: "idle",
    messages: [],
    execution: { id, status: "paused" },
  }));
  task().runs = ["a", "b"].map((id) => ({
    id,
    sessionId: id,
    started: 1,
    status: "idle" as const,
    dispatchState: "unknown" as const,
  }));
  fixture.executionViews = [
    { id: "a", sessionId: "a", lifecycle: "complete" },
    { id: "b", sessionId: "a", lifecycle: "complete" },
  ];
  await reconcileScheduledRuns();
  expect(fixture.list).toHaveBeenCalledTimes(1);
  expect(task().runs[0].status).toBe("completed");
  expect(task().runs[1].dispatchState).toBe("unknown");
  fixture.executionViews = [{ id: "b", sessionId: "b", lifecycle: "error" }];
  await reconcileScheduledRuns();
  expect(fixture.list).toHaveBeenCalledTimes(2);
  expect(task().runs[1].status).toBe("error");
});
