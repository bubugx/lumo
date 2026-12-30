import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  taskInboxCanMove,
  taskInboxStatus,
  taskInboxWorkspaceMode,
  type TaskInboxDraft,
  type TaskInboxItem,
  type TaskInboxPage,
} from "@lumo/protocol/task-inbox";

const fixture = vi.hoisted(() => ({
  call: vi.fn(),
  sync: vi.fn(async () => {}),
  replay: vi.fn(async () => {}),
  id: 0,
  items: [] as any[],
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: false,
  call: fixture.call,
  uid: () => `command-${++fixture.id}`,
}));
vi.mock("../src/lib/store", () => ({
  syncHostProjection: fixture.sync,
  syncHostEvents: fixture.replay,
  useHub: { getState: () => ({ detections: [{ id: "codex", installed: true }] }) },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import { taskInbox, useTaskInbox } from "../src/lib/task-inbox";

const draft: TaskInboxDraft = {
  title: "核对任务同步",
  instruction: "验证任务恢复连接后仅执行一次。",
  note: "",
  workspaceId: "project",
  agentId: "codex",
  profileId: "",
  permissionMode: "ask",
  parameters: {},
};
const item = (id: string, patch: Partial<TaskInboxItem> = {}): TaskInboxItem => ({
  ...draft,
  id,
  revision: 7,
  state: "pending",
  stage: "ready",
  source: { kind: "manual", id: "", name: "手动创建", eventId: id },
  projectRequired: false,
  requiredParameters: [],
  createdAt: 100,
  updatedAt: 100,
  order: 0,
  ...patch,
});
const page = (items: TaskInboxItem[], total = items.length): TaskInboxPage => ({
  items,
  total,
  counts: { pending: total, started: 0, dismissed: 0 },
});
const mutations = () =>
  fixture.call.mock.calls.filter(([command]) => command !== "task_inbox_list");

beforeEach(() => {
  fixture.id = 0;
  fixture.items = [];
  fixture.sync.mockClear();
  fixture.replay.mockClear();
  fixture.call.mockReset().mockImplementation(async (command: string, args: any) => {
    if (command === "task_inbox_list")
      return page(
        fixture.items.slice(args.offset || 0, (args.offset || 0) + args.limit),
        fixture.items.length,
      );
    if (command === "task_inbox_submit")
      return item(
        "created",
        args.proposal.clarificationRequired
          ? {
              stage: "clarify",
              clarificationRequired: true,
              clarificationNote: args.proposal.clarificationNote,
            }
          : {},
      );
    if (command === "task_inbox_record")
      return item("recorded", {
        stage: args.stage,
        recordedStage: args.stage,
        recordedEvidence: args.evidence,
      });
    if (command === "task_inbox_action")
      return item(args.request.id, { revision: args.request.revision + 1 });
    throw Error("Unexpected native command: " + command);
  });
  useTaskInbox.setState({ page: page([]), error: "" });
});

describe("task inbox workbench service", () => {
  it("shows a returned task as ready even when the previous run completed", () => {
    const delivery = item("team-rework", {
      state: "started",
      stage: "review",
      runId: "completed-run",
      executionStatus: "completed",
    });
    const returned: TaskInboxItem = {
      ...delivery,
      stage: "ready",
      reviews: [
        { id: "rework", runId: delivery.runId, verdict: "rework", note: "补充来源", at: 200 },
      ],
    };
    expect(taskInboxStatus(delivery)).toBe("待审核");
    expect(taskInboxStatus(returned)).toBe("待执行");
    expect(taskInboxStatus({ ...returned, stage: undefined })).toBe("待执行");
    expect(taskInboxStatus({ ...returned, runId: "next-run", stage: undefined })).toBe("待审核");
  });

  it("can accept a manual delivery with prior execution history but cannot restart it as rework", () => {
    const manual = item("manual-review", {
      state: "started",
      stage: "review",
      recordedStage: "review",
      sessionId: "old-session",
      runId: "old-run",
      executionLinked: true,
    });
    expect(taskInboxCanMove(manual, "done")).toBe(true);
    expect(taskInboxCanMove(manual, "running")).toBe(false);
    expect(taskInboxCanMove({ ...manual, recordedStage: undefined }, "running")).toBe(true);
  });

  it("submits external progress for review without offering to stop a local execution", async () => {
    const running = item("external", { stage: "running", recordedStage: "running" });
    expect(taskInboxStatus(running)).toBe("外部执行中");
    expect(taskInboxCanMove(running, "ready")).toBe(false);
    const note = "外部同步完成，结果见报告 #17";
    await taskInbox.action(running, { action: "record-review", note });
    expect(mutations()).toEqual([
      [
        "task_inbox_action",
        {
          request: {
            id: "external",
            revision: 7,
            commandId: "command-1",
            action: "record-review",
            note,
          },
        },
      ],
    ]);
  });

  it("restores legacy custom paths while keeping automatic and explicit worktree locations distinct", () => {
    expect(taskInboxWorkspaceMode({})).toBe("project");
    expect(taskInboxWorkspaceMode({ workspaceMode: "worktree" })).toBe("worktree");
    expect(taskInboxWorkspaceMode({ workspaceMode: "custom" })).toBe("custom");
    for (const workspaceMode of [undefined, "project", "worktree", "custom"] as const)
      expect(
        taskInboxWorkspaceMode({ workspaceMode, workspacePath: " /project with spaces " }),
      ).toBe("custom");
    expect(taskInboxWorkspaceMode({ workspaceMode: "worktree", workspacePath: "  " })).toBe(
      "worktree",
    );
  });
  it("links the existing task with a revision-checked action and synchronizes the original conversation without starting a turn", async () => {
    await taskInbox.action(item("existing-task"), {
      action: "link-session",
      note: "original-session",
    });
    expect(mutations()).toEqual([
      [
        "task_inbox_action",
        {
          request: {
            id: "existing-task",
            revision: 7,
            commandId: "command-1",
            runId: undefined,
            action: "link-session",
            note: "original-session",
          },
        },
      ],
    ]);
    expect(fixture.sync).toHaveBeenCalledTimes(2);
  });
  it("offers clarification transitions to collect missing information without permitting fabricated completion", () => {
    const clarification = item("clarify", {
      stage: "clarify",
      projectRequired: true,
      workspaceId: "",
    });
    expect(taskInboxCanMove(clarification, "ready")).toBe(true);
    expect(taskInboxCanMove(clarification, "running")).toBe(true);
    expect(taskInboxCanMove(clarification, "review")).toBe(false);
    expect(taskInboxCanMove(clarification, "done")).toBe(false);
  });
  it("confirms clarification before starting the actual run when moved to running", async () => {
    const clarification = item("clarify", { stage: "clarify", clarificationRequired: true });
    fixture.call.mockImplementation(async (command: string, args: any) => {
      if (command === "task_inbox_list") return page([]);
      if (command === "task_inbox_get") return clarification;
      if (command === "task_inbox_action")
        return item(args.request.id, {
          revision: 8,
          stage: args.request.action === "ready" ? "ready" : "running",
        });
      if (command === "task_inbox_start")
        return item(args.id, { revision: 9, state: "started", stage: "running", runId: "new-run" });
      throw Error(command);
    });
    await taskInbox.move(clarification, "running");
    expect(
      mutations().map(([command, args]) => [command, args.request?.action ?? args.revision]),
    ).toEqual([
      ["task_inbox_get", undefined],
      ["task_inbox_action", "ready"],
      ["task_inbox_start", 8],
      ["task_inbox_action", "reorder"],
    ]);
  });
  it("keeps task identity and revision when attaching metadata from a different resource", async () => {
    fixture.call.mockImplementation(async (command: string) => {
      if (command === "task_inbox_list") return page([]);
      if (command === "task_inbox_resource") return item("task", { revision: 8 });
      throw Error(command);
    });
    const resource = {
      sessionId: "source",
      key: "plugin:requirement:document",
      id: "document",
      revision: 42,
    };
    await taskInbox.resource(item("task"), resource);
    expect(mutations()).toEqual([
      [
        "task_inbox_resource",
        { id: "task", revision: 7, sessionId: "source", key: resource.key, remove: false },
      ],
    ]);
  });
  it.each([undefined, "clarify-peer"])(
    "retains the cross-column drop position (%s)",
    async (beforeId) => {
      fixture.call.mockImplementation(async (command: string, args: any) => {
        if (command === "task_inbox_list") return page([]);
        if (command === "task_inbox_action")
          return item(args.request.id, { stage: "clarify", revision: args.request.revision + 1 });
        throw Error("Unexpected command: " + command);
      });
      await taskInbox.move(item("moving"), "clarify", beforeId);
      expect(mutations().map(([, args]) => args.request)).toEqual([
        expect.objectContaining({
          id: "moving",
          revision: 7,
          action: "clarify",
          place: true,
          beforeId,
        }),
      ]);
      expect(fixture.call).not.toHaveBeenCalledWith("task_inbox_list", expect.anything());
    },
  );

  it("updates the task from an accept-and-place receipt without waiting for a list read", async () => {
    const prior = item("ready-to-accept", {
      stage: "review",
      state: "started",
      runId: "delivered",
    });
    const receipt = { ...prior, stage: "done" as const, revision: 8, order: 100 };
    useTaskInbox.setState({ page: page([prior]) });
    fixture.call.mockResolvedValueOnce(receipt);
    await expect(taskInbox.move(prior, "done", "next-card")).resolves.toEqual(receipt);
    expect(useTaskInbox.getState().page.items).toEqual([receipt]);
    expect(fixture.call).toHaveBeenCalledTimes(1);
    expect(fixture.call).toHaveBeenCalledWith("task_inbox_action", {
      request: expect.objectContaining({
        action: "accept",
        place: true,
        beforeId: "next-card",
        runId: "delivered",
      }),
    });
  });

  it("keeps a real completion when it races with positioning in the running column", async () => {
    fixture.call.mockImplementation(async (command: string, args: any) => {
      if (command === "task_inbox_list") return page([]);
      if (command === "task_inbox_start")
        return item(args.id, {
          stage: "running",
          state: "started",
          runId: "fast-run",
          revision: 8,
        });
      if (command === "task_inbox_action") throw Error("目标任务不在同一状态列");
      if (command === "task_inbox_get")
        return item(args.id, { stage: "review", state: "started", runId: "fast-run", revision: 8 });
      throw Error("Unexpected command: " + command);
    });
    const completed = await taskInbox.move(item("fast"), "running", "running-peer");
    expect(completed.stage).toBe("review");
    expect(completed.runId).toBe("fast-run");
  });
  it("loads every 100-item page, deduplicates overlapping rows, and excludes dismissed tasks", async () => {
    const first = Array.from({ length: 100 }, (_, index) =>
      item(`task-${index}`, { order: index }),
    );
    const second = [
      item("task-99", { revision: 9, order: 99 }),
      item("archived", { state: "dismissed" }),
      item("last", { order: 101 }),
    ];
    fixture.call.mockImplementation(async (command: string, args: any) => {
      expect(command).toBe("task_inbox_list");
      expect(args.limit).toBe(100);
      return args.offset === 0 ? page(first, 103) : page(second, 103);
    });
    const result = await taskInbox.listAll();
    expect(fixture.call.mock.calls.map(([, args]) => args.offset)).toEqual([0, 100]);
    expect(result.total).toBe(101);
    expect(result.items.find((entry) => entry.id === "task-99")?.revision).toBe(9);
    expect(result.items.some((entry) => entry.id === "archived")).toBe(false);
    expect(result.items.at(-1)?.id).toBe("last");
  });

  it.each(["approve", "changes"] as const)(
    "binds %s review to the current revision and execution run",
    async (verdict) => {
      const target = item("review", {
        state: "started",
        stage: "review",
        sessionId: "session",
        runId: "run-current",
        executionLinked: true,
      });
      await taskInbox.review(target, verdict, "核对结果与范围");
      expect(mutations()).toEqual([
        [
          "task_inbox_action",
          {
            request: {
              id: "review",
              revision: 7,
              commandId: "command-1",
              runId: "run-current",
              action: verdict === "approve" ? "accept" : "rework",
              note: "核对结果与范围",
            },
          },
        ],
      ]);
      if (verdict === "changes") expect(fixture.replay).toHaveBeenCalledOnce();
    },
  );

  it("creates an explicitly clarified task atomically without a later stage mutation", async () => {
    const created = await taskInbox.create(
      draft,
      "clarify",
      "create-key",
      "",
      "请确认移动端复现环境",
    );
    expect(created.stage).toBe("clarify");
    expect(mutations()).toEqual([
      [
        "task_inbox_submit",
        {
          proposal: {
            idempotencyKey: "create-key",
            draft,
            projectRequired: false,
            requiredParameters: [],
            clarificationRequired: true,
            clarificationNote: "请确认移动端复现环境",
          },
        },
      ],
    ]);
  });

  it.each(["review", "done"] as const)(
    "records manual %s work without manufacturing an execution session",
    async (stage) => {
      const recorded = await taskInbox.create(
        draft,
        stage,
        "manual-key",
        "已复核报告，交付位于项目 docs。",
        "",
      );
      expect(recorded.recordedStage).toBe(stage);
      expect(recorded.sessionId).toBeUndefined();
      expect(mutations()).toEqual([
        [
          "task_inbox_record",
          {
            proposal: {
              idempotencyKey: "manual-key",
              draft,
              projectRequired: false,
              requiredParameters: [],
            },
            stage,
            evidence: "已复核报告，交付位于项目 docs。",
          },
        ],
      ]);
      expect(fixture.sync).not.toHaveBeenCalled();
    },
  );

  it("rejects impossible lifecycle moves before invoking native commands", async () => {
    const target = item("active", {
      stage: "running",
      state: "started",
      executionStatus: "running",
      sessionId: "session",
      runId: "run-current",
    });
    await expect(taskInbox.move(target, "done")).rejects.toThrow("当前任务不能移动到该状态");
    expect(fixture.call).not.toHaveBeenCalled();
  });

  it("stops batch deletion on a failed task so later tasks are preserved", async () => {
    fixture.call.mockImplementation(async (command: string, args: any) => {
      if (command === "task_inbox_action") {
        if (args.request.id === "blocked") throw Error("运行中任务未能停止");
        return item(args.request.id);
      }
      if (command === "task_inbox_list") return page([]);
      throw Error(command);
    });
    await expect(taskInbox.remove([item("first"), item("blocked"), item("keep")])).rejects.toThrow(
      "运行中任务未能停止",
    );
    expect(mutations().map(([, args]) => args.request.id)).toEqual(["first", "blocked"]);
  });
});

it("loads complete task instructions and model settings before a board drop starts execution", async () => {
  const full = item("long-task", {
    instruction: "完整任务".repeat(300),
    note: "必须保留补充验收要求",
    nativeModel: "native-model",
    reasoningEffort: "high",
    mentionIds: ["resource:skill", "resource:mcp"],
    attachments: [
      {
        id: "picture",
        name: "截图.png",
        path: "/imports/picture.png",
        mime: "image/png",
        size: 100,
      },
    ],
  });
  const summary = {
    ...full,
    instruction: full.instruction.slice(0, 500),
    note: "",
    truncated: true,
    attachments: [],
  };
  const started = item(full.id, {
    ...full,
    state: "started",
    stage: "running",
    sessionId: "session",
    runId: "run",
  });
  fixture.call.mockImplementation(async (command: string) => {
    if (command === "task_inbox_get") return full;
    if (command === "task_inbox_start" || command === "task_inbox_action") return started;
    if (command === "task_inbox_list") return page([started]);
    throw Error(command);
  });
  await taskInbox.move(summary, "running");
  expect(
    fixture.call.mock.calls.find(([command]) => command === "task_inbox_start")?.[1].draft,
  ).toMatchObject({
    instruction: full.instruction,
    note: full.note,
    nativeModel: full.nativeModel,
    reasoningEffort: full.reasoningEffort,
    mentionIds: full.mentionIds,
    attachments: full.attachments,
  });
});
