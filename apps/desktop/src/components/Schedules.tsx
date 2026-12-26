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
    label: "请求批准",
    description: "需要审批时等待你在执行详情中确认，可能无法无人值守完成。",
  },
  {
    value: "auto",
    label: "自动审批",
    description: "按 Agent 的自动审批策略执行，部分操作仍可能需要批准。",
  },
  {
    value: "full",
    label: "完全访问",
    description: "按 Agent 的完全访问模式执行，请确认任务指令与工作目录。",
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
      <span className="schedule-pagination-total">共 {total} 条</span>
      <div className="schedule-pagination-pages" role="group" aria-label="选择页码">
        <UiButton
          type="button"
          className="schedule-page-button"
          title="上一页"
          aria-label="上一页"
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
              aria-label={`第 ${number + 1} 页`}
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
          title="下一页"
          aria-label="下一页"
          disabled={current === pages - 1}
          onClick={() => onChange(current + 1)}
        >
          <ChevronRight size={15} aria-hidden="true" />
        </UiButton>
      </div>
      <span className="schedule-pagination-size">5 条 / 页</span>
      <span
        className="schedule-pagination-status"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        第 {current + 1} 页，共 {pages} 页
      </span>
    </nav>
  );
}
function runDuration(started: number, finishedAt?: number) {
  if (!finishedAt || finishedAt < started) return "—";
  const seconds = Math.floor((finishedAt - started) / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}
const statusLabels: Record<string, string> = {
  thinking: "执行中",
  approval: "等待批准",
  completed: "已完成",
  error: "失败",
  cancelled: "已停止",
  idle: "待执行",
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
      const message = removed ? `已清理 ${removed} 条执行记录` : "选中的执行记录已变化";
      useHub
        .getState()
        .notify(historyComplete ? message : `${message}，请重新打开详情加载剩余记录。`);
      onClose();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal
      title="清理执行记录"
      className="schedule-cleanup-modal"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <div className="lumo-segmented" role="tablist" aria-label="清理方式">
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
            {value === "selected" ? "勾选记录" : "按位置清理"}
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
            ? "可跨页勾选。关联会话和文件会保留。"
            : "选择一条记录作为分界，清理它之前已结束的记录。分界记录、关联会话和文件会保留。"}
        </p>
        <ol className="schedule-cleanup-list" aria-label="选择执行记录">
          {task.runs.slice(page * 5, page * 5 + 5).map((run, index) => {
            const available = clearable.has(run.id);
            const includes =
              mode === "selected"
                ? ids.has(run.id)
                : boundaryIndex >= 0 && page * 5 + index > boundaryIndex;
            const date = new Date(run.started).toLocaleString("zh-CN", { hour12: false });
            const status =
              run.dispatchState === "unknown"
                ? "派发待核对"
                : run.dispatchState === "not-started"
                  ? "未启动"
                  : statusLabels[run.status] || "状态未知";
            return (
              <li key={run.id} className={includes && available ? "is-selected" : undefined}>
                <label>
                  {mode === "selected" ? (
                    <Checkbox
                      aria-label={`选择 ${date} 的执行记录`}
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
                      aria-label={`以 ${date} 的执行记录为分界`}
                      checked={run.id === boundaryId}
                      disabled={pending}
                      onChange={() => setBoundaryId(run.id)}
                    />
                  )}
                  <time dateTime={new Date(run.started).toISOString()}>{date}</time>
                  <span>{available ? status : `${status} · 保留`}</span>
                </label>
              </li>
            );
          })}
        </ol>
        <Pagination page={page} total={task.runs.length} onChange={setPage} label="清理记录分页" />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="modal-actions schedule-cleanup-actions">
        <span role="status">
          {mode === "selected"
            ? `已选 ${count} 条`
            : boundary
              ? `分界 ${new Date(boundary.started).toLocaleString("zh-CN", { hour12: false })} · 可清理 ${count} 条`
              : "请选择分界记录"}
        </span>
        <UiButton className="secondary" disabled={pending} onClick={onClose}>
          取消
        </UiButton>
        <UiButton
          className="primary danger"
          disabled={!count || pending}
          loading={pending}
          onClick={() => void submit()}
        >
          {count ? `清理 ${count} 条记录` : "清理记录"}
        </UiButton>
      </div>
    </Modal>
  );
}
function scheduleFrequency(task: ScheduledTask) {
  switch (task.frequency) {
    case "once":
      return "仅一次";
    case "daily":
      return `每天 ${task.time}`;
    case "weekdays":
      return `工作日 ${task.time}`;
    case "weekly":
      return `每周 ${(task.weekdays || []).map((day) => "日一二三四五六"[day]).join("、")} ${task.time}`;
    case "monthly":
      return `每月 ${task.monthDay || 1} 日 ${task.time}`;
    case "interval":
      return `每 ${task.intervalMinutes} 分钟`;
  }
}
function scheduleNextRun(task: ScheduledTask) {
  if (task.enabled) return `下次执行：${new Date(task.nextRun).toLocaleString("zh-CN")}`;
  return task.frequency === "once" && task.lastTriggeredAt
    ? "一次性已触发（不代表执行成功）"
    : "已暂停";
}
function scheduleActivity(task: ScheduledTask, sessions: Session[]) {
  const run = task.runs[0];
  if (!run || (run.status !== "thinking" && run.status !== "approval")) return;
  const session = sessions.find((item) => item.id === run.sessionId);
  if (session ? !sessionBusy(session) : run.dispatchState === "unknown") return;
  return (session?.status || run.status) === "approval" ? "等待审批" : "执行中";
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
      setError(`定时任务「${task.name}」：${errorText(e)}`);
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
      else s.notify("这个定时任务可能已被移除。");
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
          <h1>定时任务</h1>
          <p>让 Agent 按计划处理重复的工作。</p>
        </div>
        <div className="schedule-heading-actions">
          <ComputerScopePicker section="schedules" />
          <UiButton
            className="secondary"
            aria-label="定时任务设置"
            onClick={() => setShowSettings(true)}
          >
            <Settings2 size={15} />
            设置
          </UiButton>
          <UiButton
            className="secondary"
            onClick={() => s.update({ page: "inbox", inboxShowSources: true })}
          >
            接入说明 <ArrowUpRight size={13} />
          </UiButton>
          <UiButton className="primary" onClick={create}>
            <Plus size={16} />
            新建任务
          </UiButton>
        </div>
      </div>
      {showSettings && (
        <ScheduleSettings computerId={remoteScope} onClose={() => setShowSettings(false)} />
      )}
      {!tasks.length && !computerStatus.initial && (
        <Empty title="安排下一件事" description="在指定时间开始任务，或设置定期执行。">
          <UiButton className="secondary" onClick={create}>
            创建定时任务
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
            {computerPage.scope === "local" ? "重试保存当前状态" : "重新读取执行电脑"}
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
                  · {s.workspaces.find((w) => w.id === t.workspaceId)?.name || "未关联项目"}
                </small>
              </div>
              <span className={`schedule-plan-status${t.enabled ? " is-enabled" : ""}`}>
                {t.enabled ? "已启用" : "已暂停"}
              </span>
            </div>
            <div className="schedule-card-prompt">
              <SchedulePrompt text={t.prompt} compact />
            </div>
            {!!t.exclusions?.length && (
              <p className="schedule-card-exclusions">已设置 {t.exclusions.length} 条禁用规则</p>
            )}
            {(t.enabled || (t.frequency === "once" && t.lastTriggeredAt)) && (
              <p className="schedule-card-next">{scheduleNextRun(t)}</p>
            )}
            <div className="schedule-actions" role="group" aria-label={`${t.name}任务操作`}>
              <UiButton
                className="schedule-notification-tag"
                title="切换或管理通知方式"
                aria-label={`${t.name}通知方式：${t.notificationChannelIds?.length ? `${t.notificationChannelIds.length} 个通知渠道` : "系统通知"}`}
                aria-haspopup="dialog"
                onClick={() => {
                  setNotificationTask(t);
                  setNotificationIds(t.notificationChannelIds || []);
                  setNotificationError("");
                }}
              >
                <Bell size={13} />
                {t.notificationChannelIds?.length
                  ? `${t.notificationChannelIds.length} 个通知渠道`
                  : "系统通知"}
                <ChevronDown size={12} />
              </UiButton>
              <UiButton
                className="icon-button"
                title={`立即运行 ${t.name}`}
                disabled={starting.has(t.id) || isScheduledTaskBusy(t.id)}
                loading={starting.has(t.id)}
                onClick={() => void startRun(t)}
              >
                <Play size={15} />
              </UiButton>
              <UiButton
                className="icon-button"
                title={t.enabled ? `暂停 ${t.name}` : `启用 ${t.name}`}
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
                title={`编辑 ${t.name}`}
                onClick={() => openEditor(t.id)}
              >
                <Pencil size={15} />
              </UiButton>
              <UiButton
                className="icon-button"
                title={`删除 ${t.name}`}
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
                执行记录{" "}
                <span className="schedule-run-count">
                  {computerScheduleSource(t)?.runsTotal ?? t.runs.length}
                </span>
                {scheduleActivity(t, s.sessions)}
              </span>
              <UiButton
                className="text-button"
                aria-label={`查看 ${t.name} 详情`}
                onClick={() => showDetail(t)}
              >
                查看详情 <ChevronRight size={14} />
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
              <section className="schedule-plan-overview" aria-label="计划概览">
                <div className="schedule-plan-summary">
                  <span className="schedule-plan-symbol">
                    <Clock3 size={23} />
                  </span>
                  <div>
                    <span className="schedule-plan-eyebrow">执行计划</span>
                    <div className="schedule-plan-frequency">
                      <strong>{scheduleFrequency(t)}</strong>
                      <span className={`schedule-plan-status${t.enabled ? " is-enabled" : ""}`}>
                        <span aria-hidden="true" />
                        {t.enabled ? "已启用" : "已暂停"}
                      </span>
                    </div>
                    <p>
                      {t.enabled || (t.frequency === "once" && t.lastTriggeredAt)
                        ? scheduleNextRun(t)
                        : "计划已暂停，可随时手动运行"}
                    </p>
                  </div>
                </div>
                <dl className="schedule-plan-meta">
                  <div>
                    <Bot size={16} />
                    <div>
                      <dt>执行 Agent / 模型</dt>
                      <dd>
                        {s.agents.find((a) => a.id === t.agentId)?.name || "Agent 不可用"}
                        <small>
                          {s.profiles.find((p) => p.id === t.profileId)?.name ||
                            t.nativeModel ||
                            "Agent 默认模型"}
                        </small>
                      </dd>
                    </div>
                  </div>
                  <div>
                    <FolderOpen size={16} />
                    <div>
                      <dt>执行项目</dt>
                      <dd title={s.workspaces.find((w) => w.id === t.workspaceId)?.path}>
                        {s.workspaces.find((w) => w.id === t.workspaceId)?.name || "未关联项目"}
                        <small>
                          {t.outputTarget === "task-inbox" ? "输出到任务收件箱" : "输出到会话"}
                        </small>
                      </dd>
                    </div>
                  </div>
                  <div>
                    <ShieldCheck size={16} />
                    <div>
                      <dt>执行权限</dt>
                      <dd>{permissionLabel(t.permissionMode)}</dd>
                    </div>
                  </div>
                  <div>
                    <Bell size={16} />
                    <div>
                      <dt>通知方式</dt>
                      <dd>
                        {t.notificationChannelIds?.length
                          ? `${t.notificationChannelIds.length} 个通知渠道`
                          : "系统通知"}
                      </dd>
                    </div>
                  </div>
                </dl>
              </section>
              {!!t.exclusions?.length && (
                <details className="schedule-plan-instruction">
                  <summary>
                    <Clock3 size={15} />
                    <span>禁用时间 · {t.exclusions.length} 条规则</span>
                    <ChevronDown size={14} />
                  </summary>
                  <ul className="schedule-exclusion-summary">
                    {t.exclusions.map((rule, index) => (
                      <li key={index}>{scheduleExclusionText(rule)}</li>
                    ))}
                  </ul>
                  <p className="form-hint">
                    命中任一规则时跳过自动执行，不补跑；手动运行仍可使用。时间使用执行电脑的时区。
                  </p>
                </details>
              )}
              <details className="schedule-plan-instruction" aria-label="完整任务指令">
                <summary>
                  <FileText size={15} />
                  <span>任务指令</span>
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
                      执行记录 <span className="schedule-run-count">{t.runs.length}</span>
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
                        清理记录
                      </UiButton>
                      {t.runs.some((r) => r.dispatchState === "unknown") && (
                        <UiButton
                          className="secondary schedule-history-refresh"
                          disabled={pending}
                          loading={pendingAction === `refresh:${t.id}`}
                          onClick={() => void perform(refreshScheduledRuns, `refresh:${t.id}`)}
                        >
                          重新核对执行记录
                        </UiButton>
                      )}
                    </div>
                  </div>
                  <ol className="schedule-run-list" aria-label={`${t.name}执行记录`}>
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
                            ? "未启动"
                            : status === "unknown"
                              ? "派发待核对"
                              : statusLabels[status] || "状态未知";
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
                          ? s.agents.find((a) => a.id === session.agentId)?.name || "Agent 已移除"
                          : "历史 Agent 未记录";
                        const projectName = session
                          ? s.workspaces.find((w) => w.id === session.workspaceId)?.name ||
                            session.directory ||
                            "未关联项目"
                          : "历史项目未记录";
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
                                  {new Date(r.started).toLocaleString("zh-CN", { hour12: false })}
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
                                    : "历史权限未记录"}
                                </span>
                                <span>
                                  {status === "thinking" || status === "approval"
                                    ? "进行中"
                                    : runDuration(r.started, result?.finishedAt)}
                                </span>
                              </div>
                              {hasDelivery && (
                                <p className="schedule-run-preview">
                                  {result?.text ||
                                    (result?.files.length
                                      ? `${result.files.length} 个交付文件`
                                      : "执行电脑已保存交付结果，打开详情查看。")}
                                </p>
                              )}
                              {!hasDelivery && (
                                <p className="schedule-run-preview schedule-muted">
                                  {status === "thinking" || status === "approval"
                                    ? "任务正在执行，完成后可查看交付结果。"
                                    : status === "unknown"
                                      ? "正在核对派发结果，核对完成前会保留此记录。"
                                      : status === "completed"
                                        ? "本次执行未生成交付内容。"
                                        : "暂无交付结果。"}
                                </p>
                              )}
                            </div>
                            <div className="schedule-run-actions">
                              <UiButton
                                className="secondary"
                                onClick={() => setSelectedRun({ taskId: t.id, runId: r.id })}
                                aria-label={`查看${new Date(r.started).toLocaleString("zh-CN")}的执行详情`}
                              >
                                {status === "approval" ? "处理审批" : "查看详情"}
                                <ArrowUpRight size={13} />
                              </UiButton>
                              {hasDelivery && (
                                <UiButton
                                  className="text-button schedule-delivery-link"
                                  onClick={() => setSelectedRun({ taskId: t.id, runId: r.id })}
                                  aria-label={`查看${new Date(r.started).toLocaleString("zh-CN")}的交付结果`}
                                >
                                  查看交付
                                  {result?.files.length ? ` · ${result.files.length} 个文件` : ""}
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
                                  核对未启动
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
                    label={`${t.name}执行记录分页`}
                    onChange={(page) => setHistoryPages((pages) => ({ ...pages, [t.id]: page }))}
                  />
                </section>
              )}

              {!t.runs.length && (
                <section className="schedule-history schedule-history-empty" aria-label="执行记录">
                  <h3>
                    <History size={15} />
                    执行记录 <span className="schedule-run-count">0</span>
                  </h3>
                  <div className="schedule-no-runs">
                    <span className="schedule-empty-symbol">
                      <History size={24} />
                    </span>
                    <strong>还没有执行记录</strong>
                    <p>任务按计划运行后，执行状态和交付结果会显示在这里。</p>
                    <UiButton
                      className="secondary"
                      disabled={starting.has(t.id) || isScheduledTaskBusy(t.id)}
                      loading={starting.has(t.id)}
                      onClick={() => void startRun(t)}
                    >
                      <Play size={14} />
                      立即运行一次
                    </UiButton>
                  </div>
                </section>
              )}
            </div>
            <div className="modal-actions">
              <UiButton className="secondary" onClick={() => setDetailTaskId(null)}>
                关闭
              </UiButton>
              <UiButton className="primary" onClick={() => openEditor(t.id)}>
                <Pencil size={14} />
                编辑任务
              </UiButton>
            </div>
          </Modal>
        ))}
      <Pagination
        page={currentPage}
        total={tasks.length}
        label="定时任务分页"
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
          title="通知方式"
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
              取消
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
              {pending ? "正在保存…" : "保存"}
            </UiButton>
          </div>
        </Modal>
      )}
      {selectedTask && selectedRecord && (
        <Suspense
          fallback={
            <Modal title="执行详情" onClose={() => setSelectedRun(null)}>
              <p role="status">正在加载执行详情…</p>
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
          title="删除定时计划"
          onClose={() => {
            if (!pending) setDeleting(null);
          }}
        >
          <p>
            删除「{deleting.name}
            」的未来计划及卡片内执行记录。已生成的本地文件会保留，此操作不会停止运行中的任务。
          </p>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <div className="form-actions">
            <UiButton className="secondary" disabled={pending} onClick={() => setDeleting(null)}>
              取消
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
              {pending ? "正在保存…" : "删除计划"}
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
      title="定时任务设置"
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
          执行记录保留时间
          <Select
            label="执行记录保留时间"
            disabled={saving || loading}
            value={days}
            onValueChange={setDays}
            options={[
              { value: "7", label: "7 天" },
              { value: "30", label: "30 天" },
              { value: "90", label: "90 天" },
              { value: "0", label: "永久保留" },
            ]}
          />
        </label>
        <p className="schedule-settings-help">
          自动清理超过保留时间的已结束记录，进行中和待核对的记录会继续保留。
        </p>
        <p className="schedule-settings-help">
          {computerId
            ? `此设置对 ${computerName(computerId)} 上的定时任务生效，关联会话与文件会保留。`
            : "此设置对所有定时任务生效，关联会话与文件会保留。"}
        </p>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="modal-actions">
          <UiButton type="button" className="secondary" disabled={saving} onClick={onClose}>
            取消
          </UiButton>
          <UiButton
            type="submit"
            className="primary"
            loading={saving}
            disabled={loading || !loaded}
          >
            {saving ? "正在保存…" : loading ? "正在读取…" : "保存设置"}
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
      title={task.name ? "编辑定时任务" : "新建定时任务"}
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
            在 {computerName(computerId)} 调度 · 时间使用{" "}
            {computerScheduleSource(task)?.timezone || "执行电脑的时区"}
          </p>
        )}
        <label>
          任务名称
          <UiInput
            required
            aria-label="任务名称"
            value={value.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder="例如：每天检查项目状态"
          />
        </label>
        <div className="schedule-prompt-field">
          <span>任务指令</span>
          <div className="schedule-rich-editor">
            <RichEditor
              label="定时任务指令"
              submitOnEnter={false}
              value={value.prompt}
              onChange={(prompt, ids) =>
                patch({
                  prompt,
                  mentionIds: [...new Set([...(value.mentionIds || []), ...ids])],
                })
              }
              onSubmit={() => {}}
              onFiles={() => setError("定时任务请通过 @ 引用知识库或项目资源")}
              placeholder="输入任务，@ 引用知识库，/ 选择指令或 Skill…"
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
                      description: r.kind === "knowledge" ? "引用知识库" : "引用 " + r.kind,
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
                      : s.resources.find((r) => r.id === id.slice(9))?.name) || "资源已移除"}
                    <UiButton
                      type="button"
                      title="移除资源引用"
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
              label="定时任务 Agent"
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
              重复
              <Select
                label="重复频率"
                value={value.frequency}
                options={[
                  { value: "once", label: "仅一次" },
                  { value: "daily", label: "每天" },
                  { value: "weekdays", label: "工作日" },
                  { value: "weekly", label: "每周" },
                  { value: "monthly", label: "每月" },
                  { value: "interval", label: "固定间隔" },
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
              {value.frequency === "interval" ? "间隔（分钟）" : "执行时间"}
              {value.frequency === "interval" ? (
                <UiInput
                  type="number"
                  min={1}
                  required
                  aria-label="间隔分钟"
                  value={value.intervalMinutes || ""}
                  onChange={(e) =>
                    patch({
                      intervalMinutes: Number(e.target.value),
                    })
                  }
                />
              ) : value.frequency === "once" ? (
                <DateTimePicker
                  label="执行时间"
                  value={value.time}
                  onChange={(time) => patch({ time })}
                />
              ) : (
                <TimePicker value={value.time} onChange={(time) => patch({ time })} />
              )}
            </label>
          </div>
          {value.frequency === "weekly" && (
            <div className="schedule-weekdays" role="group" aria-label="每周执行日期">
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
                  {["周日", "周一", "周二", "周三", "周四", "周五", "周六"][day]}
                </UiButton>
              ))}
            </div>
          )}
          {value.frequency === "monthly" && (
            <label>
              每月日期
              <UiInput
                type="number"
                min={1}
                max={31}
                required
                aria-label="每月几号"
                value={value.monthDay || ""}
                onChange={(e) => patch({ monthDay: Number(e.target.value) })}
              />
              <span className="form-hint">当月没有该日期时，在当月最后一天执行。</span>
            </label>
          )}
        </div>
        <details className="schedule-advanced">
          <summary>
            <span>高级选项</span>
            <small>
              {value.exclusions?.length ? `${value.exclusions.length} 条禁用规则 · ` : ""}
              禁用时间、输出与更多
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
              输出目标
              <Select
                label="定时任务输出目标"
                value={value.outputTarget || "result"}
                disabled={saving}
                options={[
                  { value: "result", label: "执行结果" },
                  { value: "task-inbox", label: "任务收件箱" },
                ]}
                onValueChange={(outputTarget) =>
                  patch({ outputTarget: outputTarget as ScheduledTask["outputTarget"] })
                }
              />
              <span className="form-hint">
                {value.outputTarget === "task-inbox"
                  ? "检查发现的可执行工作会逐项提交到收件箱。开启自动调度后，待执行任务会自动启动。执行结果保留在本轮记录中。"
                  : "将本轮答复和文件保留在执行记录中。"}
              </span>
            </label>
            <details className="schedule-output-help">
              <summary>如何生成待处理任务</summary>
              <p className="form-hint">
                输出目标选择“任务收件箱”后，系统会自动要求执行器通过提案工具提交独立任务，附上发现依据。工具成功返回任务编号才代表已接收；工具不可用或提交失败会保留在执行结果中。你可以在任务收件箱核对、补充或清理。
              </p>
              <p className="form-hint">
                外部系统、聊天渠道和插件的接入步骤与测试入口，可在定时任务页面的“接入说明”中查看。
              </p>
            </details>
            <label>
              执行权限
              <Select
                label="定时任务权限"
                value={value.permissionMode}
                options={permissions}
                onValueChange={(permissionMode) =>
                  patch({ permissionMode: normalizePermissionMode(permissionMode) })
                }
              />
            </label>
            <label>
              项目（可选）
              <Select
                label="定时任务项目"
                value={value.workspaceId}
                options={[
                  { value: "", label: "不关联项目" },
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
            取消
          </UiButton>
          <UiButton type="submit" className="primary" loading={saving}>
            {saving ? "正在保存…" : "保存任务"}
          </UiButton>
        </div>
      </ModalForm>
    </Modal>
  );
}
