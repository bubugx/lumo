import { getLocale, t as translate } from "../lib/i18n";
import { workspaceResourceFilter } from "../lib/resource-scope";
import { Empty } from "@lumo/ui";
import { Button as UiButton, Checkbox, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useState, useEffect, useId, lazy, Suspense } from "react";
import {
  Clock3,
  Bell,
  Plus,
  Play,
  Pause,
  Pencil,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Trash2,
  Bot,
  FolderOpen,
  ShieldCheck,
  FileText,
  History,
  Settings2,
} from "lucide-react";
import { useHub } from "../lib/store";
import { uid, errorText } from "../lib/bridge";
import type { ScheduledTask, Session } from "../lib/types";
import {
  scheduledRunState,
  scheduledRunResult,
  canClearScheduledRun,
  setScheduleRunRetention,
} from "../lib/schedules";
import {
  runComputerScheduledTask,
  saveComputerScheduledTask as saveScheduledTask,
  setComputerScheduledTaskEnabled as setScheduledTaskEnabled,
  deleteComputerScheduledTask as deleteScheduledTask,
  isComputerScheduledTaskBusy as isScheduledTaskBusy,
  refreshAllComputerScheduledRuns as refreshScheduledRuns,
  resolveComputerScheduledRun as resolveUnacceptedScheduledRun,
  clearComputerScheduledRuns as clearScheduledRuns,
  computerScheduleSource,
  readComputerSchedule,
  useComputerSchedulePage,
} from "../lib/computer-schedules";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import { computerName, computerRequest, useComputerWorkspace } from "../lib/computer-workspace";
import { computerTaskCatalog, computerTaskDraft } from "../lib/computer-tasks";
import {
  ComputerPageStatus,
  ComputerScopePicker,
  useComputerPageStatus,
} from "./ComputerScopePicker";
import { ComputerModelPicker } from "./ComputerModelPicker";
import type { RemoteComposerCatalog } from "@lumo/protocol/remote-types";
import { sessionBusy } from "../lib/sessions";
import { normalizePermissionMode } from "../lib/permission-preferences";
const permissions = [
  {
    value: "ask",
    get label() {
      return translate("请求批准", "Composer Controls");
    },
    get description() {
      return translate(
        "需要审批时等待你在执行详情中确认，可能无法无人值守完成。",
        "When approval is needed, wait for you to confirm in the execution details, and it may not be able to complete automatically without human intervention.",
      );
    },
  },
  {
    value: "auto",
    get label() {
      return translate("自动审批", "Auto-approve");
    },
    get description() {
      return translate(
        "按 Agent 的自动审批策略执行，部分操作仍可能需要批准。",
        "Some operations may still require approval, following the Agent automatic clearance policy.",
      );
    },
  },
  {
    value: "full",
    get label() {
      return translate("完全访问", "Full access");
    },
    get description() {
      return translate(
        "按 Agent 的完全访问模式执行，请确认任务指令与工作目录。",
        "Do it in full access mode with Agent. Please confirm the task command and work directory.",
      );
    },
  },
];
const permissionLabel = (value: unknown) =>
  permissions.find((p) => p.value === normalizePermissionMode(value))!.label;
