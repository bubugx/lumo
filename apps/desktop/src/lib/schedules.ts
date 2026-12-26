import type { ExecutionView } from "./host-execution";
import type { ScheduledTask, Session } from "./types";
import { useHub, syncHostProjection } from "./store";
import { normalizePermissionMode } from "./permission-preferences";
import { sessionBusy } from "./sessions";
import { uid, errorText, call, desktop } from "./bridge";
import { messageArtifacts } from "./message-artifacts";
import { messageText } from "./message-text";
import { flushScheduledNotifications } from "./schedule-notifications";
import { taskInboxOutputInstruction } from "@lumo/protocol/task-center";
import { scheduleExclusionEnd, scheduleExclusionsError } from "@lumo/protocol/schedule-exclusions";
type ScheduleTiming = Pick<
  ScheduledTask,
  "frequency" | "time" | "intervalMinutes" | "weekdays" | "monthDay" | "exclusions"
>;
function nextCalendarOccurrence(
  task: Pick<ScheduledTask, "frequency" | "time" | "intervalMinutes" | "weekdays" | "monthDay">,
  after = Date.now(),
): number {
  if (
    !Number.isFinite(after) ||
    !["once", "daily", "weekdays", "weekly", "monthly", "interval"].includes(task.frequency)
  )
    return NaN;
  if (task.frequency === "once") return new Date(task.time).getTime();
  if (task.frequency === "interval")
    return Number.isFinite(task.intervalMinutes) && task.intervalMinutes >= 1
      ? after + task.intervalMinutes * 60000
      : NaN;
  const [hours, minutes] = task.time.split(":").map(Number);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  )
    return NaN;
  if (
    task.frequency === "weekly" &&
    (!task.weekdays?.length ||
      task.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
  )
    return NaN;
  if (task.frequency === "monthly") {
    if (!Number.isInteger(task.monthDay) || task.monthDay! < 1 || task.monthDay! > 31) return NaN;
    // A missing day (e.g. February 31) runs on that month's last day.
    const base = new Date(after);
    for (let offset = 0; offset < 2; offset++) {
      const next = new Date(base.getFullYear(), base.getMonth() + offset + 1, 0, hours, minutes);
      next.setDate(Math.min(task.monthDay!, next.getDate()));
      if (next.getTime() > after) return next.getTime();
    }
    return NaN;
  }
  const next = new Date(after);
  next.setHours(hours, minutes, 0, 0);
  if (next.getTime() <= after) next.setDate(next.getDate() + 1);
  while (
    (task.frequency === "weekdays" && [0, 6].includes(next.getDay())) ||
    (task.frequency === "weekly" && !task.weekdays!.includes(next.getDay()))
  )
    next.setDate(next.getDate() + 1);
  return next.getTime();
}
export function nextOccurrence(task: ScheduleTiming, after = Date.now()): number {
  if (scheduleExclusionsError(task.exclusions)) return NaN;
  let next = nextCalendarOccurrence(task, after);
  // shortcut: cap at 4096 blocked windows; use a recurrence solver if finer calendars need more.
  for (let attempt = 0; attempt < 4096 && Number.isFinite(next); attempt++) {
    const end = scheduleExclusionEnd(task.exclusions, next);
    if (end === undefined) return next;
    if (task.frequency === "once") return NaN;
    next =
      task.frequency === "interval"
        ? next +
          Math.max(1, Math.ceil((end - next) / (task.intervalMinutes * 60000))) *
            task.intervalMinutes *
            60000
        : nextCalendarOccurrence(task, end - 1);
  }
  return NaN;
}
const running = new Set<string>();
type Run = ScheduledTask["runs"][number];
export type ScheduleRunCleanup =
  { runIds: readonly string[] } | { beforeRunId: string; expectedCount: number };
