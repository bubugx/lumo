import {
  scheduleSettingsKeys as fields,
  type RemoteSchedule,
  type ScheduleSettings,
} from "@lumo/protocol/task-center";
import type { TaskInboxDraft } from "@lumo/protocol/task-inbox";
import { call } from "./bridge";
import { taskInbox } from "./task-inbox";
import { useHub } from "./store";
import {
  deleteScheduledTask,
  isScheduledTaskBusy,
  runScheduledTask,
  saveScheduledTask,
  scheduledRunResult,
  scheduledRunState,
  setScheduledTaskEnabled,
} from "./schedules";
import type { ScheduledTask } from "./types";
const settings = (task: ScheduledTask): ScheduleSettings =>
  Object.fromEntries(fields.map((key) => [key, task[key]])) as ScheduleSettings;
export const scheduleRevision = (task: ScheduledTask) =>
  JSON.stringify({
    ...settings(task),
    enabled: task.enabled,
    nextRun: task.nextRun,
    latestRun: task.runs[0]?.id,
  });
export function remoteSchedule(task: ScheduledTask, detail = false): RemoteSchedule {
  const hub = useHub.getState();
  return {
    ...settings(task),
    prompt: detail ? task.prompt : "",
    id: task.id,
    enabled: task.enabled,
    nextRun: task.nextRun,
    busy: isScheduledTaskBusy(task.id),
    revision: detail ? scheduleRevision(task) : "",
    runs: task.runs.slice(0, detail ? 50 : 1).map((run) => {
      const session = hub.sessions.find((s) => s.id === run.sessionId),
        state = scheduledRunState(run, session);
      return {
        id: run.id,
        sessionId: run.sessionId,
        started: run.started,
        status: state.status,
        dispatchState: state.dispatchState,
        detail: state.detail?.slice(0, 2000),
        resultAvailable: !!(run.result || scheduledRunResult(session)),
      };
    }),
  };
}
function validateSchedule(value: unknown): asserts value is ScheduleSettings {
  if (!value || typeof value !== "object") throw new Error("计划内容无效");
  const v = value as ScheduleSettings;
  if (Object.keys(value).some((key) => !fields.includes(key as (typeof fields)[number])))
    throw new Error("计划包含未支持的字段");
  if (
    ![v.name, v.prompt, v.workspaceId, v.agentId, v.profileId, v.time].every(
      (x) => typeof x === "string",
    ) ||
    v.name.length > 160 ||
    v.prompt.length > 64000 ||
    !["ask", "auto", "full"].includes(v.permissionMode) ||
    (v.outputTarget !== undefined && !["result", "task-inbox"].includes(v.outputTarget)) ||
    [v.nativeModel, v.reasoningEffort].some(
      (value) => value !== undefined && (typeof value !== "string" || value.length > 250),
    ) ||
    !["once", "daily", "weekdays", "weekly", "monthly", "interval"].includes(v.frequency) ||
    (v.weekdays !== undefined &&
      (!Array.isArray(v.weekdays) ||
        v.weekdays.some((x) => !Number.isInteger(x) || x < 0 || x > 6)))
  )
    throw new Error("计划名称、说明、执行权限或时间配置无效");
  const hub = useHub.getState();
  if (v.workspaceId && !hub.workspaces.some((w) => w.id === v.workspaceId && !w.hidden))
    throw new Error("执行项目已移除");
  if (!hub.detections.some((d) => d.id === v.agentId && d.installed))
    throw new Error("执行器不可用");
  if (v.profileId && !hub.profiles.some((p) => p.id === v.profileId))
    throw new Error("模型配置已移除");
}
const scheduleLocks = new Set<string>();
export async function manageTaskCenter(
  method: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (method === "task_inbox_list")
    return call(method, { state: args.state, offset: args.offset, limit: 30 });
  if (method === "task_inbox_get") return taskInbox.get(String(args.id || ""));
  if (method === "task_inbox_submit") {
    if (typeof args.idempotencyKey !== "string") throw new Error("缺少任务请求标识");
    return taskInbox.submit(args.draft as TaskInboxDraft, false, args.idempotencyKey);
  }
  if (method === "task_inbox_action") {
    if (typeof args.id !== "string" || !Number.isSafeInteger(args.revision))
      throw new Error("任务标识或版本无效");
    const item = await taskInbox.get(args.id);
    // Preserve caller's version: an old mobile screen must never update a new revision.
    item.revision = args.revision as number;
    if (args.action === "start") return taskInbox.start(item, args.draft as TaskInboxDraft);
    if (args.action === "edit" || args.action === "dismiss" || args.action === "restore")
      return taskInbox.update(item, args.action, args.draft as TaskInboxDraft | undefined);
    throw new Error("任务操作无效");
  }
  const hub = useHub.getState();
  if (method === "schedule_list") {
    const offset = Number(args.offset || 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
      throw new Error("分页位置无效");
    const tasks = [...(hub.schedules || [])].sort(
      (a, b) => Number(b.enabled) - Number(a.enabled) || a.nextRun - b.nextRun,
    );
    return {
      items: tasks.slice(offset, offset + 30).map((task) => remoteSchedule(task)),
      total: tasks.length,
    };
  }
  const task = hub.schedules?.find((t) => t.id === args.id);
  if (method === "schedule_get") {
    if (!task) throw new Error("计划已移除");
    return remoteSchedule(task, true);
  }
  if (method === "schedule_result") {
    const run = task?.runs.find((r) => r.id === args.runId);
    if (!run) throw new Error("运行记录已移除");
    const result =
      run.result || scheduledRunResult(hub.sessions.find((s) => s.id === run.sessionId));
    const offset = Number(args.offset || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("结果位置无效");
    return {
      text: result?.text.slice(offset, offset + 16000) || "",
      nextOffset: result && result.text.length > offset + 16000 ? offset + 16000 : null,
      files: result?.files.slice(0, 100) || [],
      sessionId: run.sessionId,
      ...scheduledRunState(
        run,
        hub.sessions.find((s) => s.id === run.sessionId),
      ),
    };
  }
  if (method !== "schedule_action") throw new Error("任务中心操作无效");
  const key = String(args.id || "create");
  if (scheduleLocks.has(key)) throw new Error("计划正在处理，请稍候");
  scheduleLocks.add(key);
  try {
    if (args.action === "create") {
      validateSchedule(args.draft);
      const id =
        typeof args.id === "string" && /^[a-zA-Z0-9_-]{10,100}$/.test(args.id)
          ? args.id
          : undefined;
      if (!id) throw new Error("缺少计划请求标识");
      if (task) {
        const draft = args.draft;
        if (!fields.every((key) => JSON.stringify(task[key]) === JSON.stringify(draft[key])))
          throw new Error("该计划请求标识已用于不同内容，请重新打开计划");
        // The previous IPC may have failed after the renderer adopted the
        // draft. A retry must confirm durability before returning success.
        await hub.save();
        return remoteSchedule(task, true);
      }
      const created: ScheduledTask = {
        ...args.draft,
        id,
        enabled: true,
        nextRun: 0,
        runs: [],
      };
      await saveScheduledTask(created);
      return remoteSchedule(
        useHub.getState().schedules!.find((t) => t.id === created.id)!,
        true,
      );
    }
    if (!task || args.revision !== scheduleRevision(task))
      throw new Error("计划已更新，请重新打开后操作");
    if (args.action === "save") {
      validateSchedule(args.draft);
      await saveScheduledTask({ ...task, ...args.draft }, task);
    } else if (args.action === "toggle") await setScheduledTaskEnabled(task.id, !task.enabled);
    else if (args.action === "delete") {
      await deleteScheduledTask(task.id);
      return { deleted: true };
    } else if (args.action === "run") {
      if (isScheduledTaskBusy(task.id)) throw new Error("计划仍在执行或排队");
      await runScheduledTask(task.id, true);
    } else throw new Error("计划操作无效");
    return remoteSchedule(
      useHub.getState().schedules!.find((t) => t.id === task.id)!,
      true,
    );
  } finally {
    scheduleLocks.delete(key);
  }
}
