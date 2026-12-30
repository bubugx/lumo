import {
  scheduleSettingsKeys as fields,
  type RemoteSchedule,
  type ScheduleSettings,
} from "@lumo/protocol/task-center";
import { scheduleExclusionsError } from "@lumo/protocol/schedule-exclusions";
import type {
  TaskInboxAction,
  TaskInboxDraft,
  TaskInboxItem,
  TaskInboxPage,
  TaskInboxProposal,
} from "@lumo/protocol/task-inbox";
import { call } from "./bridge";
import { refreshTaskInbox, taskInbox } from "./task-inbox";
import { useTeamCollaboration } from "./team-collaboration";
import { useHub } from "./store";
import {
  deleteScheduledTask,
  isScheduledTaskBusy,
  startScheduledTask,
  saveScheduledTask,
  scheduledRunResult,
  scheduledRunState,
  setScheduledTaskEnabled,
} from "./schedules";
import type { ScheduledTask } from "./types";
import { listNotificationChannels } from "./notifications";
import { remoteComposer, remoteMentionIds } from "./remote-composer";
import {
  taskTimelineReferenceCatalog,
  taskTimelineReferenceSources,
} from "./task-timeline-references";
import {
  canClearScheduledRun,
  clearScheduledRuns,
  refreshScheduledRuns,
  resolveUnacceptedScheduledRun,
  setScheduleRunRetention,
} from "./schedules";
const settings = (task: ScheduledTask): ScheduleSettings =>
  Object.fromEntries(fields.map((key) => [key, task[key]])) as ScheduleSettings;
export const scheduleRevision = (task: ScheduledTask) =>
  JSON.stringify({
    ...settings(task),
    enabled: task.enabled,
    nextRun: task.nextRun,
    latestRun: task.runs[0]?.id,
  });