const terminal = (status: string) => ["completed", "error", "cancelled"].includes(status);
// finishedAt comes from the done event; runId and renderer-side errors alone
// cannot prove native acceptance or termination after an ambiguous IPC failure.
function scheduledReply(session?: Session) {
  // Each occurrence creates an empty Session. Scope evidence to its first turn;
  // later user turns cannot resolve an ambiguous scheduled dispatch.
  const messages = session?.messages || [];
  let users = 0;
  const first = messages.find((m) => {
    if (m.role === "user") users++;
    return users < 2 && m.role === "assistant";
  });
  return first?.runId
    ? messages
        .filter((m) => m.role === "assistant" && m.runId === first.runId && !m.segmentClosed)
        .at(-1) || first
    : first;
}
export function scheduledRunMessages(session?: Session) {
  let users = 0;
  return (session?.messages || []).filter((message) => {
    if (message.role === "user") users++;
    return users < 2;
  });
}
/** Only the scheduled turn contributes delivery. Later manual turns in legacy
 * records must not overwrite its answer or files. */
export function scheduledRunResult(session?: Session): Run["result"] {
  const reply = scheduledReply(session);
  if (!reply) return undefined;
  const turn = [];
  for (const message of scheduledRunMessages(session)) {
    if (message.role === "assistant" && (!reply.runId || message.runId === reply.runId))
      turn.push(message);
  }
  const files = new Map(turn.flatMap(messageArtifacts).map((file) => [file.path, file]));
  return {
    text: messageText(
      reply.blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n\n"),
    ),
    finishedAt: reply.finishedAt,
    files: [...files.values()],
  };
}
function confirmedStatus(session?: Session) {
  // A completed iteration is not the outcome of the goal/loop itself.
  const reply = scheduledReply(session);
  if (session?.execution || reply?.executionId) return undefined;
  return reply?.finishedAt && !reply.segmentClosed && terminal(reply.status || "")
    ? reply.status
    : undefined;
}