import { Modal, ModalForm } from "./Modal";
import { Select } from "./Select";
import { DateTimePicker } from "./DateTimePicker";
import { TimePicker } from "./TimePicker";
import { ModelPicker } from "./ModelPicker";
import { RichEditor } from "./RichEditor";
import { builtinCommands, type AgentCommand } from "../lib/commands";
import { call, desktop } from "../lib/bridge";
import { ScheduleNotificationPicker } from "./ScheduleNotificationPicker";
import { ScheduleExclusions } from "./ScheduleExclusions";
import { SchedulePrompt } from "./SchedulePrompt";
import { scheduleExclusionText } from "@lumo/protocol/schedule-exclusions";
import "./Schedules.less";
const ScheduleRunDetails = lazy(() => import("./ScheduleRunDetails"));
function Pagination({
  page,
  total,
  onChange,
  label,
}: {
  page: number;
  total: number;
  onChange: (page: number) => void;
  label: string;
}) {
  const pages = Math.max(1, Math.ceil(total / 5));
  const current = Math.max(0, Math.min(page, pages - 1));
  if (pages < 2) return null;
  const range = (start: number, count: number) =>
    Array.from({ length: count }, (_, index) => start + index);
  const numbers: (number | "leading-gap" | "trailing-gap")[] =
    pages <= 7
      ? range(0, pages)
      : current <= 3
        ? [...range(0, 5), "trailing-gap", pages - 1]
        : current >= pages - 4
          ? [0, "leading-gap", ...range(pages - 5, 5)]
          : [0, "leading-gap", current - 1, current, current + 1, "trailing-gap", pages - 1];
  return (
    <nav className="schedule-pagination" aria-label={label}>
      <span className="schedule-pagination-total">
        {translate("共 ", "Total ")}
        {total}
        {translate(" 条", " Threads")}
      </span>
      <div
        className="schedule-pagination-pages"
        role="group"
        aria-label={translate("选择页码", "Schedules choose page number")}
      >
        <UiButton
          type="button"
          className="schedule-page-button"
          title={translate("上一页", "Previous page")}
          aria-label={translate("上一页", "Previous page")}
          disabled={current === 0}
          onClick={() => onChange(current - 1)}
        >
          <ChevronLeft size={15} aria-hidden="true" />
        </UiButton>
        {numbers.map((number) =>
          typeof number === "number" ? (
            <UiButton
              type="button"
              className="schedule-page-button"
              key={number}
              aria-label={translate("第 {0} 页", "Schedules Page {0}", number + 1)}
              aria-current={number === current ? "page" : undefined}
              onClick={() => onChange(number)}
            >
              {number + 1}
            </UiButton>
          ) : (
            <span className="schedule-page-gap" key={number} aria-hidden="true">
              <Ellipsis size={16} />
            </span>
          ),
        )}
        <UiButton
          type="button"
          className="schedule-page-button"
          title={translate("下一页", "Next page")}
          aria-label={translate("下一页", "Next page")}
          disabled={current === pages - 1}
          onClick={() => onChange(current + 1)}
        >
          <ChevronRight size={15} aria-hidden="true" />
        </UiButton>
      </div>
      <span className="schedule-pagination-size">
        {translate("5 条 / 页", "Schedules 5 / Page")}
      </span>
      <span
        className="schedule-pagination-status"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {translate("第 ", "File Workbench ")}
        {current + 1}
        {translate(" 页，共 ", " Schedules page, of ")}
        {pages}
        {translate(" 页", " Page")}
      </span>
    </nav>
  );
}
function runDuration(started: number, finishedAt?: number) {
  if (!finishedAt || finishedAt < started) return "—";
  const seconds = Math.floor((finishedAt - started) / 1000);
  if (seconds < 60) return translate("{0} 秒", "{0} seconds", seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return translate("{0} 分 {1} 秒", "Installation Progress · {0} Minutes {1} Seconds", minutes, seconds % 60);
  return translate(
    "{0} 小时 {1} 分",
    "Schedules is {0} hours {1} minutes.",
    Math.floor(minutes / 60),
    minutes % 60,
  );
}
const statusLabels: Record<string, string> = {
  get thinking() {
    return translate("执行中", "Running");
  },
  get approval() {
    return translate("等待批准", "Computer Schedule Run Details");
  },
  get completed() {
    return translate("已完成", "Done");
  },
  get error() {
    return translate("失败", "Failure");
  },
  get cancelled() {
    return translate("已停止", "Stopped");
  },
  get idle() {
    return translate("待执行", "Ready to run");
  },
};
function clearableScheduleRuns(task: ScheduledTask, sessions: Session[]) {
  const remote = computerScheduleSource(task);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return new Set(
    task.runs.flatMap((run, index) =>
      (remote?.runs[index]?.clearable ?? canClearScheduledRun(run, byId.get(run.sessionId)))
        ? [run.id]
        : [],
    ),
  );
}
function ScheduleRunCleanup({
  task,
  initialPage,
  onClose,
}: {
  task: ScheduledTask;
  initialPage: number;
  onClose: () => void;
}) {
  const sessions = useHub((state) => state.sessions);
  const [mode, setMode] = useState<"selected" | "before">("selected");
  const [page, setPage] = useState(initialPage);
  const [selected, setSelected] = useState<string[]>([]);
  const [boundaryId, setBoundaryId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const cleanupId = useId();
  const selectMode = (value: typeof mode) => {
    setMode(value);
    setError("");
  };
  const clearable = clearableScheduleRuns(task, sessions);
  const boundaryIndex = task.runs.findIndex((run) => run.id === boundaryId);
  const ids = new Set(selected);
  const selectedIds = selected.filter((id) => clearable.has(id));
  const count =
    mode === "selected"
      ? selectedIds.length
      : boundaryIndex < 0
        ? 0
        : task.runs.slice(boundaryIndex + 1).filter((run) => clearable.has(run.id)).length;
  const boundary = task.runs[boundaryIndex];
  const submit = async () => {
    if (!count || pending) return;
    setError("");
    setPending(true);
    try {
      const { removed, historyComplete } = await clearScheduledRuns(
        task,
        mode === "selected"
          ? { runIds: selectedIds }
          : { beforeRunId: boundaryId, expectedCount: count },
      );
      const message = removed
        ? translate(
            "已清理 {0} 条执行记录",
            "Schedules has cleaned up {0} scheduled records.",
            removed,
          )
        : translate("选中的执行记录已变化", "Schedules Selected Execution Records Changed");
      useHub
        .getState()
        .notify(
          historyComplete
            ? message
            : translate(
                "{0}，请重新打开详情加载剩余记录。",
                "{0}, please reopen the details and load the remaining records.",
                message,
              ),
        );
      onClose();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal
      title={translate("清理执行记录", "Schedules Clear Execution Records")}
      className="schedule-cleanup-modal"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <div
        className="lumo-segmented"
        role="tablist"
        aria-label={translate("清理方式", "Cleanup Method")}
      >
        {(["selected", "before"] as const).map((value) => (
          <UiButton
            key={value}
            type="button"
            id={`${cleanupId}-${value}`}
            role="tab"
            aria-selected={mode === value}
            aria-controls={`${cleanupId}-panel`}
            tabIndex={mode === value ? 0 : -1}
            disabled={pending}
            onClick={() => selectMode(value)}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? "selected"
                  : event.key === "End"
                    ? "before"
                    : value === "selected"
                      ? "before"
                      : "selected";
              selectMode(next);
              document.getElementById(`${cleanupId}-${next}`)?.focus();
            }}
          >
            {value === "selected"
              ? translate("勾选记录", "Schedules check records")
              : translate("按位置清理", "Schedules clear by location")}
          </UiButton>
        ))}
      </div>
      <div
        id={`${cleanupId}-panel`}
        role="tabpanel"
        aria-labelledby={`${cleanupId}-${mode}`}
        tabIndex={0}
      >
        <p className="form-hint">
          {mode === "selected"
            ? translate(
                "可跨页勾选。关联会话和文件会保留。",
                "Can select across pages. Associated sessions and files will be retained.",
              )
            : translate(
                "选择一条记录作为分界，清理它之前已结束的记录。分界记录、关联会话和文件会保留。",
                "Select a record to be used as a dividing line and clean up the records that it has previously closed.",
              )}
        </p>
        <ol
          className="schedule-cleanup-list"
          aria-label={translate("选择执行记录", "Schedules Select Execution Record")}
        >
          {task.runs.slice(page * 5, page * 5 + 5).map((run, index) => {
            const available = clearable.has(run.id);
            const includes =
              mode === "selected"
                ? ids.has(run.id)
                : boundaryIndex >= 0 && page * 5 + index > boundaryIndex;
            const date = new Date(run.started).toLocaleString(getLocale(), { hour12: false });
            const status =
              run.dispatchState === "unknown"
                ? translate("派发待核对", "Schedule Run Details")
                : run.dispatchState === "not-started"
                  ? translate("未启动", "Schedule Run Details")
                  : statusLabels[run.status] || translate("状态未知", "Unknown Status");
            return (
              <li key={run.id} className={includes && available ? "is-selected" : undefined}>
                <label>
                  {mode === "selected" ? (
                    <Checkbox
                      aria-label={translate(
                        "选择 {0} 的执行记录",
                        "Select {0} execution records.",
                        date,
                      )}
                      checked={includes && available}
                      disabled={pending || !available}
                      onChange={(event) =>
                        setSelected(
                          event.target.checked
                            ? [...selected, run.id]
                            : selected.filter((id) => id !== run.id),
                        )
                      }
                    />
                  ) : (
                    <input
                      type="radio"
                      name={`${cleanupId}-boundary`}
                      aria-label={translate(
                        "以 {0} 的执行记录为分界",
                        "Split by {0} execution records.",
                        date,
                      )}
                      checked={run.id === boundaryId}
                      disabled={pending}
                      onChange={() => setBoundaryId(run.id)}
                    />
                  )}
                  <time dateTime={new Date(run.started).toISOString()}>{date}</time>
                  <span>
                    {available ? status : translate("{0} · 保留", "Schedules {0} · Keep", status)}
                  </span>
                </label>
              </li>
            );
          })}
        </ol>
        <Pagination
          page={page}
          total={task.runs.length}
          onChange={setPage}
          label={translate("清理记录分页", "Schedules Clear Records Pagination")}
        />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="modal-actions schedule-cleanup-actions">
        <span role="status">
          {mode === "selected"
            ? translate("已选 {0} 条", "Conversation Share · Selected {0} Items", count)
            : boundary
              ? translate(
                  "分界 {0} · 可清理 {1} 条",
                  "Boundible {0} Clearable {1}",
                  new Date(boundary.started).toLocaleString(getLocale(), { hour12: false }),
                  count,
                )
              : translate("请选择分界记录", "Schedules Select Boundary Record")}
        </span>
        <UiButton className="secondary" disabled={pending} onClick={onClose}>
          {translate("取消", "Cancel")}
        </UiButton>
        <UiButton
          className="primary danger"
          disabled={!count || pending}
          loading={pending}
          onClick={() => void submit()}
        >
          {count
            ? translate("清理 {0} 条记录", "Schedules Clear {0} Records", count)
            : translate("清理记录", "Cleanup Records")}
        </UiButton>
      </div>
    </Modal>
  );
}
function scheduleFrequency(task: ScheduledTask) {
  switch (task.frequency) {
    case "once":
      return translate("仅一次", "One Time");
    case "daily":
      return translate("每天 {0}", "Schedules Daily {0}", task.time);
    case "weekdays":
      return translate("工作日 {0}", "Weekdays at {0}", task.time);
    case "weekly":
      return translate(
        "每周 {0} {1}",
        "Schedules Weekly {0} {1}",
        (task.weekdays || [])
          .map((day) => translate("日一二三四五六", "Schedule Exclusions · Monday to Friday")[day])
          .join("、"),
        task.time,
      );
    case "monthly":
      return translate("每月 {0} 日 {1}", "Every {0} day at {1}.", task.monthDay || 1, task.time);
    case "interval":
      return translate("每 {0} 分钟", "Schedules Every {0} Minutes", task.intervalMinutes);
  }
}
function scheduleNextRun(task: ScheduledTask) {
  if (task.enabled)
    return translate(
      "下次执行：{0}",
      "Schedules Next Execution: {0}",
      new Date(task.nextRun).toLocaleString(getLocale()),
    );
  return task.frequency === "once" && task.lastTriggeredAt
    ? translate(
        "一次性已触发（不代表执行成功）",
        "One-time triggered (does not indicate successful execution).",
      )
    : translate("已暂停", "Execution Paused");
}
function scheduleActivity(task: ScheduledTask, sessions: Session[]) {
  const run = task.runs[0];
  if (!run || (run.status !== "thinking" && run.status !== "approval")) return;
  const session = sessions.find((item) => item.id === run.sessionId);
  if (session ? !sessionBusy(session) : run.dispatchState === "unknown") return;
  return (session?.status || run.status) === "approval"
    ? translate("等待审批", "Schedules waiting approval")
    : translate("执行中", "Running");
}
export function SchedulesPage() {
  const localHub = useHub();
  const computerPage = useComputerSchedulePage();
  const computerStatus = useComputerPageStatus("schedules", computerPage.pages);
  const s = { ...computerTaskCatalog(localHub, "all"), schedules: computerPage.tasks };
  const remoteScope =
    computerPage.scope !== "local" && computerPage.scope !== "all" ? computerPage.scope : undefined;
  const [deleting, setDeleting] = useState<ScheduledTask | null>(null);
  const [pending, setPending] = useState(false);
  const [starting, setStarting] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState("");
  const [notificationTask, setNotificationTask] = useState<ScheduledTask | null>(null);
  const [notificationIds, setNotificationIds] = useState<string[]>([]);
  const [notificationError, setNotificationError] = useState("");
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null);
  const [cleanup, setCleanup] = useState<{ task: ScheduledTask; page: number } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [taskPage, setTaskPage] = useState(0);
  const [historyPages, setHistoryPages] = useState<Record<string, number>>({});
  const [pendingAction, setPendingAction] = useState("");
  const tasks = s.schedules || [];
  const currentPage = Math.min(taskPage, Math.max(0, Math.ceil(tasks.length / 5) - 1));
  const [selectedRun, setSelectedRun] = useState<{
    taskId: string;
    runId: string;
    path?: string;
  } | null>(null);
  const selectedTask = s.schedules?.find((t) => t.id === selectedRun?.taskId);
  const selectedRecord = selectedTask?.runs.find((r) => r.id === selectedRun?.runId);
  const perform = async (action: () => Promise<unknown>, key = "action") => {
    if (pending) return;
    setPending(true);
    setPendingAction(key);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
      setPendingAction("");
    }
  };
  const startRun = async (task: ScheduledTask) => {
    if (starting.has(task.id) || isScheduledTaskBusy(task.id)) return;
    setStarting((ids) => new Set(ids).add(task.id));
    setError("");
    try {
      await runComputerScheduledTask(task.id, task);
    } catch (e) {
      setError(
        translate("定时任务「{0}」：{1}", 'Scheduled task " {0} ": {1}.', task.name, errorText(e)),
      );
    } finally {
      setStarting((ids) => {
        const next = new Set(ids);
        next.delete(task.id);
        return next;
      });
    }
  };
  const [editing, setEditing] = useState<ScheduledTask | null>(null);
  useEffect(() => {
    if (!s.scheduleTargetId || pending) return;
    openEditor(s.scheduleTargetId);
    s.update({ scheduleTargetId: undefined });
  }, [s.scheduleTargetId, pending]);
  const openEditor = (id: string) => {
    if (!computerReference(id)) {
      const task = localHub.schedules?.find((item) => item.id === id);
      if (task) setEditing(task);
      else
        s.notify(
          translate("这个定时任务可能已被移除。", "This scheduled task may have been removed."),
        );
      return;
    }
    const scope = computerPage.scope;
    void perform(async () => {
      const full = await readComputerSchedule(id);
      if (full && useComputerWorkspace.getState().scopes.schedules === scope) setEditing(full);
    }, `edit:${id}`);
  };
  const showDetail = (task: ScheduledTask) => {
    if (!computerReference(task.id)) {
      setDetailTaskId(task.id);
      return;
    }
    void perform(async () => {
      await readComputerSchedule(task.id);
      setDetailTaskId(task.id);
    }, `detail:${task.id}`);
  };
  const create = () =>
    setEditing({
      id: remoteScope ? computerObjectId(remoteScope, uid()) : uid(),
      name: "",
      prompt: "",
      agentId: remoteScope
        ? computerTaskDraft(remoteScope).agentId
        : s.detections.find((d) => d.installed)?.id || "",
      profileId: "",
      workspaceId: "",
      permissionMode: normalizePermissionMode(s.defaultPermissionMode),
      frequency: "daily",
      time: "09:00",
      intervalMinutes: 60,
      nextRun: 0,
      enabled: true,
      runs: [],
    });
  return (
    <div className="schedules-page">
      <div className="page-heading">
        <div>
          <h1>{translate("定时任务", "Schedules scheduled task")}</h1>
          <p>
            {translate(
              "让 Agent 按计划处理重复的工作。",
              "Let Agent deal with the duplicate work as planned.",
            )}
          </p>
        </div>
        <div className="schedule-heading-actions">
          <ComputerScopePicker section="schedules" />
          <UiButton
            className="secondary"
            aria-label={translate("定时任务设置", "Set scheduled task")}
            onClick={() => setShowSettings(true)}
          >
            <Settings2 size={15} />
            {translate("设置", "Schedules settings")}
          </UiButton>
          <UiButton
            className="secondary"
            onClick={() => s.update({ page: "inbox", inboxShowSources: true })}
          >
            {translate("接入说明 ", "Schedules connection instructions ")}
            <ArrowUpRight size={13} />
          </UiButton>
          <UiButton className="primary" onClick={create}>
            <Plus size={16} />
            {translate("新建任务", "New task")}
          </UiButton>
        </div>
      </div>
      {showSettings && (
        <ScheduleSettings computerId={remoteScope} onClose={() => setShowSettings(false)} />
      )}
      {!tasks.length && !computerStatus.initial && (
        <Empty
          title={translate("安排下一件事", "Schedules Schedule Next Task")}
          description={translate(
            "在指定时间开始任务，或设置定期执行。",
            "Start the task at a specified time, or set to perform on a regular basis.",
          )}
        >
          <UiButton className="secondary" onClick={create}>
            {translate("创建定时任务", "Create scheduled task")}
          </UiButton>
        </Empty>
      )}
      {error && (
        <div>
          <MessageFeedback>{error}</MessageFeedback>
          <UiButton
            className="secondary"
            disabled={pending}
            onClick={() =>
              void perform(() =>
                computerPage.scope === "local" ? s.save() : refreshScheduledRuns(),
              )
            }
          >
            {computerPage.scope === "local"
              ? translate("重试保存当前状态", "Schedules Retry Save Current State")
              : translate("重新读取执行电脑", "Schedules Reload Execution Computer")}
          </UiButton>
        </div>
      )}
      <ComputerPageStatus status={computerStatus} onRetry={() => void refreshScheduledRuns()} />
      <div className="schedule-grid">
        {tasks.slice(currentPage * 5, currentPage * 5 + 5).map((t) => (
          <article className="schedule-card" key={t.id}>
            <div className="schedule-title">
              <span className="schedule-clock">
                <Clock3 size={17} />
              </span>
              <div className="schedule-title-copy">
                <UiButton className="schedule-name" onClick={() => showDetail(t)}>
                  {t.name}
                </UiButton>
                <small>
                  {scheduleFrequency(t)}
                  {computerReference(t.id)
                    ? ` · ${computerName(computerReference(t.id)!.deviceId)}`
                    : ""}{" "}
                  ·{" "}
                  {s.workspaces.find((w) => w.id === t.workspaceId)?.name ||
                    translate("未关联项目", "Archived Sessions")}
                </small>
              </div>
              <span className={`schedule-plan-status${t.enabled ? " is-enabled" : ""}`}>
                {t.enabled ? translate("已启用", "Enabled") : translate("已暂停", "Execution Paused")}
              </span>
            </div>
            <div className="schedule-card-prompt">
              <SchedulePrompt text={t.prompt} compact />
            </div>
            {!!t.exclusions?.length && (
              <p className="schedule-card-exclusions">
                {translate("已设置 ", "Schedules set ")}
                {t.exclusions.length}
                {translate(" 条禁用规则", " Rule of disallowed")}
              </p>
            )}
            {(t.enabled || (t.frequency === "once" && t.lastTriggeredAt)) && (
              <p className="schedule-card-next">{scheduleNextRun(t)}</p>
            )}
            <div
              className="schedule-actions"
              role="group"
              aria-label={translate("{0}任务操作", "Schedules {0} Operation", t.name)}
            >
              <UiButton
                className="schedule-notification-tag"
                title={translate(
                  "切换或管理通知方式",
                  "Schedules Switch or Manage Notification Method",
                )}
                aria-label={translate(
                  "{0}通知方式：{1}",
                  "Schedules Notification Method: {0} {1}",
                  t.name,
                  t.notificationChannelIds?.length
                    ? translate(
                        "{0} 个通知渠道",
                        "{0} notification channels",
                        t.notificationChannelIds.length,
                      )
                    : translate("系统通知", "System notifications"),
                )}
                aria-haspopup="dialog"
                onClick={() => {
                  setNotificationTask(t);
                  setNotificationIds(t.notificationChannelIds || []);
                  setNotificationError("");
                }}
              >
                <Bell size={13} />
                {t.notificationChannelIds?.length
                  ? translate(
                      "{0} 个通知渠道",
                      "{0} notification channels",
                      t.notificationChannelIds.length,
                    )
                  : translate("系统通知", "System notifications")}
                <ChevronDown size={12} />
              </UiButton>
              <UiButton
                className="icon-button"
                title={translate("立即运行 {0}", "Schedules Run Now {0}", t.name)}
                disabled={starting.has(t.id) || isScheduledTaskBusy(t.id)}
                loading={starting.has(t.id)}
                onClick={() => void startRun(t)}
              >
                <Play size={15} />
              </UiButton>
              <UiButton
                className="icon-button"
                title={
                  t.enabled
                    ? translate("暂停 {0}", "Schedules Pause {0}", t.name)
                    : translate("启用 {0}", "Schedules enable {0}", t.name)
                }
                disabled={pending}
                loading={pendingAction === `toggle:${t.id}`}
                onClick={() =>
                  void perform(() => setScheduledTaskEnabled(t.id, !t.enabled, t), `toggle:${t.id}`)
                }
              >
                {t.enabled ? <Pause size={15} /> : <Clock3 size={15} />}
              </UiButton>
              <UiButton
                className="icon-button"
                title={translate("编辑 {0}", "Edit {0}", t.name)}
                onClick={() => openEditor(t.id)}
              >
                <Pencil size={15} />
              </UiButton>
              <UiButton
                className="icon-button"
                title={translate("删除 {0}", "Schedules delete {0}", t.name)}
                disabled={pending}
                onClick={() => {
                  setError("");
                  setDeleting(t);
                }}
              >
                <Trash2 size={15} />
              </UiButton>
            </div>

            <div className="schedule-card-footer">
              <span>
                {translate("执行记录", "Execution Trace ")}{" "}
                <span className="schedule-run-count">
                  {computerScheduleSource(t)?.runsTotal ?? t.runs.length}
                </span>
                {scheduleActivity(t, s.sessions)}
              </span>
              <UiButton
                className="text-button"
                aria-label={translate("查看 {0} 详情", "Schedules view {0} details", t.name)}
                onClick={() => showDetail(t)}
              >
                {translate("查看详情 ", "Schedules view details ")}
                <ChevronRight size={14} />
              </UiButton>
            </div>
          </article>
        ))}
      </div>
      {tasks
        .filter((t) => t.id === detailTaskId)
        .map((t) => (
          <Modal
            key={t.id}
            className="schedule-plan-modal"
            title={t.name}
            onClose={() => setDetailTaskId(null)}
          >
            <div className="schedule-plan-detail">
              <section
                className="schedule-plan-overview"
                aria-label={translate("计划概览", "Schedules plan overview")}
              >
                <div className="schedule-plan-summary">
                  <span className="schedule-plan-symbol">
                    <Clock3 size={23} />
                  </span>
                  <div>
                    <span className="schedule-plan-eyebrow">
                      {translate("执行计划", "Schedules run plan")}
                    </span>
                    <div className="schedule-plan-frequency">
                      <strong>{scheduleFrequency(t)}</strong>
                      <span className={`schedule-plan-status${t.enabled ? " is-enabled" : ""}`}>
                        <span aria-hidden="true" />
                        {t.enabled ? translate("已启用", "Enabled") : translate("已暂停", "Execution Paused")}
                      </span>
                    </div>
                    <p>
                      {t.enabled || (t.frequency === "once" && t.lastTriggeredAt)
                        ? scheduleNextRun(t)
                        : translate(
                            "计划已暂停，可随时手动运行",
                            "Plan paused, can be manually run at any time.",
                          )}
                    </p>
                  </div>
                </div>
                <dl className="schedule-plan-meta">
                  <div>
                    <Bot size={16} />
                    <div>
                      <dt>{translate("执行 Agent / 模型", "Execute Agent / Model.")}</dt>
                      <dd>
                        {s.agents.find((a) => a.id === t.agentId)?.name ||
                          translate("Agent 不可用", "Schedules Agent is unavailable")}
                        <small>
                          {s.profiles.find((p) => p.id === t.profileId)?.name ||
                            t.nativeModel ||
                            translate("Agent 默认模型", "Schedules Agent default model")}
                        </small>
                      </dd>
                    </div>
                  </div>
                  <div>
                    <FolderOpen size={16} />
                    <div>
                      <dt>{translate("执行项目", "Schedule execution for projects")}</dt>
                      <dd title={s.workspaces.find((w) => w.id === t.workspaceId)?.path}>
                        {s.workspaces.find((w) => w.id === t.workspaceId)?.name ||
                          translate("未关联项目", "Archived Sessions")}
                        <small>
                          {t.outputTarget === "task-inbox"
                            ? translate("输出到任务收件箱", "Schedules output to task inbox")
                            : translate("输出到会话", "Schedules output to session")}
                        </small>
                      </dd>
                    </div>
                  </div>
                  <div>
                    <ShieldCheck size={16} />
                    <div>
                      <dt>{translate("执行权限", "Execution permissions")}</dt>
                      <dd>{permissionLabel(t.permissionMode)}</dd>
                    </div>
                  </div>
                  <div>
                    <Bell size={16} />
                    <div>
                      <dt>{translate("通知方式", "Notification Methods")}</dt>
                      <dd>
                        {t.notificationChannelIds?.length
                          ? translate(
                              "{0} 个通知渠道",
                              "{0} notification channels",
                              t.notificationChannelIds.length,
                            )
                          : translate("系统通知", "System notifications")}
                      </dd>
                    </div>
                  </div>
                </dl>
              </section>
              {!!t.exclusions?.length && (
                <details className="schedule-plan-instruction">
                  <summary>
                    <Clock3 size={15} />
                    <span>
                      {translate("禁用时间 · ", "Schedules disable time · ")}
                      {t.exclusions.length}
                      {translate(" 条规则", " Schedules 9 rules")}
                    </span>
                    <ChevronDown size={14} />
                  </summary>
                  <ul className="schedule-exclusion-summary">
                    {t.exclusions.map((rule, index) => (
                      <li key={index}>{scheduleExclusionText(rule, translate)}</li>
                    ))}
                  </ul>
                  <p className="form-hint">
                    {translate(
                      "命中任一规则时跳过自动执行，不补跑；手动运行仍可使用。时间使用执行电脑的时区。",
                      "The time is used to execute the computer.",
                    )}
                  </p>
                </details>
              )}
              <details
                className="schedule-plan-instruction"
                aria-label={translate("完整任务指令", "Schedules full task command")}
              >
                <summary>
                  <FileText size={15} />
                  <span>{translate("任务指令", "Task Commands")}</span>
                  <ChevronDown size={14} />
                </summary>
                <div className="schedule-prompt markdown">
                  <SchedulePrompt text={t.prompt} />
                </div>
              </details>
              {error && <MessageFeedback>{error}</MessageFeedback>}
              {t.runs.length > 0 && (
                <section className="schedule-history">
                  <div className="schedule-history-heading">
                    <h3>
                      <History size={15} />
                      {translate("执行记录 ", "Execution Records ")}
                      <span className="schedule-run-count">{t.runs.length}</span>
                    </h3>
                    <div className="schedule-history-actions">
                      <UiButton
                        className="secondary schedule-clear-runs"
                        disabled={
                          pending ||
                          ((computerScheduleSource(t)?.runsTotal ?? t.runs.length) <=
                            t.runs.length &&
                            !clearableScheduleRuns(t, s.sessions).size)
                        }
                        loading={pendingAction === `clear:${t.id}`}
                        onClick={() =>
                          void perform(async () => {
                            const task = computerReference(t.id)
                              ? await readComputerSchedule(t.id)
                              : t;
                            if (task?.runs.length)
                              setCleanup({
                                task,
                                page: Math.min(
                                  historyPages[t.id] || 0,
                                  Math.ceil(task.runs.length / 5) - 1,
                                ),
                              });
                          }, `clear:${t.id}`)
                        }
                      >
                        <Trash2 size={13} />
                        {translate("清理记录", "Cleanup Records")}
                      </UiButton>
                      {t.runs.some((r) => r.dispatchState === "unknown") && (
                        <UiButton
                          className="secondary schedule-history-refresh"
                          disabled={pending}
                          loading={pendingAction === `refresh:${t.id}`}
                          onClick={() => void perform(refreshScheduledRuns, `refresh:${t.id}`)}
                        >
                          {translate("重新核对执行记录", "Schedules recheck execution records")}
                        </UiButton>
                      )}
                    </div>
                  </div>
                  <ol
                    className="schedule-run-list"
                    aria-label={translate("{0}执行记录", "Schedules {0} execution records", t.name)}
                  >
                    {t.runs
                      .slice(
                        Math.min(
                          historyPages[t.id] || 0,
                          Math.max(0, Math.ceil(t.runs.length / 5) - 1),
                        ) * 5,
                        Math.min(
                          historyPages[t.id] || 0,
                          Math.max(0, Math.ceil(t.runs.length / 5) - 1),
                        ) *
                          5 +
                          5,
                      )
                      .map((r) => {
                        const session = s.sessions.find((x) => x.id === r.sessionId);
                        const state = scheduledRunState(r, session);
                        const status =
                          session && sessionBusy(session) && state.dispatchState
                            ? session.status === "approval"
                              ? "approval"
                              : "thinking"
                            : state.dispatchState || state.status;
                        const label =
                          status === "not-started"
                            ? translate("未启动", "Schedule Run Details")
                            : status === "unknown"
                              ? translate("派发待核对", "Schedule Run Details")
                              : statusLabels[status] || translate("状态未知", "Unknown Status");
                        const tone =
                          status === "completed"
                            ? "success"
                            : status === "error"
                              ? "error"
                              : ["unknown", "approval"].includes(status)
                                ? "warning"
                                : status === "thinking"
                                  ? "active"
                                  : "neutral";
                        const result =
                          r.result ||
                          (!state.dispatchState &&
                          ["completed", "error", "cancelled"].includes(state.status)
                            ? scheduledRunResult(session)
                            : undefined);
                        const agentName = session
                          ? s.agents.find((a) => a.id === session.agentId)?.name ||
                            translate("Agent 已移除", "Schedules Agent has been removed")
                          : translate("历史 Agent 未记录", "No historical Agent records.");
                        const projectName = session
                          ? s.workspaces.find((w) => w.id === session.workspaceId)?.name ||
                            session.directory ||
                            translate("未关联项目", "Archived Sessions")
                          : translate(
                              "历史项目未记录",
                              "Schedules historical projects not recorded",
                            );
                        const remoteDelivery = computerScheduleSource(t)?.runs.find(
                          (run) => run.id === computerReference(r.id)?.id,
                        )?.resultAvailable;
                        const hasDelivery = !!(
                          remoteDelivery ||
                          result?.text ||
                          result?.files.length
                        );
                        return (
                          <li className="schedule-run-row" key={r.id}>
                            <div className="schedule-run-main">
                              <div className="schedule-run-heading">
                                <span className={`schedule-run-status is-${tone}`}>
                                  <span aria-hidden="true" />
                                  {label}
                                </span>
                                <time dateTime={new Date(r.started).toISOString()}>
                                  {new Date(r.started).toLocaleString(getLocale(), {
                                    hour12: false,
                                  })}
                                </time>
                              </div>
                              <div className="schedule-run-context">
                                <span title={agentName}>
                                  <Bot size={12} />
                                  {agentName}
                                </span>
                                <span title={projectName}>
                                  <FolderOpen size={12} />
                                  {projectName}
                                </span>
                                <span>
                                  {r.permissionMode
                                    ? permissionLabel(r.permissionMode)
                                    : translate(
                                        "历史权限未记录",
                                        "Schedules historical permissions not recorded",
                                      )}
                                </span>
                                <span>
                                  {status === "thinking" || status === "approval"
                                    ? translate("进行中", "In progress")
                                    : runDuration(r.started, result?.finishedAt)}
                                </span>
                              </div>
                              {hasDelivery && (
                                <p className="schedule-run-preview">
                                  {result?.text ||
                                    (result?.files.length
                                      ? translate(
                                          "{0} 个交付文件",
                                          "Schedules {0} delivery files",
                                          result.files.length,
                                        )
                                      : translate(
                                          "执行电脑已保存交付结果，打开详情查看。",
                                          "Execute computer saved delivery results and open details for viewing.",
                                        ))}
                                </p>
                              )}
                              {!hasDelivery && (
                                <p className="schedule-run-preview schedule-muted">
                                  {status === "thinking" || status === "approval"
                                    ? translate(
                                        "任务正在执行，完成后可查看交付结果。",
                                        "The task is currently executing, and you can view the delivery results after completion.",
                                      )
                                    : status === "unknown"
                                      ? translate(
                                          "正在核对派发结果，核对完成前会保留此记录。",
                                          "The dispatch results are being verified, and the record will be retained until verification is complete.",
                                        )
                                      : status === "completed"
                                        ? translate(
                                            "本次执行未生成交付内容。",
                                            "No deliverable generated this time.",
                                          )
                                        : translate(
                                            "暂无交付结果。",
                                            "Schedules no delivery results.",
                                          )}
                                </p>
                              )}
                            </div>
                            <div className="schedule-run-actions">
                              <UiButton
                                className="secondary"
                                onClick={() => setSelectedRun({ taskId: t.id, runId: r.id })}
                                aria-label={translate(
                                  "查看{0}的执行详情",
                                  "Schedules view {0} execution details",
                                  new Date(r.started).toLocaleString(getLocale()),
                                )}
                              >
                                {status === "approval"
                                  ? translate("处理审批", "Schedules handle approval")
                                  : translate("查看详情", "Schedules view details")}
                                <ArrowUpRight size={13} />
                              </UiButton>
                              {hasDelivery && (
                                <UiButton
                                  className="text-button schedule-delivery-link"
                                  onClick={() => setSelectedRun({ taskId: t.id, runId: r.id })}
                                  aria-label={translate(
                                    "查看{0}的交付结果",
                                    "Schedules view {0} delivery results",
                                    new Date(r.started).toLocaleString(getLocale()),
                                  )}
                                >
                                  {translate("查看交付", "Schedules view delivery ")}
                                  {result?.files.length
                                    ? translate(
                                        " · {0} 个文件",
                                        " Schedules {0} files",
                                        result.files.length,
                                      )
                                    : ""}
                                </UiButton>
                              )}
                              {state.dispatchState === "unknown" && (
                                <UiButton
                                  className="text-button"
                                  disabled={pending}
                                  loading={pendingAction === `resolve:${r.id}`}
                                  onClick={() =>
                                    void perform(
                                      () => resolveUnacceptedScheduledRun(t.id, r.id, t),
                                      `resolve:${r.id}`,
                                    )
                                  }
                                >
                                  {translate("核对未启动", "Schedules check not started")}
                                </UiButton>
                              )}
                            </div>
                          </li>
                        );
                      })}
                  </ol>
                  <Pagination
                    page={historyPages[t.id] || 0}
                    total={t.runs.length}
                    label={translate(
                      "{0}执行记录分页",
                      "Schedules {0} execution records pagination",
                      t.name,
                    )}
                    onChange={(page) => setHistoryPages((pages) => ({ ...pages, [t.id]: page }))}
                  />
                </section>
              )}

              {!t.runs.length && (
                <section
                  className="schedule-history schedule-history-empty"
                  aria-label={translate("执行记录", "Execution Trace")}
                >
                  <h3>
                    <History size={15} />
                    {translate("执行记录 ", "Execution Records ")}
                    <span className="schedule-run-count">0</span>
                  </h3>
                  <div className="schedule-no-runs">
                    <span className="schedule-empty-symbol">
                      <History size={24} />
                    </span>
                    <strong>{translate("还没有执行记录", "Schedules no execution records")}</strong>
                    <p>
                      {translate(
                        "任务按计划运行后，执行状态和交付结果会显示在这里。",
                        "Once the mission is as planned operational, the status of implementation and delivery will be shown here.",
                      )}
                    </p>
                    <UiButton
                      className="secondary"
                      disabled={starting.has(t.id) || isScheduledTaskBusy(t.id)}
                      loading={starting.has(t.id)}
                      onClick={() => void startRun(t)}
                    >
                      <Play size={14} />
                      {translate("立即运行一次", "Schedules run once immediately")}
                    </UiButton>
                  </div>
                </section>
              )}
            </div>
            <div className="modal-actions">
              <UiButton className="secondary" onClick={() => setDetailTaskId(null)}>
                {translate("关闭", "Preview Artifact")}
              </UiButton>
              <UiButton className="primary" onClick={() => openEditor(t.id)}>
                <Pencil size={14} />
                {translate("编辑任务", "Edit task")}
              </UiButton>
            </div>
          </Modal>
        ))}
      <Pagination
        page={currentPage}
        total={tasks.length}
        label={translate("定时任务分页", "Schedules scheduled tasks pagination")}
        onChange={setTaskPage}
      />
      {cleanup && (
        <ScheduleRunCleanup
          task={cleanup.task}
          initialPage={cleanup.page}
          onClose={() => setCleanup(null)}
        />
      )}
      {notificationTask && (
        <Modal
          title={translate("通知方式", "Notification Methods")}
          onClose={() => {
            if (!pending) setNotificationTask(null);
          }}
        >
          <ScheduleNotificationPicker
            computerId={computerReference(notificationTask.id)?.deviceId}
            value={notificationIds}
            onChange={setNotificationIds}
            disabled={pending}
          />
          {notificationError && <MessageFeedback>{notificationError}</MessageFeedback>}
          <div className="form-actions">
            <UiButton
              className="secondary"
              disabled={pending}
              onClick={() => setNotificationTask(null)}
            >
              {translate("取消", "Cancel")}
            </UiButton>
            <UiButton
              className="primary"
              disabled={pending}
              loading={pending}
              onClick={async () => {
                setPending(true);
                setNotificationError("");
                try {
                  await saveScheduledTask(
                    { ...notificationTask, notificationChannelIds: notificationIds },
                    notificationTask,
                  );
                  setNotificationTask(null);
                } catch (e) {
                  setNotificationError(errorText(e));
                } finally {
                  setPending(false);
                }
              }}
            >
              {pending ? translate("正在保存…", "Saving…") : translate("保存", "Save")}
            </UiButton>
          </div>
        </Modal>
      )}
      {selectedTask && selectedRecord && (
        <Suspense
          fallback={
            <Modal
              title={translate("执行详情", "Run details")}
              onClose={() => setSelectedRun(null)}
            >
              <p role="status">
                {translate("正在加载执行详情…", "Schedules loading execution details…")}
              </p>
            </Modal>
          }
        >
          <ScheduleRunDetails
            key={selectedRecord.id}
            task={selectedTask}
            run={selectedRecord}
            initialPath={selectedRun?.path}
            onClose={() => setSelectedRun(null)}
          />
        </Suspense>
      )}
      {deleting && (
        <Modal
          title={translate("删除定时计划", "Schedules deletes a scheduled task")}
          onClose={() => {
            if (!pending) setDeleting(null);
          }}
        >
          <p>
            {translate("删除「", "Delete ")}
            {deleting.name}
            {translate(
              "」的未来计划及卡片内执行记录。已生成的本地文件会保留，此操作不会停止运行中的任务。",
              ". The generated local files will be kept, and this operation will not stop the active task.",
            )}
          </p>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <div className="form-actions">
            <UiButton className="secondary" disabled={pending} onClick={() => setDeleting(null)}>
              {translate("取消", "Cancel")}
            </UiButton>
            <UiButton
              className="primary"
              disabled={pending}
              loading={pending}
              onClick={() =>
                void perform(async () => {
                  await deleteScheduledTask(deleting.id, deleting);
                  setDeleting(null);
                })
              }
            >
              {pending
                ? translate("正在保存…", "Saving…")
                : translate("删除计划", "Schedules delete plan")}
            </UiButton>
          </div>
        </Modal>
      )}
      {editing && <ScheduleForm task={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
function ScheduleSettings({ onClose, computerId }: { onClose: () => void; computerId?: string }) {
  const retention = useHub((s) => s.scheduleRunRetentionDays ?? 30);
  const [days, setDays] = useState(String(retention));
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(!!computerId);
  const [loaded, setLoaded] = useState(!computerId);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    if (computerId)
      void computerRequest<{ days: number }>(computerId, "schedule_preferences")
        .then(
          (value) => {
            if (active) {
              setDays(String(value.days));
              setLoaded(true);
            }
          },
          (error) => {
            if (active) setError(errorText(error));
          },
        )
        .finally(() => {
          if (active) setLoading(false);
        });
    return () => {
      active = false;
    };
  }, [computerId]);
  return (
    <Modal
      title={translate("定时任务设置", "Set scheduled task")}
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <ModalForm
        className="schedule-settings-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving || loading || !loaded) return;
          setSaving(true);
          setError("");
          try {
            if (computerId)
              await computerRequest(computerId, "schedule_preferences", { days: Number(days) });
            else await setScheduleRunRetention(Number(days));
            onClose();
          } catch (error) {
            setError(errorText(error));
          } finally {
            setSaving(false);
          }
        }}
      >
        <label>
          {translate("执行记录保留时间", "Retain execution record time")}
          <Select
            label={translate("执行记录保留时间", "Retain execution record time")}
            disabled={saving || loading}
            value={days}
            onValueChange={setDays}
            options={[
              { value: "7", label: translate("7 天", "Schedules 7 days") },
              { value: "30", label: translate("30 天", "Schedules 30 days") },
              { value: "90", label: translate("90 天", "Schedules 90 days") },
              { value: "0", label: translate("永久保留", "Permanently Retain") },
            ]}
          />
        </label>
        <p className="schedule-settings-help">
          {translate(
            "自动清理超过保留时间的已结束记录，进行中和待核对的记录会继续保留。",
            "The automated clean-up of closed records that exceed the retention time will continue to be maintained for both ongoing and pending reconciliations.",
          )}
        </p>
        <p className="schedule-settings-help">
          {computerId
            ? translate(
                "此设置对 {0} 上的定时任务生效，关联会话与文件会保留。",
                "This setting is effective for a timed task on {0}, and the associated session and file will be retained.",
                computerName(computerId),
              )
            : translate(
                "此设置对所有定时任务生效，关联会话与文件会保留。",
                "This setting takes effect for all scheduled tasks and links sessions and documents will be retained.",
              )}
        </p>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="modal-actions">
          <UiButton type="button" className="secondary" disabled={saving} onClick={onClose}>
            {translate("取消", "Cancel")}
          </UiButton>
          <UiButton
            type="submit"
            className="primary"
            loading={saving}
            disabled={loading || !loaded}
          >
            {saving
              ? translate("正在保存…", "Saving…")
              : loading
                ? translate("正在读取…", "Reading…")
                : translate("保存设置", "Save settings")}
          </UiButton>
        </div>
      </ModalForm>
    </Modal>
  );
}
function ScheduleForm({ task, onClose }: { task: ScheduledTask; onClose: () => void }) {
  const localHub = useHub();
  const computerId = computerReference(task.id)?.deviceId;
  const s = computerId ? computerTaskCatalog(localHub, computerId) : localHub;
  const [original, setOriginal] = useState(() =>
    computerId
      ? computerScheduleSource(task)
        ? task
        : undefined
      : s.schedules?.find((t) => t.id === task.id),
  );
  const [remoteCatalog, setRemoteCatalog] = useState<RemoteComposerCatalog>();
  const [value, setValue] = useState({
    ...task,
    permissionMode: normalizePermissionMode(task.permissionMode),
  });
  const [exclusionsOpen, setExclusionsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const patch = (data: Partial<ScheduledTask>) => setValue((v) => ({ ...v, ...data }));
  const agent = s.agents.find((a) => a.id === value.agentId);
  const project = s.workspaces.find((w) => w.id === value.workspaceId);
  const [commands, setCommands] = useState<AgentCommand[]>([]);
  useEffect(() => {
    let alive = true;
    const base = computerId ? [] : builtinCommands(agent?.protocol);
    setCommands(base);
    if (desktop && project && !computerId)
      void call<AgentCommand[]>("agent_commands", {
        cwd: project.path,
        protocol: agent?.protocol || "",
      })
        .then((items) => {
          if (alive)
            setCommands([...base, ...items.filter((c) => !base.some((b) => b.name === c.name))]);
        })
        .catch((e) => {
          if (alive) setError(errorText(e));
        });
    if (computerId && agent)
      void computerRequest<RemoteComposerCatalog>(computerId, "composer_catalog", {
        agentId: computerReference(agent.id)?.id,
        workspaceId: computerReference(project?.id)?.id || "",
      }).then(
        (catalog) => {
          if (alive) {
            setRemoteCatalog(catalog);
            setCommands(catalog.commands);
          }
        },
        (error) => {
          if (alive) setError(errorText(error));
        },
      );
    return () => {
      alive = false;
    };
  }, [agent?.id, project?.id, computerId]);
  const resources = computerId
    ? []
    : s.resources.filter(workspaceResourceFilter(s.workspaces, s.libraryRoot, value.workspaceId));
  return (
    <Modal
      title={
        task.name
          ? translate("编辑定时任务", "Schedules edits a scheduled task")
          : translate("新建定时任务", "Schedules creates a scheduled task")
      }
      onClose={() => {
        // Escape can arrive before the nested dialog has registered its layer.
        if (exclusionsOpen) {
          setExclusionsOpen(false);
          return;
        }
        if (!saving) onClose();
      }}
    >
      <ModalForm
        className="schedule-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (saving) return;
          setSaving(true);
          setError("");
          try {
            await saveScheduledTask({ ...value, commands }, original);
            onClose();
          } catch (e) {
            if (!original)
              setOriginal(
                computerId
                  ? await readComputerSchedule(task.id).catch(() => undefined)
                  : useHub.getState().schedules?.find((t) => t.id === task.id),
              );
            setError(errorText(e));
          } finally {
            setSaving(false);
          }
        }}
      >
        {computerId && (
          <p className="form-hint">
            {translate("在 ", "In ")}
            {computerName(computerId)}
            {translate(" 调度 · 时间使用", " Schedules schedule · time usage ")}{" "}
            {computerScheduleSource(task)?.timezone ||
              translate(
                "执行电脑的时区",
                "Schedules executes the timezone of the execution computer",
              )}
          </p>
        )}
        <label>
          {translate("任务名称", "Task Name")}
          <UiInput
            required
            aria-label={translate("任务名称", "Task Name")}
            value={value.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder={translate(
              "例如：每天检查项目状态",
              "Schedules For example: daily check project status",
            )}
          />
        </label>
        <div className="schedule-prompt-field">
          <span>{translate("任务指令", "Task Commands")}</span>
          <div className="schedule-rich-editor">
            <RichEditor
              label={translate("定时任务指令", "Schedules Scheduled tasks command")}
              submitOnEnter={false}
              value={value.prompt}
              onChange={(prompt, ids) =>
                patch({
                  prompt,
                  mentionIds: [...new Set([...(value.mentionIds || []), ...ids])],
                })
              }
              onSubmit={() => {}}
              onFiles={() =>
                setError(
                  translate(
                    "定时任务请通过 @ 引用知识库或项目资源",
                    "Scheduled tasks should reference knowledge base or project resources with @.",
                  ),
                )
              }
              placeholder={translate(
                "输入任务，@ 引用知识库，/ 选择指令或 Skill…",
                "Enter task, @reference knowledge base,/ select command or Skill...",
              )}
              resources={
                computerId
                  ? remoteCatalog?.mentions.map((item) => ({
                      ...item,
                      kind: item.kind as import("../lib/mention-suggestions").MentionCandidate["kind"],
                    }))
                  : resources.map((r) => ({
                      id: "resource:" + r.id,
                      name: r.name,
                      kind: r.kind,
                      description:
                        r.kind === "knowledge"
                          ? translate("引用知识库", "Reference Knowledge Base")
                          : translate("引用 ", "References ") + r.kind,
                    }))
              }
              commands={commands}
            />
          </div>
          {!!value.mentionIds?.length && (
            <div className="schedule-references">
              {value.mentionIds
                .filter((id) => id.startsWith("resource:"))
                .map((id) => (
                  <span className="context-chip" key={id}>
                    {(computerId
                      ? remoteCatalog?.mentions.find((item) => item.id === id)?.name
                      : s.resources.find((r) => r.id === id.slice(9))?.name) ||
                      translate("资源已移除", "Composer Controls")}
                    <UiButton
                      type="button"
                      title={translate("移除资源引用", "Schedules Remove resource references")}
                      onClick={() =>
                        patch({
                          mentionIds: value.mentionIds?.filter((x) => x !== id),
                        })
                      }
                    >
                      ×
                    </UiButton>
                  </span>
                ))}
            </div>
          )}
        </div>
        <div className="form-row">
          <label>
            Agent
            <Select
              label={translate("定时任务 Agent", "Schedules Scheduled tasks agent")}
              value={value.agentId}
              options={s.agents
                .filter((a) => computerId || s.detections.some((d) => d.id === a.id && d.installed))
                .map((a) => ({ value: a.id, label: a.name }))}
              onValueChange={(agentId) => {
                if (agentId === value.agentId) return;
                patch({
                  agentId,
                  profileId: "",
                  nativeModel: undefined,
                  reasoningEffort: undefined,
                });
              }}
            />
          </label>
        </div>
        {computerId ? (
          <ComputerModelPicker
            deviceId={computerId}
            agentId={computerReference(value.agentId)?.id || ""}
            workspaceId={computerReference(value.workspaceId)?.id}
            nativeModel={value.nativeModel}
            profileId={computerReference(value.profileId)?.id || ""}
            disabled={saving}
            onChange={(model) =>
              patch({
                nativeModel: model.nativeModel,
                profileId: model.profileId ? computerObjectId(computerId, model.profileId) : "",
              })
            }
          />
        ) : (
          <ModelPicker
            agent={agent}
            variant="form"
            session={value}
            disabled={saving}
            patch={(data) =>
              patch({
                ...("profileId" in data ? { profileId: data.profileId! } : {}),
                ...("nativeModel" in data ? { nativeModel: data.nativeModel } : {}),
                ...("reasoningEffort" in data ? { reasoningEffort: data.reasoningEffort } : {}),
              })
            }
          />
        )}
        <div className="schedule-repeat-settings">
          <div className="form-row">
            <label>
              {translate("重复", "Repeat")}
              <Select
                label={translate("重复频率", "Repeat Frequency")}
                value={value.frequency}
                options={[
                  { value: "once", label: translate("仅一次", "One Time") },
                  { value: "daily", label: translate("每天", "Daily") },
                  { value: "weekdays", label: translate("工作日", "Weekdays") },
                  { value: "weekly", label: translate("每周", "Weekly") },
                  { value: "monthly", label: translate("每月", "Monthly") },
                  { value: "interval", label: translate("固定间隔", "Fixed Interval") },
                ]}
                onValueChange={(frequency) =>
                  patch({
                    frequency: frequency as ScheduledTask["frequency"],
                    weekdays: value.weekdays?.length ? value.weekdays : [new Date().getDay()],
                    monthDay: value.monthDay || new Date().getDate(),
                    time:
                      frequency === "once"
                        ? new Date(Date.now() + 3600000 - new Date().getTimezoneOffset() * 60000)
                            .toISOString()
                            .slice(0, 16)
                        : "09:00",
                  })
                }
              />
            </label>
            <label>
              {value.frequency === "interval"
                ? translate("间隔（分钟）", "Schedules Interval (minutes)")
                : translate("执行时间", "Execution time")}
              {value.frequency === "interval" ? (
                <UiInput
                  type="number"
                  min={1}
                  required
                  aria-label={translate("间隔分钟", "Minutes Between")}
                  value={value.intervalMinutes || ""}
                  onChange={(e) =>
                    patch({
                      intervalMinutes: Number(e.target.value),
                    })
                  }
                />
              ) : value.frequency === "once" ? (
                <DateTimePicker
                  label={translate("执行时间", "Execution time")}
                  value={value.time}
                  onChange={(time) => patch({ time })}
                />
              ) : (
                <TimePicker value={value.time} onChange={(time) => patch({ time })} />
              )}
            </label>
          </div>
          {value.frequency === "weekly" && (
            <div
              className="schedule-weekdays"
              role="group"
              aria-label={translate("每周执行日期", "Schedules Weekly execution dates")}
            >
              {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                <UiButton
                  key={day}
                  type="button"
                  aria-pressed={value.weekdays?.includes(day) || false}
                  onClick={() =>
                    patch({
                      weekdays: value.weekdays?.includes(day)
                        ? value.weekdays.filter((d) => d !== day)
                        : [...(value.weekdays || []), day],
                    })
                  }
                >
                  {
                    [
                      translate("周日", "Sunday"),
                      translate("周一", "Monday"),
                      translate("周二", "Tuesday"),
                      translate("周三", "Wednesday"),
                      translate("周四", "Thursday"),
                      translate("周五", "Friday"),
                      translate("周六", "Saturday"),
                    ][day]
                  }
                </UiButton>
              ))}
            </div>
          )}
          {value.frequency === "monthly" && (
            <label>
              {translate("每月日期", "Date of Month")}
              <UiInput
                type="number"
                min={1}
                max={31}
                required
                aria-label={translate("每月几号", "Date of Month")}
                value={value.monthDay || ""}
                onChange={(e) => patch({ monthDay: Number(e.target.value) })}
              />
              <span className="form-hint">
                {translate(
                  "当月没有该日期时，在当月最后一天执行。",
                  "When there is no such date in the current month, execute on the last day of the current month.",
                )}
              </span>
            </label>
          )}
        </div>
        <details className="schedule-advanced">
          <summary>
            <span>{translate("高级选项", "Advanced options")}</span>
            <small>
              {value.exclusions?.length
                ? translate("{0} 条禁用规则 · ", "{0} disabled rules · ", value.exclusions.length)
                : ""}
              {translate("禁用时间、输出与更多", " Schedules Disable time, output, and more")}
            </small>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="form-stack schedule-advanced-fields">
            <ScheduleExclusions
              value={value.exclusions}
              open={exclusionsOpen}
              onOpenChange={setExclusionsOpen}
              disabled={saving}
              onChange={(exclusions) => patch({ exclusions })}
            />
            <label>
              {translate("输出目标", "Output Goal")}
              <Select
                label={translate("定时任务输出目标", "Schedules Scheduled tasks output target")}
                value={value.outputTarget || "result"}
                disabled={saving}
                options={[
                  { value: "result", label: translate("执行结果", "Execution Results") },
                  { value: "task-inbox", label: translate("任务收件箱", "Task inbox") },
                ]}
                onValueChange={(outputTarget) =>
                  patch({ outputTarget: outputTarget as ScheduledTask["outputTarget"] })
                }
              />
              <span className="form-hint">
                {value.outputTarget === "task-inbox"
                  ? translate(
                      "检查发现的可执行工作会逐项提交到收件箱。开启自动调度后，待执行任务会自动启动。执行结果保留在本轮记录中。",
                      "When you open an automatic schedule, the task starts automatically. The results of the execution are kept in the current round record.",
                    )
                  : translate(
                      "将本轮答复和文件保留在执行记录中。",
                      "Keep the current reply and files in the execution record.",
                    )}
              </span>
            </label>
            <details className="schedule-output-help">
              <summary>
                {translate("如何生成待处理任务", "Schedules How to generate pending tasks")}
              </summary>
              <p className="form-hint">
                {translate(
                  "输出目标选择“任务收件箱”后，系统会自动要求执行器通过提案工具提交独立任务，附上发现依据。工具成功返回任务编号才代表已接收；工具不可用或提交失败会保留在执行结果中。你可以在任务收件箱核对、补充或清理。",
                  'After the output target has been selected as the " task inbox ", the system automatically requires the executor to submit a separate task through the proposal tool with a basis for discovery. The tool is successfully returned to the task number before it is received; the tool is not available or the submission failed will remain in the execution results. You can check, supplement or clean the task in the case.',
                )}
              </p>
              <p className="form-hint">
                {translate(
                  "外部系统、聊天渠道和插件的接入步骤与测试入口，可在定时任务页面的“接入说明”中查看。",
                  'Access steps and test entrances to external systems, chat channels and plug-ins can be viewed in the " Access Notes " on scheduled task pages.',
                )}
              </p>
            </details>
            <label>
              {translate("执行权限", "Execution permissions")}
              <Select
                label={translate("定时任务权限", "Schedules Scheduled tasks permissions")}
                value={value.permissionMode}
                options={permissions}
                onValueChange={(permissionMode) =>
                  patch({ permissionMode: normalizePermissionMode(permissionMode) })
                }
              />
            </label>
            <label>
              {translate("项目（可选）", "Schedules Project (optional)")}
              <Select
                label={translate("定时任务项目", "Schedules Scheduled tasks project")}
                value={value.workspaceId}
                options={[
                  { value: "", label: translate("不关联项目", "No linked project") },
                  ...s.workspaces.map((w) => ({ value: w.id, label: w.name })),
                ]}
                onValueChange={(workspaceId) => patch({ workspaceId })}
              />
            </label>
            <ScheduleNotificationPicker
              computerId={computerId}
              value={value.notificationChannelIds || []}
              disabled={saving}
              onChange={(notificationChannelIds) => patch({ notificationChannelIds })}
            />
          </div>
        </details>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="modal-actions">
          <UiButton type="button" className="secondary" disabled={saving} onClick={onClose}>
            {translate("取消", "Cancel")}
          </UiButton>
          <UiButton type="submit" className="primary" loading={saving}>
            {saving ? translate("正在保存…", "Saving…") : translate("保存任务", "Save task")}
          </UiButton>
        </div>
      </ModalForm>
    </Modal>
  );
}
