import { Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useState, useEffect, useLayoutEffect, useRef, lazy, Suspense } from "react";
import {
  Clock3,
  Bell,
  Plus,
  Play,
  Pause,
  Pencil,
  ArrowUpRight,
  ChevronDown,
  Trash2,
} from "lucide-react";
import { useHub } from "../lib/store";
import { uid, errorText } from "../lib/bridge";
import type { ScheduledTask } from "../lib/types";
import {
  runScheduledTask,
  saveScheduledTask,
  setScheduledTaskEnabled,
  deleteScheduledTask,
  isScheduledTaskBusy,
  scheduledRunState,
  scheduledRunResult,
  refreshScheduledRuns,
  resolveUnacceptedScheduledRun,
} from "../lib/schedules";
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
import "./Schedules.less";
const ScheduleRunDetails = lazy(() => import("./ScheduleRunDetails"));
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
function SchedulePrompt({ id, name, prompt }: { id: string; name: string; prompt: string }) {
  const measurement = useRef<HTMLParagraphElement>(null);
  const measuredText = useRef<HTMLSpanElement>(null);
  const measuredSuffix = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const text = prompt.trimEnd();
  const [preview, setPreview] = useState(text);
  const overflowing = preview !== text;
  useLayoutEffect(() => {
    const element = measurement.current;
    const content = measuredText.current;
    const suffix = measuredSuffix.current;
    if (!element || !content || !suffix) return;
    const characters = Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment);
    const measure = () => {
      if (!element.clientWidth) return;
      content.textContent = text;
      suffix.hidden = true;
      const maxHeight = parseFloat(getComputedStyle(element).lineHeight) * 2 + 1;
      if (element.scrollHeight <= maxHeight) {
        setPreview(text);
        return;
      }
      // Reserve the inline action while finding the last character that fits two lines.
      suffix.hidden = false;
      let start = 0;
      let end = characters.length;
      while (start < end) {
        const middle = Math.ceil((start + end) / 2);
        content.textContent = characters.slice(0, middle).join("").trimEnd();
        if (element.scrollHeight <= maxHeight) start = middle;
        else end = middle - 1;
      }
      setPreview(characters.slice(0, start).join("").trimEnd());
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);
  return (
    <div className="schedule-prompt-preview">
      <p id={`schedule-prompt-${id}`} className="schedule-prompt">
        <span>{expanded ? text : preview}</span>
        {(overflowing || expanded) && (
          <span className="schedule-prompt-suffix">
            {!expanded && "…"}
            <UiButton
              type="button"
              className="schedule-prompt-toggle"
              aria-label={`${expanded ? "收起" : "展开"}${name}任务内容`}
              aria-expanded={expanded}
              aria-controls={`schedule-prompt-${id}`}
              onClick={() => setExpanded((value) => !value)}
            >
              <span>{expanded ? "收起" : "展开全文"}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </UiButton>
          </span>
        )}
      </p>
      <p ref={measurement} className="schedule-prompt schedule-prompt-measure" aria-hidden="true">
        <span ref={measuredText}>{text}</span>
        <span ref={measuredSuffix} className="schedule-prompt-suffix" hidden>
          …
          <UiButton type="button" className="schedule-prompt-toggle" tabIndex={-1}>
            <span>展开全文</span>
            <ChevronDown size={13} aria-hidden="true" />
          </UiButton>
        </span>
      </p>
    </div>
  );
}
export function SchedulesPage() {
  const s = useHub();
  const [deleting, setDeleting] = useState<ScheduledTask | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notificationTask, setNotificationTask] = useState<ScheduledTask | null>(null);
  const [notificationIds, setNotificationIds] = useState<string[]>([]);
  const [notificationError, setNotificationError] = useState("");
  const [expandedHistory, setExpandedHistory] = useState<string[]>([]);
  const [selectedRun, setSelectedRun] = useState<{
    taskId: string;
    runId: string;
    path?: string;
  } | null>(null);
  const selectedTask = s.schedules?.find((t) => t.id === selectedRun?.taskId);
  const selectedRecord = selectedTask?.runs.find((r) => r.id === selectedRun?.runId);
  const perform = async (action: () => Promise<void>) => {
    setPending(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };
  const [editing, setEditing] = useState<ScheduledTask | null>(null);
  useEffect(() => {
    if (!s.scheduleTargetId) return;
    const task = s.schedules?.find((item) => item.id === s.scheduleTargetId);
    if (task) setEditing(task);
    s.update({ scheduleTargetId: undefined });
  }, [s.scheduleTargetId]);
  const create = () =>
    setEditing({
      id: uid(),
      name: "",
      prompt: "",
      agentId: s.detections.find((d) => d.installed)?.id || "",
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
      {!(s.schedules || []).length && (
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
            onClick={() => void perform(() => s.save())}
          >
            重试保存当前状态
          </UiButton>
        </div>
      )}
      {(s.schedules || []).map((t) => (
        <article className="schedule-card" key={t.id}>
          <div className="schedule-title">
            <Clock3 className="schedule-clock" size={17} />
            <div className="schedule-title-copy">
              <strong>{t.name}</strong>
              <small>
                {t.enabled
                  ? `下次执行：${new Date(t.nextRun).toLocaleString("zh-CN")}`
                  : t.frequency === "once" && t.lastTriggeredAt
                    ? "一次性已触发（不代表执行成功）"
                    : "已暂停"}{" "}
                · {s.agents.find((a) => a.id === t.agentId)?.name || "Agent 不可用"} ·{" "}
                {permissionLabel(t.permissionMode)}
                {t.outputTarget === "task-inbox" && " · 输出到任务收件箱"}
              </small>
            </div>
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
                disabled={pending || isScheduledTaskBusy(t.id)}
                onClick={() => void perform(() => runScheduledTask(t.id, true))}
              >
                <Play size={15} />
              </UiButton>
              <UiButton
                className="icon-button"
                title={t.enabled ? `暂停 ${t.name}` : `启用 ${t.name}`}
                disabled={pending}
                onClick={() => void perform(() => setScheduledTaskEnabled(t.id, !t.enabled))}
              >
                {t.enabled ? <Pause size={15} /> : <Clock3 size={15} />}
              </UiButton>
              <UiButton
                className="icon-button"
                title={`编辑 ${t.name}`}
                onClick={() => setEditing(t)}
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
          </div>
          <SchedulePrompt key={t.prompt} id={t.id} name={t.name} prompt={t.prompt} />
          {t.runs.length > 0 && (
            <section className="schedule-history">
              <div className="schedule-history-heading">
                <UiButton
                  className="schedule-history-toggle"
                  aria-expanded={expandedHistory.includes(t.id)}
                  aria-controls={`schedule-runs-${t.id}`}
                  onClick={() =>
                    setExpandedHistory((ids) =>
                      ids.includes(t.id) ? ids.filter((id) => id !== t.id) : [...ids, t.id],
                    )
                  }
                >
                  <ChevronDown size={14} />
                  <span>执行记录</span>
                  <span className="schedule-run-count">{t.runs.length}</span>
                </UiButton>
                {t.runs.some((r) => r.dispatchState === "unknown") && (
                  <UiButton
                    className="secondary schedule-history-refresh"
                    disabled={pending}
                    onClick={() => void perform(refreshScheduledRuns)}
                  >
                    重新核对执行记录
                  </UiButton>
                )}
              </div>
              <div
                id={`schedule-runs-${t.id}`}
                hidden={!expandedHistory.includes(t.id)}
                className="schedule-table-scroll"
                role="region"
                aria-label={`${t.name}执行记录表格`}
                tabIndex={0}
              >
                <table className="schedule-runs-table">
                  <caption>{t.name}的执行记录</caption>
                  <colgroup>
                    <col className="schedule-col-time" />
                    <col className="schedule-col-status" />
                    <col className="schedule-col-context" />
                    <col className="schedule-col-permission" />
                    <col className="schedule-col-duration" />
                    <col className="schedule-col-result" />
                    <col className="schedule-col-actions" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">执行时间</th>
                      <th scope="col">状态</th>
                      <th scope="col">执行环境</th>
                      <th scope="col">执行权限</th>
                      <th scope="col">耗时</th>
                      <th scope="col">交付结果</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {t.runs.map((r) => {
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
                      const hasDelivery = !!(result?.text || result?.files.length);
                      return (
                        <tr key={r.id}>
                          <td>
                            <time dateTime={new Date(r.started).toISOString()}>
                              {new Date(r.started).toLocaleDateString("zh-CN")}
                              <span>
                                {new Date(r.started).toLocaleTimeString("zh-CN", { hour12: false })}
                              </span>
                            </time>
                          </td>
                          <td>
                            <span className={`schedule-run-status is-${tone}`}>
                              <span aria-hidden="true" />
                              {label}
                            </span>
                          </td>
                          <td className="schedule-run-context">
                            <span title={agentName}>{agentName}</span>
                            <small title={projectName}>{projectName}</small>
                          </td>
                          <td>
                            {r.permissionMode ? (
                              permissionLabel(r.permissionMode)
                            ) : (
                              <span className="schedule-muted">历史权限未记录</span>
                            )}
                          </td>
                          <td className="schedule-run-duration">
                            {status === "thinking" || status === "approval" ? (
                              <span className="schedule-muted">进行中</span>
                            ) : (
                              runDuration(r.started, result?.finishedAt)
                            )}
                          </td>
                          <td className="schedule-run-result">
                            {hasDelivery ? (
                              <UiButton
                                className="text-button schedule-delivery-link"
                                onClick={() => setSelectedRun({ taskId: t.id, runId: r.id })}
                                aria-label={`查看${new Date(r.started).toLocaleString("zh-CN")}的交付结果`}
                              >
                                查看交付 <ArrowUpRight size={13} />
                                {!!result?.files.length && (
                                  <span className="schedule-file-count">
                                    {result.files.length} 个文件
                                  </span>
                                )}
                              </UiButton>
                            ) : (
                              <span className="schedule-muted">
                                {status === "thinking" || status === "approval"
                                  ? "待交付"
                                  : status === "completed"
                                    ? "无交付内容"
                                    : "—"}
                              </span>
                            )}
                          </td>
                          <td>
                            <div className="schedule-run-actions">
                              <UiButton
                                className="text-button"
                                onClick={() => setSelectedRun({ taskId: t.id, runId: r.id })}
                                aria-label={`查看${new Date(r.started).toLocaleString("zh-CN")}的执行详情`}
                              >
                                {status === "approval" ? "处理审批" : "查看详情"}
                                <ArrowUpRight size={13} />
                              </UiButton>
                              {state.dispatchState === "unknown" && (
                                <UiButton
                                  className="text-button"
                                  disabled={pending}
                                  onClick={() =>
                                    void perform(() => resolveUnacceptedScheduledRun(t.id, r.id))
                                  }
                                >
                                  核对未启动
                                </UiButton>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </article>
      ))}
      {notificationTask && (
        <Modal
          title="通知方式"
          onClose={() => {
            if (!pending) setNotificationTask(null);
          }}
        >
          <ScheduleNotificationPicker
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
              onClick={() =>
                void perform(async () => {
                  await deleteScheduledTask(deleting.id);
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
function ScheduleForm({ task, onClose }: { task: ScheduledTask; onClose: () => void }) {
  const s = useHub();
  const [original, setOriginal] = useState(() => s.schedules?.find((t) => t.id === task.id));
  const [value, setValue] = useState({
    ...task,
    permissionMode: normalizePermissionMode(task.permissionMode),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const patch = (data: Partial<ScheduledTask>) => setValue((v) => ({ ...v, ...data }));
  const agent = s.agents.find((a) => a.id === value.agentId);
  const project = s.workspaces.find((w) => w.id === value.workspaceId);
  const [commands, setCommands] = useState<AgentCommand[]>([]);
  useEffect(() => {
    let alive = true;
    const base = builtinCommands(agent?.protocol);
    setCommands(base);
    if (desktop && project)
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
    return () => {
      alive = false;
    };
  }, [agent?.id, project?.id]);
  const resources = s.resources.filter(
    (r) =>
      (project && r.path.startsWith(project.path + "/")) ||
      (s.libraryRoot && r.path.startsWith(s.libraryRoot + "/")),
  );
  return (
    <Modal
      title={task.name ? "编辑定时任务" : "新建定时任务"}
      onClose={() => {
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
            if (!original) setOriginal(useHub.getState().schedules?.find((t) => t.id === task.id));
            setError(errorText(e));
          } finally {
            setSaving(false);
          }
        }}
      >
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
              resources={resources.map((r) => ({
                id: "resource:" + r.id,
                name: r.name,
                kind: r.kind,
                description: r.kind === "knowledge" ? "引用知识库" : "引用 " + r.kind,
              }))}
              commands={commands}
            />
          </div>
          {!!value.mentionIds?.length && (
            <div className="schedule-references">
              {value.mentionIds
                .filter((id) => id.startsWith("resource:"))
                .map((id) => (
                  <span className="context-chip" key={id}>
                    {s.resources.find((r) => r.id === id.slice(9))?.name || "资源已移除"}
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
                .filter((a) => s.detections.some((d) => d.id === a.id && d.installed))
                .map((a) => ({ value: a.id, label: a.name }))}
              onValueChange={(agentId) =>
                patch({
                  agentId,
                  profileId: "",
                  nativeModel: undefined,
                  reasoningEffort: undefined,
                })
              }
            />
          </label>
        </div>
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
            <small>输出、通知、权限与项目</small>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="form-stack schedule-advanced-fields">
            <label>
              输出目标
              <Select
                label="定时任务输出目标"
                value={value.outputTarget || "result"}
                disabled={saving}
                options={[
                  { value: "result", label: "执行结果" },
                  { value: "task-inbox", label: "任务收件箱 · 确认后实施" },
                ]}
                onValueChange={(outputTarget) =>
                  patch({ outputTarget: outputTarget as ScheduledTask["outputTarget"] })
                }
              />
              <span className="form-hint">
                {value.outputTarget === "task-inbox"
                  ? "检查发现的可执行工作会逐项提交到收件箱，等待确认后实施；没有发现时不创建任务。执行结果仍保留在本轮记录中。"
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
          <UiButton type="submit" className="primary" disabled={saving}>
            {saving ? "正在保存…" : "保存任务"}
          </UiButton>
        </div>
      </ModalForm>
    </Modal>
  );
}