export function scheduledRunState(
  run: Run,
  session?: Session,
): Pick<Run, "status" | "dispatchState" | "detail"> {
  // A later manual conversation turn must not rewrite the scheduled result.
  if (terminal(run.status) && !run.dispatchState) return { status: run.status, detail: run.detail };
  if (session && (sessionBusy(session) || session.queuedMessages?.some((m) => m.hostQueued)))
    return {
      status: session.status === "approval" ? "approval" : "thinking",
      dispatchState: run.dispatchState,
      detail: run.detail,
    };
  const status = confirmedStatus(session);
  if (status) return { status, detail: run.dispatchState ? undefined : run.detail };
  return {
    status: run.status,
    dispatchState: run.dispatchState,
    detail: run.detail,
  };
}
export function isScheduledTaskBusy(id: string) {
  const s = useHub.getState();
  return (
    running.has(id) ||
    s.sessions.some(
      (t) => t.scheduleId === id && (sessionBusy(t) || t.queuedMessages?.some((m) => m.hostQueued)),
    ) ||
    !!s.schedules
      ?.find((t) => t.id === id)
      ?.runs.some(
        (r) =>
          r.dispatchState === "unknown" &&
          scheduledRunState(
            r,
            s.sessions.find((t) => t.id === r.sessionId),
          ).dispatchState === "unknown",
      )
  );
}
const fields = [
  "outputTarget",
  "notificationChannelIds",
  "name",
  "prompt",
  "mentionIds",
  "commands",
  "agentId",
  "profileId",
  "nativeModel",
  "reasoningEffort",
  "workspaceId",
  "permissionMode",
  "frequency",
  "time",
  "intervalMinutes",
  "weekdays",
  "monthDay",
  "exclusions",
] as const;
export async function saveScheduledTask(draft: ScheduledTask, original?: ScheduledTask) {
  const s = useHub.getState();
  const latest = s.schedules?.find((t) => t.id === draft.id);
  if (original && !latest) throw new Error("计划已删除，请关闭编辑窗口");
  if (!original && latest) throw new Error("计划已存在，请重新打开编辑");
  const value = {
    ...(latest || draft),
    permissionMode: normalizePermissionMode((latest || draft).permissionMode),
  };
  for (const field of fields) {
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    if (original && same(draft[field], original[field])) continue;
    if (original && !same(latest![field], original[field]) && !same(latest![field], draft[field]))
      throw new Error(`配置 ${field} 已被修改，请重新打开编辑`);
    Object.assign(value, { [field]: draft[field] });
  }
  value.permissionMode = normalizePermissionMode(value.permissionMode);
  const exclusionError = scheduleExclusionsError(value.exclusions);
  if (exclusionError) throw new Error(exclusionError);
  if (value.outputTarget !== undefined && !["result", "task-inbox"].includes(value.outputTarget))
    throw new Error("输出目标无效，请重新选择");
  if (value.notificationChannelIds !== undefined) {
    if (
      !Array.isArray(value.notificationChannelIds) ||
      value.notificationChannelIds.length > 100 ||
      value.notificationChannelIds.some((id) => typeof id !== "string" || !id || id.length > 128)
    )
      throw new Error("通知渠道配置无效，请重新选择接收渠道");
    value.notificationChannelIds = [...new Set(value.notificationChannelIds)];
  }
  if (!value.name.trim() || !value.prompt.trim() || !value.agentId)
    throw new Error("请填写任务名称、指令并选择 Agent");
  if (
    value.frequency === "interval" &&
    (!Number.isFinite(value.intervalMinutes) || value.intervalMinutes < 1)
  )
    throw new Error("间隔必须是至少 1 分钟的有限数字");
  const calendarChanged =
    !latest ||
    value.frequency !== latest.frequency ||
    JSON.stringify(value.weekdays) !== JSON.stringify(latest.weekdays) ||
    value.monthDay !== latest.monthDay ||
    (value.frequency === "interval"
      ? value.intervalMinutes !== latest.intervalMinutes
      : value.time !== latest.time);
  if (calendarChanged || JSON.stringify(value.exclusions) !== JSON.stringify(latest?.exclusions)) {
    const after =
      !calendarChanged && value.frequency === "interval" && latest!.nextRun > Date.now()
        ? latest!.nextRun - value.intervalMinutes * 60000
        : Date.now();
    const next = nextOccurrence(value, after);
    if (!Number.isFinite(new Date(next).getTime()) || next <= Date.now())
      throw new Error(
        value.exclusions?.length
          ? "未找到符合禁用规则的未来执行时间，请缩小禁用范围或调整执行时间。"
          : "请选择有效的未来执行时间",
      );
    value.nextRun = next;
    value.lastTriggeredAt = undefined;
  }
  s.update({
    schedules: [
      ...(s.schedules || []).filter((t) => t.id !== value.id),
      { ...value, updatedAt: Date.now() },
    ],
  });
  await persistPlan();
}
async function persistPlan() {
  try {
    await useHub.getState().save();
  } catch (e) {
    throw new Error(`保存未确认：${errorText(e)}。请重试保存，勿重复运行任务。`);
  }
}
export async function setScheduledTaskEnabled(id: string, enabled: boolean) {
  const s = useHub.getState();
  const task = s.schedules?.find((t) => t.id === id);
  if (!task) throw new Error("计划不存在");
  let value = { ...task, enabled };
  if (enabled && !task.enabled) {
    const exclusionError = scheduleExclusionsError(task.exclusions);
    if (exclusionError) throw new Error(exclusionError);
    const nextRun =
      task.frequency === "once"
        ? Math.ceil(
            Math.max(Number.isFinite(task.nextRun) ? task.nextRun : 0, Date.now() + 60000) / 60000,
          ) * 60000
        : nextOccurrence(task);
    if (!Number.isFinite(new Date(nextRun).getTime()))
      throw new Error("执行时间无效，请先编辑计划");
    if (scheduleExclusionEnd(task.exclusions, nextRun) !== undefined)
      throw new Error("执行时间落在禁用时间内，请先编辑计划。");
    const local = new Date(nextRun - new Date(nextRun).getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    value = {
      ...value,
      nextRun,
      time: task.frequency === "once" ? local : task.time,
      lastTriggeredAt: undefined,
    };
  }
  s.update({ schedules: s.schedules!.map((t) => (t.id === id ? value : t)) });
  await persistPlan();
}
export async function deleteScheduledTask(id: string) {
  const s = useHub.getState();
  if (isScheduledTaskBusy(id))
    throw new Error("任务正在执行、排队或待核对，请到原会话停止或核对后删除");
  s.update({ schedules: (s.schedules || []).filter((t) => t.id !== id) });
  await persistPlan();
}
export function canClearScheduledRun(run: Run, session?: Session) {
  if (
    session &&
    (sessionBusy(session) || session.queuedMessages?.some((message) => message.hostQueued))
  )
    return false;
  const state = scheduledRunState(run, session);
  return (
    state.dispatchState !== "unknown" &&
    (terminal(state.status) || state.dispatchState === "not-started")
  );
}
export async function clearScheduledRuns(
  id: string,
  scope: number | ScheduleRunCleanup = Infinity,
) {
  const s = useHub.getState();
  const task = s.schedules?.find((task) => task.id === id);
  if (!task) throw Error("计划不存在");
  const sessions = new Map(s.sessions.map((session) => [session.id, session]));
  const range = typeof scope !== "number" && "beforeRunId" in scope ? scope : undefined;
  const boundary = range ? task.runs.findIndex((run) => run.id === range.beforeRunId) : 0;
  if (boundary === -1) throw Error("分界记录已移除，请重新选择。");
  const selected = typeof scope !== "number" && "runIds" in scope ? new Set(scope.runIds) : null;
  const runs = task.runs.filter((run, index) => {
    const matches =
      typeof scope === "number" ? run.started < scope : (selected?.has(run.id) ?? index > boundary);
    return !matches || !canClearScheduledRun(run, sessions.get(run.sessionId));
  });
  const removed = task.runs.length - runs.length;
  if (range && removed !== range.expectedCount) throw Error("可清理的记录已变化，请重新选择范围。");
  if (removed)
    s.update({
      schedules: s.schedules!.map((task) => (task.id === id ? { ...task, runs } : task)),
    });
  if (removed || typeof scope !== "number") {
    try {
      await persistPlan();
    } catch (error) {
      // Restore the selection for retry if no other writer has changed its record list.
      const latest = useHub.getState();
      if (removed && typeof scope !== "number" && latest.schedules) {
        latest.update({
          schedules: latest.schedules.map((entry) =>
            entry.id === id && entry.runs === runs ? { ...entry, runs: task.runs } : entry,
          ),
        });
      }
      throw error;
    }
  }
  return removed;
}
let lastRetentionCleanup = 0;
export async function cleanExpiredScheduledRuns(now = Date.now()) {
  const s = useHub.getState();
  const days = s.scheduleRunRetentionDays ?? 30;
  if (!days || now - lastRetentionCleanup < 3600000) return;
  const before = now - days * 86400000;
  const sessions = new Map(s.sessions.map((session) => [session.id, session]));
  const schedules = (s.schedules || []).map((task) => ({
    ...task,
    runs: task.runs.filter(
      (run) => run.started >= before || !canClearScheduledRun(run, sessions.get(run.sessionId)),
    ),
  }));
  if (schedules.some((task, index) => task.runs.length !== s.schedules![index].runs.length)) {
    s.update({ schedules });
    await persistPlan();
  }
  lastRetentionCleanup = now;
}
export async function setScheduleRunRetention(days: number) {
  if (![0, 7, 30, 90].includes(days)) throw Error("记录保留时间无效");
  useHub.getState().update({ scheduleRunRetentionDays: days });
  await persistPlan();
  lastRetentionCleanup = 0;
  await cleanExpiredScheduledRuns();
}
function updateRun(id: string, runId: string, patch: Partial<Run>) {
  const s = useHub.getState();
  s.update({
    schedules: (s.schedules || []).map((t) =>
      t.id === id
        ? {
            ...t,
            runs: t.runs.map((r) => (r.id === runId ? { ...r, ...patch } : r)),
          }
        : t,
    ),
  });
}
export async function reconcileScheduledRuns() {
  // A request ID is generated before IPC. Only a terminal durable receipt can
  // resolve an ambiguous launch; a missing receipt must remain unknown.
  let receiptChanged = false;
  if (desktop) {
    const snapshot = useHub.getState();
    let views: ExecutionView[] | undefined;
    for (const task of snapshot.schedules || [])
      for (const run of task.runs) {
        if (run.dispatchState !== "unknown" || running.has(task.id)) continue;
        const session = snapshot.sessions.find((t) => t.id === run.sessionId);
        const executionId = session?.execution?.id || scheduledReply(session)?.executionId;
        if (session && executionId) {
          views ??= await call<ExecutionView[]>("host_execution_list");
          const view = Array.isArray(views)
            ? views.find((v) => v.id === executionId && v.sessionId === session.id)
            : undefined;
          const status =
            (view?.lifecycle || view?.execution?.status) === "complete"
              ? "completed"
              : (view?.lifecycle || view?.execution?.status) === "error"
                ? "error"
                : ["paused", "cleared"].includes(view?.lifecycle || view?.execution?.status || "")
                  ? "cancelled"
                  : (view?.lifecycle || view?.execution?.status) === "blocked"
                    ? "idle"
                    : undefined;
          const latest = useHub.getState().sessions.find((t) => t.id === run.sessionId);
          if (
            status &&
            latest &&
            (latest.execution?.id || scheduledReply(latest)?.executionId) === executionId &&
            !sessionBusy(latest) &&
            !latest.queuedMessages?.some((m) => m.hostQueued)
          ) {
            updateRun(task.id, run.id, {
              status,
              dispatchState: undefined,
              resolution: {
                source: "execution",
                id: executionId,
                state: view?.lifecycle || view?.execution?.status || "unknown",
                revision: view?.revision,
              },
              detail:
                status === "completed" ? undefined : "持续任务已停止或等待处理，请查看执行详情。",
            });
            receiptChanged = true;
          }
          continue;
        }
        const runId = scheduledReply(session)?.runId;
        if (
          !runId ||
          !session ||
          sessionBusy(session) ||
          session.queuedMessages?.some((m) => m.hostQueued)
        )
          continue;
        const receipt = await call<{
          commandId: string;
          sessionId: string;
          updatedAt?: number;
          status: string;
          result?: { reason?: string };
        } | null>("host_command_receipt", { commandId: runId });
        const status =
          receipt?.status === "succeeded"
            ? "completed"
            : receipt?.status === "failed"
              ? "error"
              : ["cancelled", "interrupted"].includes(receipt?.status || "")
                ? "cancelled"
                : undefined;
        // Recheck after the native read: do not overwrite a newer live projection.
        const latest = useHub.getState().sessions.find((t) => t.id === run.sessionId);
        if (
          status &&
          receipt?.commandId === runId &&
          receipt?.sessionId === run.sessionId &&
          latest &&
          scheduledReply(latest)?.runId === runId &&
          !sessionBusy(latest) &&
          !latest.queuedMessages?.some((m) => m.hostQueued)
        ) {
          updateRun(task.id, run.id, {
            status,
            dispatchState: undefined,
            detail: receipt?.result?.reason,
            resolution: {
              source: "command",
              id: runId,
              state: receipt!.status,
              at: receipt!.updatedAt,
            },
          });
          receiptChanged = true;
        }
      }
  }
  const s = useHub.getState();
  let changed = receiptChanged;
  if (!s.schedules?.some((task) => task.runs.length)) return;
  const sessions = new Map<string, Session>();
  for (const session of s.sessions) {
    if (!sessions.has(session.id)) sessions.set(session.id, session);
  }
  const schedules = s.schedules.map((t) => ({
    ...t,
    runs: t.runs.map((r) => {
      const session = sessions.get(r.sessionId);
      const state = scheduledRunState(r, session);
      const result =
        r.result ||
        (!state.dispatchState && terminal(state.status) ? scheduledRunResult(session) : undefined);
      if (
        r.status === state.status &&
        r.dispatchState === state.dispatchState &&
        r.detail === state.detail &&
        r.result === result
      )
        return r;
      changed = true;
      return { ...r, ...state, result, dispatchState: state.dispatchState };
    }),
  }));
  if (changed) {
    s.update({ schedules });
    await persistPlan();
  }
}
/** User-requested recovery first consumes the durable event outbox, so a
 * dropped completion notification cannot leave a stale thinking projection. */
export async function refreshScheduledRuns() {
  if (desktop) await syncHostProjection();
  await reconcileScheduledRuns();
}
/** Explicit recovery only: fence a never-accepted session before releasing
 * exclusion. A read returning no receipt is deliberately insufficient. */
export async function resolveUnacceptedScheduledRun(id: string, runId: string) {
  if (!desktop) throw new Error("请在桌面应用中核对宿主派发记录");
  if (running.has(id)) throw new Error("仍在启动中，请稍后核对");
  await refreshScheduledRuns();
  const s = useHub.getState();
  const run = s.schedules?.find((t) => t.id === id)?.runs.find((r) => r.id === runId);
  if (!run || run.dispatchState !== "unknown") return;
  const session = s.sessions.find((t) => t.id === run.sessionId);
  if (session && (sessionBusy(session) || session.queuedMessages?.some((m) => m.hostQueued)))
    throw new Error("任务仍在执行或排队，请先在执行详情中停止并核对");
  running.add(id);
  try {
    const proof = await call<{
      sessionId: string;
      status: string;
      sealedAt: number;
    }>("host_schedule_seal_unaccepted", { sessionId: run.sessionId });
    if (proof?.sessionId !== run.sessionId || proof.status !== "not-started" || !proof.sealedAt)
      throw new Error("宿主未返回有效的封存回执，继续保留待核对");
    updateRun(id, runId, {
      status: "idle",
      dispatchState: "not-started",
      resolution: {
        source: "dispatch-seal",
        id: run.sessionId,
        state: "not-started",
        at: proof.sealedAt,
      },
      detail: `宿主已确认无接纳记录并封存旧执行上下文（${new Date(proof.sealedAt).toLocaleString("zh-CN")}）。本次触发不会补发；可手动运行新一轮或删除计划。`,
    });
    await persistPlan();
  } finally {
    running.delete(id);
  }
}
export async function runScheduledTask(
  id: string,
  manual = false,
  submission?: { resolve: () => void; reject: (error: unknown) => void },
) {
  const s = useHub.getState();
  const task = s.schedules?.find((t) => t.id === id);
  if (!task || isScheduledTaskBusy(id)) {
    submission?.reject(new Error(task ? "计划仍在执行或排队" : "计划不存在"));
    return;
  }
  if (!manual && (!task.enabled || !Number.isFinite(task.nextRun) || task.nextRun > Date.now()))
    return;
  running.add(id);
  if (!manual) {
    const now = Date.now();
    const invalid = scheduleExclusionsError(task.exclusions);
    if (
      invalid ||
      scheduleExclusionEnd(task.exclusions, task.nextRun) !== undefined ||
      scheduleExclusionEnd(task.exclusions, now) !== undefined
    ) {
      const step = task.intervalMinutes * 60000;
      const after =
        task.frequency === "interval"
          ? task.nextRun + Math.floor((now - task.nextRun) / step) * step
          : now;
      const nextRun = invalid ? NaN : nextOccurrence(task, after);
      s.update({
        schedules: s.schedules!.map((t) =>
          t.id === id
            ? {
                ...t,
                nextRun: Number.isFinite(nextRun) ? nextRun : 0,
                enabled: task.frequency !== "once" && Number.isFinite(nextRun),
              }
            : t,
        ),
      });
      try {
        await persistPlan();
        if (invalid || (!Number.isFinite(nextRun) && task.frequency !== "once"))
          useHub
            .getState()
            .notify(
              `定时任务「${task.name}」已暂停：${invalid || "未找到符合禁用规则的下一次执行时间，请调整规则。"}`,
            );
      } catch (error) {
        useHub.getState().notify(errorText(error));
      } finally {
        running.delete(id);
      }
      return;
    }
  }
  const permissionMode = normalizePermissionMode(task.permissionMode);
  const session: Session = {
    id: uid(),
    workspaceId: task.workspaceId,
    name: task.name,
    scheduleId: id,
    agentId: task.agentId,
    profileId: task.profileId,
    nativeModel: task.profileId ? undefined : task.nativeModel,
    reasoningEffort: task.reasoningEffort,
    mode: "single",
    roleIds: [],
    permissionMode,
    nativeIds: {},
    messages: [],
    status: "idle",
    created: Date.now(),
  };
  const run: Run = {
    notification: {
      channelIds: [...new Set(task.notificationChannelIds || [])],
      state: "pending",
    },
    id: uid(),
    sessionId: session.id,
    started: Date.now(),
    status: "thinking",
    permissionMode,
    dispatchState: "unknown",
    detail: "启动结果待核对；不会自动重发，请查看执行详情。",
  };
  let claimed = false;
  let sent = false;
  let outcome: Partial<Run> | undefined;
  try {
    const nextRun = manual ? task.nextRun : nextOccurrence(task);
    s.update({
      sessions: [session, ...s.sessions],
      schedules: (s.schedules || []).map((t) =>
        t.id === id
          ? {
              ...t,
              enabled: manual ? t.enabled : t.frequency !== "once" && Number.isFinite(nextRun),
              nextRun: Number.isFinite(nextRun) ? nextRun : 0,
              lastTriggeredAt: manual ? t.lastTriggeredAt : Date.now(),
              runs: [run, ...t.runs],
            }
          : t,
      ),
    });
    await useHub.getState().save();
    claimed = true;
    submission?.resolve();
    if (!manual) {
      const latest = useHub.getState().schedules?.find((t) => t.id === id);
      if (
        latest &&
        (scheduleExclusionsError(latest.exclusions) ||
          scheduleExclusionEnd(latest.exclusions, task.nextRun) !== undefined ||
          scheduleExclusionEnd(latest.exclusions, Date.now()) !== undefined)
      ) {
        outcome = {
          status: "idle",
          dispatchState: "not-started",
          detail: "启动前已进入禁用时间，本次自动执行已跳过。",
        };
        return;
      }
    }
    sent = true;
    const prompt =
      task.outputTarget === "task-inbox"
        ? `${task.prompt}\n\n${taskInboxOutputInstruction}`
        : task.prompt;
    await useHub.getState().send(prompt, [], {
      sessionId: session.id,
      mentionIds: task.mentionIds,
      commands: task.commands,
    });
    const current = useHub.getState().sessions.find((t) => t.id === session.id);
    const status = confirmedStatus(current);
    if (current && (sessionBusy(current) || current.queuedMessages?.some((m) => m.hostQueued)))
      outcome = {
        status: current.status === "approval" ? "approval" : "thinking",
      };
    else if (status)
      outcome = {
        status,
        dispatchState: undefined,
        detail: undefined,
        result: scheduledRunResult(current),
      };
    else if (current && !current.messages.length)
      outcome = {
        status: "idle",
        dispatchState: "not-started",
        detail: "未启动，请查看执行详情与通知；本次触发不会自动重发。",
      };
    else
      outcome = {
        dispatchState: "unknown",
        detail: "派发结果待核对，请查看执行详情；收到明确终态前禁止重发。",
      };
  } catch (e) {
    if (!claimed) submission?.reject(new Error(`启动记录保存失败：${errorText(e)}`));
    const current = useHub.getState().sessions.find((t) => t.id === session.id);
    const status = confirmedStatus(current);
    outcome = status
      ? {
          status,
          dispatchState: undefined,
          detail: undefined,
          result: scheduledRunResult(current),
        }
      : {
          status: !claimed ? "idle" : run.status,
          dispatchState: !sent || !current?.messages.length ? "not-started" : "unknown",
          detail: `${!claimed ? "触发保存失败，未启动" : "启动结果待核对"}：${errorText(e)}`,
        };
    useHub.getState().notify(`定时任务「${task.name}」：${errorText(e)}`);
  } finally {
    // Final status and the session already fence unresolved dispatches. Publish
    // the end of this run before the final save can delay controls again.
    running.delete(id);
    if (outcome) updateRun(id, run.id, outcome);
    // A storage error after execution must not turn a confirmed result into failure.
    try {
      await useHub.getState().save();
    } catch (e) {
      updateRun(id, run.id, {
        detail: `结果保存未确认：${errorText(e)}；请勿据此重复运行。`,
      });
      useHub.getState().notify(`定时任务记录保存未确认：${errorText(e)}`);
    }
    void flushScheduledNotifications();
  }
}

/** A manual submission returns after its run record is durable. The runner
 * still owns completion, delivery and reconciliation of ambiguous launches. */
export function startScheduledTask(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    void runScheduledTask(id, true, { resolve, reject }).catch(reject);
  });
}

export async function runDueSchedules() {
  try {
    await reconcileScheduledRuns();
    await cleanExpiredScheduledRuns();
  } catch (e) {
    useHub.getState().notify(errorText(e));
    return;
  }
  void flushScheduledNotifications();
  for (const task of useHub.getState().schedules || []) {
    if (task.enabled && Number.isFinite(task.nextRun) && task.nextRun <= Date.now())
      void runScheduledTask(task.id);
  }
}
