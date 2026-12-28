import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useHub } from "../src/lib/store";
import { manageTaskCenter, remoteSchedule, scheduleRevision } from "../src/lib/task-center";
import { clearScheduledRuns, saveScheduledTask, startScheduledTask } from "../src/lib/schedules";
import type { ScheduledTask } from "../src/lib/types";
import { taskInbox } from "../src/lib/task-inbox";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
vi.mock("../src/lib/schedules", () => ({
  isScheduledTaskBusy: () => false,
  scheduledRunResult: () => undefined,
  scheduledRunState: (run: { status: string }) => ({ status: run.status }),
  canClearScheduledRun: () => true,
  clearScheduledRuns: vi.fn(async () => 1),
  saveScheduledTask: vi.fn(async (task: ScheduledTask) => {
    const hub = useHub.getState();
    hub.update({ schedules: [...(hub.schedules || []).filter((t) => t.id !== task.id), task] });
  }),
  startScheduledTask: vi.fn(async () => {}),
  deleteScheduledTask: vi.fn(async () => {}),
  setScheduledTaskEnabled: vi.fn(async () => {}),
}));
const previous = useHub.getState();
const settings = {
  name: "巡检",
  prompt: "分析项目并提交提案",
  workspaceId: "project",
  agentId: "codex",
  profileId: "",
  permissionMode: "ask" as const,
  frequency: "daily" as const,
  time: "09:00",
  intervalMinutes: 60,
};
beforeEach(() => {
  vi.clearAllMocks();
  useHub.setState(
    {
      ...previous,
      workspaces: [{ id: "project", name: "项目", path: "/fixture" }],
      detections: [{ id: "codex", installed: true }],
      schedules: [],
      save: vi.fn(async () => {}),
    },
    true,
  );
});
afterEach(() => useHub.setState(previous, true));
describe("remote task center trust boundary", () => {
  test("exclusions roundtrip in remote settings and participate in revision checks", async () => {
    const task: ScheduledTask = {
      ...settings,
      id: "exclusion-plan",
      enabled: true,
      nextRun: 1,
      runs: [],
      exclusions: [{ kind: "weekly", weekdays: [6, 0], start: "00:00", end: "00:00" }],
    };
    useHub.getState().update({ schedules: [task] });
    expect(remoteSchedule(task, true).exclusions).toEqual(task.exclusions);
    const revision = scheduleRevision(task);
    useHub.getState().update({ schedules: [{ ...task, exclusions: [] }] });
    await expect(
      manageTaskCenter("schedule_action", { id: task.id, revision, action: "run" }),
    ).rejects.toThrow("已更新");
    await expect(
      manageTaskCenter("schedule_action", {
        id: "invalid-rules",
        action: "create",
        draft: {
          ...settings,
          exclusions: [{ kind: "weekly", weekdays: [], start: "00:00", end: "00:00" }],
        },
      }),
    ).rejects.toThrow("至少选择一个星期");
    expect(startScheduledTask).not.toHaveBeenCalled();
  });
  test("an older remote form preserves exclusions while an explicit empty list clears them", async () => {
    const task: ScheduledTask = {
      ...settings,
      id: "legacy-mobile-plan",
      enabled: true,
      nextRun: 1,
      runs: [],
      exclusions: [{ kind: "daily", start: "22:00", end: "08:00" }],
    };
    useHub.getState().update({ schedules: [task] });
    await manageTaskCenter("schedule_action", {
      id: task.id,
      revision: scheduleRevision(task),
      action: "save",
      draft: settings,
    });
    expect(useHub.getState().schedules![0].exclusions).toEqual(task.exclusions);
    const current = useHub.getState().schedules![0];
    await manageTaskCenter("schedule_action", {
      id: task.id,
      revision: scheduleRevision(current),
      action: "save",
      draft: { ...settings, exclusions: [] },
    });
    expect(useHub.getState().schedules![0].exclusions).toEqual([]);
  });
  test("legacy mobile start confirms saved clarification using the caller revision before dispatch", async () => {
    const entry = {
      id: "clarification",
      revision: 9,
      state: "pending",
      stage: "clarify",
      clarificationRequired: true,
    } as TaskInboxItem;
    const draft = {
      title: "已补全任务",
      instruction: "执行隔离验收",
      workspaceId: "project",
      agentId: "codex",
      profileId: "",
      note: "",
      permissionMode: "ask" as const,
      parameters: {},
    };
    const ready = {
      ...entry,
      stage: "ready",
      revision: 10,
      clarificationRequired: false,
    } as TaskInboxItem;
    const read = vi.spyOn(taskInbox, "get").mockImplementation(async () => ({ ...entry }));
    const update = vi.spyOn(taskInbox, "update").mockResolvedValue(ready);
    const start = vi.spyOn(taskInbox, "start").mockResolvedValue(ready);
    try {
      await manageTaskCenter("task_inbox_action", {
        id: entry.id,
        revision: 7,
        action: "start",
        draft,
      });
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ revision: 7 }), "ready", draft);
      expect(start).toHaveBeenCalledWith(ready, draft);
      start.mockClear();
      update.mockRejectedValueOnce(Error("任务已在其他设备更新"));
      await expect(
        manageTaskCenter("task_inbox_action", {
          id: entry.id,
          revision: 6,
          action: "start",
          draft,
        }),
      ).rejects.toThrow("其他设备更新");
      expect(start).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      update.mockRestore();
      start.mockRestore();
    }
  });
  test("output destination roundtrips through mobile settings and participates in revision checks", async () => {
    const task: ScheduledTask = {
      ...settings,
      outputTarget: "task-inbox",
      id: "schedule",
      enabled: true,
      nextRun: 1,
      runs: [],
    };
    useHub.getState().update({ schedules: [task] });
    expect(remoteSchedule(task, true).outputTarget).toBe("task-inbox");
    const revision = scheduleRevision(task);
    useHub.getState().update({ schedules: [{ ...task, outputTarget: "result" }] });
    await expect(
      manageTaskCenter("schedule_action", { id: task.id, revision, action: "run" }),
    ).rejects.toThrow("已更新");
    await expect(
      manageTaskCenter("schedule_action", {
        id: "invalid-target",
        action: "create",
        draft: { ...settings, outputTarget: "webhook" },
      }),
    ).rejects.toThrow("无效");
  });
  test("creation retries return the same plan without overriding protected fields", async () => {
    const args = { id: "mobile-plan-request", action: "create", draft: settings };
    const created = await manageTaskCenter("schedule_action", args);
    expect(await manageTaskCenter("schedule_action", args)).toEqual(created);
    expect(saveScheduledTask).toHaveBeenCalledTimes(1);
    await expect(
      manageTaskCenter("schedule_action", { ...args, draft: { ...settings, name: "不同计划" } }),
    ).rejects.toThrow("不同内容");
    await expect(
      manageTaskCenter("schedule_action", {
        id: "another-request",
        action: "create",
        draft: { ...settings, runs: [], enabled: false },
      }),
    ).rejects.toThrow("未支持的字段");
  });
  test("stale mobile run cannot start a changed plan", async () => {
    const task: ScheduledTask = {
      ...settings,
      id: "schedule",
      enabled: true,
      nextRun: Date.now() + 60000,
      runs: [],
    };
    useHub.getState().update({ schedules: [task] });
    const revision = scheduleRevision(task);
    useHub.getState().update({ schedules: [{ ...task, name: "电脑已修改的计划" }] });
    await expect(
      manageTaskCenter("schedule_action", { id: task.id, revision, action: "run" }),
    ).rejects.toThrow("已更新");
    expect(startScheduledTask).not.toHaveBeenCalled();
  });
  test("saving a complete mobile form clears the previous Agent's optional model fields across JSON", async () => {
    const task: ScheduledTask = {
      ...settings,
      nativeModel: "old-model",
      reasoningEffort: "high",
      id: "model-reset-plan",
      enabled: false,
      nextRun: Date.now() + 60000,
      runs: [],
    };
    useHub.getState().update({
      schedules: [task],
      detections: [{ id: "cursor", installed: true }],
    });
    const args = JSON.parse(
      JSON.stringify({
        id: task.id,
        revision: scheduleRevision(task),
        action: "save",
        draft: {
          ...settings,
          agentId: "cursor",
          nativeModel: undefined,
          reasoningEffort: undefined,
        },
      }),
    );
    await manageTaskCenter("schedule_action", args);
    const saved = useHub.getState().schedules![0];
    expect(saved.agentId).toBe("cursor");
    expect(saved.nativeModel).toBeUndefined();
    expect(saved.reasoningEffort).toBeUndefined();
    expect(saved.enabled).toBe(false);
    expect(saved.prompt).toBe(settings.prompt);
  });
  test("remote plans reject ACP custom providers before saving or creating an execution", async () => {
    useHub.getState().update({
      detections: [{ id: "cursor", installed: true }],
      profiles: [{ id: "custom", name: "自定义模型" } as any],
    });
    await expect(
      manageTaskCenter("schedule_action", {
        id: "invalid-cursor-plan",
        action: "create",
        draft: { ...settings, agentId: "cursor", profileId: "custom" },
      }),
    ).rejects.toThrow("不支持自定义模型");
    expect(saveScheduledTask).not.toHaveBeenCalled();
    expect(startScheduledTask).not.toHaveBeenCalled();
  });
  test("summary omits full prompt and revision while detail preserves the edit snapshot", () => {
    const task: ScheduledTask = {
      ...settings,
      id: "schedule",
      enabled: true,
      nextRun: 1,
      runs: [],
    };
    expect(remoteSchedule(task).prompt).toBe("");
    expect(remoteSchedule(task).revision).toBe("");
    expect(remoteSchedule(task, true).prompt).toBe(settings.prompt);
    expect(remoteSchedule(task, true).revision).toBe(scheduleRevision(task));
  });
  test("scoped cleanup rejects missing scope or stale history without falling back to clear-all", async () => {
    const task: ScheduledTask = {
      ...settings,
      id: "schedule",
      enabled: true,
      nextRun: 1,
      runs: [{ id: "boundary", sessionId: "session", started: 10, status: "completed" }],
    };
    useHub.getState().update({ schedules: [task] });
    const base = { id: task.id, revision: scheduleRevision(task), action: "clear-selected" };
    await expect(manageTaskCenter("schedule_action", base)).rejects.toThrow("请选择");
    await expect(manageTaskCenter("schedule_action", { ...base, runIds: [] })).rejects.toThrow(
      "请选择",
    );
    await expect(
      manageTaskCenter("schedule_action", {
        ...base,
        beforeRunId: "boundary",
        expectedCount: 1,
        viewRevision: "stale",
      }),
    ).rejects.toThrow("记录已变化");
    expect(clearScheduledRuns).not.toHaveBeenCalled();
    const detail = remoteSchedule(task, true);
    expect(detail.runs[0].clearable).toBe(true);
    expect(
      await manageTaskCenter("schedule_action", { ...base, runIds: ["chosen"] }),
    ).toMatchObject({ clearedRuns: 1 });
    expect(clearScheduledRuns).toHaveBeenLastCalledWith(task.id, { runIds: ["chosen"] });
    await manageTaskCenter("schedule_action", {
      ...base,
      beforeRunId: "boundary",
      expectedCount: 1,
      viewRevision: detail.viewRevision,
    });
    expect(clearScheduledRuns).toHaveBeenLastCalledWith(task.id, {
      beforeRunId: "boundary",
      expectedCount: 1,
    });
    useHub.getState().update({
      schedules: [
        {
          ...task,
          nextRun: 2,
          runs: [
            { id: "new", sessionId: "new-session", started: 11, status: "completed" },
            ...task.runs,
          ],
        },
      ],
    });
    await expect(
      manageTaskCenter("schedule_action", { ...base, runIds: ["chosen"] }),
    ).resolves.toMatchObject({ clearedRuns: 1 });
    expect(clearScheduledRuns).toHaveBeenLastCalledWith(task.id, { runIds: ["chosen"] });
  });
  test("invalid project and missing stable proposal identity are rejected", async () => {
    await expect(
      manageTaskCenter("schedule_action", {
        id: "create-request",
        action: "create",
        draft: { ...settings, workspaceId: "missing" },
      }),
    ).rejects.toThrow("项目");
    await expect(manageTaskCenter("task_inbox_submit", { draft: {} })).rejects.toThrow("请求标识");
  });
});