const scheduleViewRevisions = new WeakMap<ScheduledTask, string>();
function scheduleViewRevision(task: ScheduledTask) {
  let revision = scheduleViewRevisions.get(task);
  if (!revision) {
    revision = crypto.randomUUID();
    scheduleViewRevisions.set(task, revision);
  }
  return revision;
}
export function remoteSchedule(task: ScheduledTask, detail = false, runOffset = 0): RemoteSchedule {
  const hub = useHub.getState();
  return {
    ...settings(task),
    viewRevision: scheduleViewRevision(task),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    runsTotal: task.runs.length,
    prompt: detail ? task.prompt : "",
    id: task.id,
    enabled: task.enabled,
    nextRun: task.nextRun,
    busy: isScheduledTaskBusy(task.id),
    revision: detail ? scheduleRevision(task) : "",
    runs: task.runs.slice(runOffset, runOffset + (detail ? 50 : 1)).map((run) => {
      const session = hub.sessions.find((s) => s.id === run.sessionId),
        state = scheduledRunState(run, session);
      return {
        id: run.id,
        sessionId: run.sessionId,
        started: run.started,
        status: state.status,
        dispatchState: state.dispatchState,
        detail: state.detail?.slice(0, 2000),
        clearable: canClearScheduledRun(run, session),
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
  const exclusionError = scheduleExclusionsError(v.exclusions);
  if (exclusionError) throw new Error(exclusionError);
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
    [v.notificationChannelIds, v.mentionIds].some(
      (ids) =>
        ids !== undefined &&
        (!Array.isArray(ids) ||
          ids.length > 100 ||
          ids.some((id) => typeof id !== "string" || id.length > 4000)),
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
  if (v.profileId && hub.agents.find((agent) => agent.id === v.agentId)?.protocol === "acp")
    throw new Error("当前执行器不支持自定义模型，请重新选择模型或执行器。");
}
const scheduleLocks = new Set<string>();
async function prepareRemoteSchedule(value: unknown) {
  validateSchedule(value);
  // Mobile sends a complete settings form. JSON omits cleared optional fields;
  // restore them before merging so the previous Agent's selection is removed.
  const draft = {
    ...value,
    nativeModel: value.nativeModel || undefined,
    reasoningEffort: value.reasoningEffort || undefined,
  };
  const hub = useHub.getState();
  if (value.notificationChannelIds?.length) {
    const channels = await listNotificationChannels();
    if (value.notificationChannelIds.some((id) => !channels.some((channel) => channel.id === id)))
      throw Error("通知渠道已变化，请重新选择执行电脑上的通知渠道。");
  }
  if (value.mentionIds !== undefined || value.prompt.trimStart().startsWith("/")) {
    const composer = await remoteComposer(hub, {
      agentId: value.agentId,
      workspaceId: value.workspaceId,
    });
    return {
      ...draft,
      mentionIds: remoteMentionIds(value.mentionIds || [], composer.catalog),
      commands: composer.commands,
    };
  }
  return draft;
}
export async function manageTaskCenter(
  method: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = await dispatchTaskCenter(method, args);
  if (method === "task_inbox_list") {
    const page = result as TaskInboxPage;
    const bindings = new Map(
      useTeamCollaboration
        .getState()
        .snapshot.bindings.map(({ localId, taskId }) => [localId, taskId]),
    );
    return {
      ...page,
      items: page.items.map((item) => {
        const collaborationTaskId = bindings.get(item.id);
        return collaborationTaskId ? { ...item, collaborationTaskId } : item;
      }),
    };
  }
  if (
    [
      "task_inbox_get",
      "task_inbox_action",
      "task_inbox_start",
      "task_inbox_update",
      "task_inbox_resource",
    ].includes(method)
  ) {
    const item = result as TaskInboxItem | undefined;
    const binding = useTeamCollaboration
      .getState()
      .snapshot.bindings.find(({ localId }) => localId === item?.id);
    if (binding && item) return { ...item, collaborationTaskId: binding.taskId };
  }
  return result;
}

async function dispatchTaskCenter(method: string, args: Record<string, unknown>): Promise<unknown> {
  if (method === "task_automation_settings") return call(method);
  if (method === "task_automation_save") return call(method, { settings: args.settings });
  if (method === "task_defaults_settings") return call(method);
  if (method === "task_defaults_save") return call(method, { settings: args.settings });
  if (method === "task_inbox_list")
    return call(method, { state: args.state, offset: args.offset, limit: 30 });
  if (method === "task_inbox_get") return taskInbox.get(String(args.id || ""));
  if (method === "task_inbox_timeline" || method === "task_inbox_note_save") {
    if (typeof args.id !== "string") throw Error("任务标识无效");
    return method === "task_inbox_timeline"
      ? call(method, { id: args.id, before: args.before })
      : call(method, { id: args.id, note: args.note });
  }
  if (method === "task_inbox_note_attachment") {
    const { id, noteId, attachmentId, offset } = args;
    if (typeof id !== "string" || typeof noteId !== "string" || typeof attachmentId !== "string")
      throw Error("任务记录附件标识无效");
    return call(method, { id, noteId, attachmentId, offset });
  }
  if (method === "task_inbox_note_catalog" || method === "task_inbox_note_mentions") {
    if (typeof args.id !== "string") throw Error("任务标识无效");
    const item = await taskInbox.get(args.id);
    if (method === "task_inbox_note_catalog") return taskTimelineReferenceCatalog(item);
    const source = taskTimelineReferenceSources(item).find((entry) => entry.id === args.sourceId);
    const { query, offset, limit } = args;
    if (
      !source ||
      typeof query !== "string" ||
      query.length > 500 ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof limit !== "number" ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw Error("引用来源或查询范围无效");
    return source.search(query, offset, limit);
  }
  if (method === "task_inbox_submit") {
    if (args.proposal) {
      const proposal = args.proposal as TaskInboxProposal;
      if (typeof proposal.idempotencyKey !== "string" || !proposal.draft)
        throw Error("任务请求无效");
      const item = await call<TaskInboxItem>(method, { proposal });
      await refreshTaskInbox();
      return item;
    }
    if (typeof args.idempotencyKey !== "string") throw new Error("缺少任务请求标识");
    return taskInbox.submit(args.draft as TaskInboxDraft, false, args.idempotencyKey);
  }
  if (method === "task_inbox_action") {
    if (args.request) {
      const request = args.request as TaskInboxAction;
      if (
        typeof request.id !== "string" ||
        !Number.isSafeInteger(request.revision) ||
        typeof request.commandId !== "string"
      )
        throw Error("任务标识、版本或操作标识无效");
      const item = await taskInbox.get(request.id);
      item.revision = request.revision;
      // Keep the displayed run as well as revision. Native actions validate both.
      item.runId = request.runId;
      return taskInbox.action(item, request);
    }
    if (typeof args.id !== "string" || !Number.isSafeInteger(args.revision))
      throw new Error("任务标识或版本无效");
    const item = await taskInbox.get(args.id);
    // Preserve caller's version: an old mobile screen must never update a new revision.
    item.revision = args.revision as number;
    if (args.action === "start") {
      const draft = args.draft as TaskInboxDraft;
      const ready =
        item.state === "pending" && (item.clarificationRequired || item.stage === "clarify")
          ? await taskInbox.update(item, "ready", draft)
          : item;
      return taskInbox.start(ready, draft);
    }
    if (args.action === "edit" || args.action === "dismiss" || args.action === "restore")
      return taskInbox.update(item, args.action, args.draft as TaskInboxDraft | undefined);
    throw new Error("任务操作无效");
  }
  if (
    method === "task_inbox_start" ||
    method === "task_inbox_update" ||
    method === "task_inbox_resource"
  ) {
    if (typeof args.id !== "string" || !Number.isSafeInteger(args.revision))
      throw Error("任务标识或版本无效");
    const item = await taskInbox.get(args.id);
    item.revision = args.revision as number;
    if (method === "task_inbox_start") return taskInbox.start(item, args.draft as TaskInboxDraft);
    if (method === "task_inbox_resource") {
      if (typeof args.sessionId !== "string" || typeof args.key !== "string")
        throw Error("关联资源无效");
      return taskInbox.resource(
        item,
        { sessionId: args.sessionId, key: args.key },
        args.remove === true,
      );
    }
    if (!["edit", "ready", "dismiss", "restore", "delete", "policy"].includes(String(args.action)))
      throw Error("任务操作无效");
    return taskInbox.update(
      item,
      args.action as "edit" | "ready" | "dismiss" | "restore" | "delete" | "policy",
      args.draft as TaskInboxDraft | undefined,
    );
  }
  if (method === "task_inbox_record") {
    const proposal = args.proposal as TaskInboxProposal | undefined;
    if (
      !proposal ||
      typeof proposal.idempotencyKey !== "string" ||
      (args.stage !== "review" && args.stage !== "done") ||
      typeof args.evidence !== "string"
    )
      throw Error("交付登记无效");
    return taskInbox.record(proposal.draft, args.stage, args.evidence, proposal.idempotencyKey);
  }
  if (method === "task_inbox_from_session") {
    const proposal = args.proposal as TaskInboxProposal | undefined;
    if (
      !proposal ||
      typeof proposal.idempotencyKey !== "string" ||
      typeof args.sessionId !== "string"
    )
      throw Error("会话关联请求无效");
    return taskInbox.fromSession(
      args.sessionId,
      proposal.draft,
      args.linked === true,
      proposal.idempotencyKey,
      typeof args.messageId === "string" ? args.messageId : undefined,
    );
  }
  if (method === "task_inbox_resources") {
    if (typeof args.id !== "string") throw Error("任务标识无效");
    await taskInbox.get(args.id);
    return call(method, { id: args.id });
  }
  const hub = useHub.getState();
  if (method === "schedule_channels")
    return (await listNotificationChannels()).map(({ id, name, kind, enabled }) => ({
      id,
      name,
      kind,
      enabled,
    }));
  if (method === "schedule_preferences") {
    if (args.days !== undefined) await setScheduleRunRetention(Number(args.days));
    return { days: useHub.getState().scheduleRunRetentionDays ?? 30 };
  }
  if (method === "schedule_refresh") {
    await refreshScheduledRuns();
    return { ok: true };
  }
  if (method === "schedule_list") {
    const offset = Number(args.offset || 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
      throw new Error("分页位置无效");
    const tasks = [...(hub.schedules || [])].sort(
      (a, b) => Number(b.enabled) - Number(a.enabled) || a.nextRun - b.nextRun,
    );
    return {
      items: tasks.slice(offset, offset + 30).map((task) => ({
        ...remoteSchedule(task),
        ...(args.preview === true
          ? {
              prompt: task.prompt.slice(0, 800),
              promptTruncated: task.prompt.length > 800,
              revision: scheduleViewRevision(task),
            }
          : {}),
      })),
      total: tasks.length,
    };
  }
  const task = hub.schedules?.find((t) => t.id === args.id);
  if (method === "schedule_runs") {
    const offset = Number(args.offset || 0);
    if (!task || !Number.isSafeInteger(offset) || offset < 0) throw Error("运行记录分页无效");
    return {
      items: remoteSchedule(task, true, offset).runs,
      total: task.runs.length,
      viewRevision: scheduleViewRevision(task),
    };
  }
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
      const prepared = await prepareRemoteSchedule(args.draft);
      const id =
        typeof args.id === "string" && /^[a-zA-Z0-9_-]{10,100}$/.test(args.id)
          ? args.id
          : undefined;
      if (!id) throw new Error("缺少计划请求标识");
      if (task) {
        const draft = prepared;
        if (!fields.every((key) => JSON.stringify(task[key]) === JSON.stringify(draft[key])))
          throw new Error("该计划请求标识已用于不同内容，请重新打开计划");
        // The previous IPC may have failed after the renderer adopted the
        // draft. A retry must confirm durability before returning success.
        await hub.save();
        return remoteSchedule(task, true);
      }
      const created: ScheduledTask = {
        ...prepared,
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
    const runIds =
      args.action === "clear-selected" &&
      args.beforeRunId === undefined &&
      Array.isArray(args.runIds) &&
      args.runIds.length &&
      args.runIds.every((id) => typeof id === "string" && id.length > 0)
        ? args.runIds
        : undefined;
    // Explicit run IDs stay scoped to this schedule even when its other runs change.
    if (
      !task ||
      (!runIds &&
        args.revision !== scheduleRevision(task) &&
        args.revision !== scheduleViewRevisions.get(task))
    )
      throw new Error("计划已更新，请重新打开后操作");
    if (args.action === "save") {
      const draft = await prepareRemoteSchedule(args.draft);
      await saveScheduledTask({ ...task, ...draft }, task);
    } else if (args.action === "toggle")
      await setScheduledTaskEnabled(
        task.id,
        typeof args.enabled === "boolean" ? args.enabled : !task.enabled,
      );
    else if (args.action === "delete") {
      await deleteScheduledTask(task.id);
      return { deleted: true };
    } else if (args.action === "run") {
      await startScheduledTask(task.id);
    } else if (args.action === "clear") {
      await clearScheduledRuns(task.id);
    } else if (args.action === "clear-selected") {
      let removed: number;
      if (runIds) {
        removed = await clearScheduledRuns(task.id, { runIds });
      } else if (
        args.runIds === undefined &&
        typeof args.beforeRunId === "string" &&
        args.beforeRunId &&
        typeof args.expectedCount === "number" &&
        Number.isSafeInteger(args.expectedCount) &&
        args.expectedCount > 0
      ) {
        if (args.viewRevision !== scheduleViewRevision(task))
          throw Error("执行记录已变化，请重新打开详情。");
        removed = await clearScheduledRuns(task.id, {
          beforeRunId: args.beforeRunId,
          expectedCount: args.expectedCount,
        });
      } else throw Error("请选择要清理的执行记录。");
      return {
        ...remoteSchedule(
          useHub.getState().schedules!.find((item) => item.id === task.id)!,
          true,
        ),
        clearedRuns: removed,
      };
    } else if (args.action === "resolve") {
      if (typeof args.runId !== "string") throw Error("请选择需要核对的运行记录。");
      await resolveUnacceptedScheduledRun(task.id, args.runId);
    } else throw new Error("计划操作无效");
    return remoteSchedule(
      useHub.getState().schedules!.find((t) => t.id === task.id)!,
      true,
    );
  } finally {
    scheduleLocks.delete(key);
  }
}
