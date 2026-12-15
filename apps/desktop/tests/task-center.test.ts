import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useHub } from "../src/lib/store";
import { manageTaskCenter, remoteSchedule, scheduleRevision } from "../src/lib/task-center";
import { saveScheduledTask, runScheduledTask } from "../src/lib/schedules";
import type { ScheduledTask } from "../src/lib/types";
vi.mock("../src/lib/schedules", () => ({
  isScheduledTaskBusy: () => false,
  scheduledRunResult: () => undefined,
  scheduledRunState: (run: { status: string }) => ({ status: run.status }),
  saveScheduledTask: vi.fn(async (task: ScheduledTask) => {
    const hub = useHub.getState();
    hub.update({ schedules: [...(hub.schedules || []).filter((t) => t.id !== task.id), task] });
  }),
  runScheduledTask: vi.fn(async () => {}),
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
    expect(runScheduledTask).not.toHaveBeenCalled();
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
