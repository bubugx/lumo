import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Input, Textarea, message } from "@lumo/ui";
import {
  PanelRightOpen,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  ListTodo,
  LoaderCircle,
  Plus,
  X,
} from "lucide-react";
import { taskInboxStatus } from "@lumo/protocol/task-inbox";
import { desktop, errorText } from "../lib/bridge";
import { inboxDraft, requestSessionTask, taskInbox, useTaskInbox } from "../lib/task-inbox";
import { useHub } from "../lib/store";
import { openConversationTask } from "../lib/tool-resources";
import type { Session } from "../lib/types";
import { Modal } from "./Modal";
import "./task-connections.less";
import {
  dismissTaskSummary,
  editTaskSummary,
  initTaskSummaries,
  refreshTaskSummaries,
  selectTaskSummary,
  startTaskSummary,
  stopTaskSummary,
  summaryPhases,
  summaryRunning,
  useTaskSummaries,
} from "../lib/task-summaries";

export function ConversationTask({ session }: { session: Session }) {
  const item = useTaskInbox((s) => s.page.items.find((i) => i.sessionId === session.id));
  return (
    <div className="conversation-task-link">
      <Button
        className="plain"
        onClick={(event) =>
          item
            ? openConversationTask(session.id, item)
            : requestSessionTask(session.id, undefined, event.currentTarget)
        }
      >
        <ListTodo size={14} aria-hidden="true" />
        <span>{item ? item.title : "跟进为任务"}</span>
        {item && <small>{taskInboxStatus(item)}</small>}
        <span className="conversation-task-action" aria-hidden="true">
          {item ? <PanelRightOpen size={15} /> : <Plus size={15} />}
        </span>
      </Button>
    </div>
  );
}

export function SessionTaskDialog() {
  const { jobs, selectedId } = useTaskSummaries();
  const job = jobs.find((job) => job.id === selectedId);
  const session = useHub((state) =>
    state.sessions.find((session) => session.id === job?.sessionId),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [collapsed, setCollapsed] = useState(false);
  const readyIds = jobs
    .filter((entry) => entry.phase === "ready")
    .map((entry) => entry.id)
    .join(",");
  const pending = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      if (pending.current) return;
      const detail = (
        event as CustomEvent<{ sessionId: string; messageId?: string; returnFocus?: HTMLElement }>
      ).detail;
      const session = useHub
        .getState()
        .sessions.find((session) => session.id === detail?.sessionId && !session.archivedAt);
      if (!session) return;
      const existing = useTaskInbox
        .getState()
        .page.items.find((item) => item.sessionId === session.id);
      if (existing && !detail.messageId) {
        openConversationTask(session.id, existing);
        return;
      }
      returnFocus.current = detail.returnFocus || (document.activeElement as HTMLElement | null);
      setError("");
      startTaskSummary(session, detail.messageId);
    };
    window.addEventListener("lumo:session-task", open);
    return () => window.removeEventListener("lumo:session-task", open);
  }, []);
  useEffect(() => {
    if (!desktop) return;
    void initTaskSummaries().catch((error) => message(errorText(error), "error"));
    const refresh = () => void refreshTaskSummaries().catch(() => {});
    let refreshedAt = Date.now();
    const timer = window.setInterval(() => {
      if (useTaskSummaries.getState().jobs.some(summaryRunning)) {
        const at = Date.now();
        if (at - refreshedAt >= 5000) {
          refreshedAt = at;
          refresh();
        }
        setNow(at);
      }
    }, 1000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => setError(""), [selectedId]);
  useEffect(() => setCollapsed(false), [readyIds]);
  const hide = () => {
    if (!pending.current) selectTaskSummary(undefined);
  };
  const action = async (operation: () => Promise<unknown>) => {
    try {
      await operation();
    } catch (error) {
      message(errorText(error), "error");
    }
  };
  const generating = !!job && summaryRunning(job);
  const ready = !!job && (job.phase === "ready" || job.manual);
  const background = jobs.filter((entry) => entry.id !== selectedId);
  return (
    <>
      {!!background.length && (
        <aside className="task-summary-tray" aria-label="任务草稿进度">
          <header>
            <ListTodo size={15} aria-hidden="true" />
            <strong>任务草稿</strong>
            <span>{background.length}</span>
            <Button
              className="plain icon-button"
              aria-label={collapsed ? "展开任务草稿" : "收起任务草稿"}
              aria-expanded={!collapsed}
              aria-controls="task-summary-background-list"
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? (
                <ChevronDown size={15} aria-hidden="true" />
              ) : (
                <ChevronUp size={15} aria-hidden="true" />
              )}
            </Button>
          </header>
          <div
            id="task-summary-background-list"
            className="task-summary-tray-list"
            hidden={collapsed}
          >
            {background.map((entry) => (
              <article key={entry.id} className={`task-summary-card is-${entry.phase}`}>
                <div className="task-summary-card-heading">
                  {summaryRunning(entry) ? (
                    <LoaderCircle size={16} className="spin" aria-hidden="true" />
                  ) : entry.phase === "ready" ? (
                    <Check size={16} aria-hidden="true" />
                  ) : (
                    <CircleAlert size={16} aria-hidden="true" />
                  )}
                  <strong>
                    {summaryRunning(entry) ? "正在整理任务" : summaryPhases[entry.phase]}
                  </strong>
                  <Button
                    className="plain icon-button"
                    aria-label={`关闭任务草稿：${entry.sourceName}`}
                    title={summaryRunning(entry) ? "停止并关闭草稿" : "关闭草稿"}
                    onClick={() => void action(() => dismissTaskSummary(entry.id))}
                  >
                    <X size={14} aria-hidden="true" />
                  </Button>
                </div>
                <p title={entry.sourceName}>{entry.sourceName}</p>
                <div className="task-summary-card-actions">
                  <span>
                    {summaryRunning(entry)
                      ? `${summaryPhases[entry.phase]} · ${Math.max(0, Math.floor((now - entry.startedAt) / 1000))} 秒`
                      : entry.phase === "ready"
                        ? "等待你审查，尚未创建任务"
                        : "可查看原因并重新生成"}
                  </span>
                  <Button
                    className={entry.phase === "ready" ? "primary" : "secondary"}
                    onClick={() => {
                      returnFocus.current = document.activeElement as HTMLElement | null;
                      selectTaskSummary(entry.id);
                    }}
                  >
                    {entry.phase === "ready" ? "审查并创建" : "查看"}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        </aside>
      )}
      {job && (
        <Modal
          title="从会话创建任务"
          className="session-task-modal"
          onExitComplete={() => {
            if (returnFocus.current?.isConnected)
              returnFocus.current.focus({ preventScroll: true });
          }}
          onClose={hide}
        >
          <form
            className="session-task-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (
                pending.current ||
                generating ||
                !ready ||
                !session ||
                session.archivedAt ||
                !job.title.trim() ||
                !job.instruction.trim()
              )
                return;
              pending.current = true;
              setBusy(true);
              setError("");
              try {
                await taskInbox.fromSession(
                  session.id,
                  {
                    ...inboxDraft(),
                    title: job.title.trim(),
                    instruction: job.instruction.trim(),
                    workspaceId: session.workspaceId || "",
                    agentId: session.agentId || inboxDraft().agentId,
                    profileId: session.profileId || "",
                    nativeModel: session.nativeModel,
                    reasoningEffort: session.reasoningEffort,
                    permissionMode: session.permissionMode || "ask",
                  },
                  job.linked,
                  job.id,
                  job.messageId,
                );
                await dismissTaskSummary(job.id).catch((error) =>
                  message(errorText(error), "error"),
                );
                message(
                  job.linked
                    ? "已关联任务，可在会话顶部跟进状态。"
                    : "任务已创建，可在任务管理中查看并开始执行。",
                  "success",
                );
              } catch (error) {
                setError(errorText(error));
              } finally {
                pending.current = false;
                setBusy(false);
              }
            }}
          >
            <p className="task-connection-hint">
              来源：{job.sourceName}
              {job.messageId ? " · 所选消息" : ""}
            </p>
            <div className={`task-summary-progress is-${job.phase}`}>
              <div className="task-summary-status">
                {generating ? (
                  <LoaderCircle className="spin" size={18} aria-hidden="true" />
                ) : job.phase === "ready" ? (
                  <Check size={18} aria-hidden="true" />
                ) : (
                  <CircleAlert size={18} aria-hidden="true" />
                )}
                <strong role="status" aria-live="polite" aria-atomic="true">
                  {summaryPhases[job.phase]}
                </strong>
                <span>
                  {generating
                    ? `${Math.max(0, Math.floor((now - job.startedAt) / 1000))} 秒`
                    : job.agentName}
                </span>
              </div>
              {generating && (
                <>
                  <div
                    className="task-summary-track"
                    role="progressbar"
                    aria-label={summaryPhases[job.phase]}
                  >
                    <span />
                  </div>
                  <ol className="task-summary-steps" aria-label="整理步骤">
                    {["准备资料", "归纳任务", "检查结果"].map((label, index) => {
                      const step = ["queued", "preparing", "connecting"].includes(job.phase)
                        ? 0
                        : job.phase === "generating"
                          ? 1
                          : 2;
                      return (
                        <li
                          key={label}
                          aria-current={index === step ? "step" : undefined}
                          data-complete={index < step || undefined}
                        >
                          <span>
                            {index < step ? <Check size={11} aria-hidden="true" /> : index + 1}
                          </span>
                          {label}
                        </li>
                      );
                    })}
                  </ol>
                </>
              )}
              <p className="task-connection-hint">
                {generating
                  ? `由 ${job.agentName} 整理，可以关闭窗口继续其他工作，完成后会提醒你审查。`
                  : job.phase === "ready"
                    ? "请核对任务名称和说明，也可以直接编辑；确认后才会创建任务。"
                    : "可以重新生成，或自行填写任务信息。"}
              </p>
            </div>
            {job.error && (
              <p className="task-connection-error" role="alert">
                {job.error}
              </p>
            )}
            {!generating && (
              <div className="task-summary-retry">
                <Button
                  type="button"
                  className="plain"
                  disabled={busy || !session}
                  onClick={() =>
                    void action(async () => {
                      await dismissTaskSummary(job.id);
                      startTaskSummary(session!, job.messageId);
                    })
                  }
                >
                  重新生成
                </Button>
                {!ready && (
                  <Button
                    type="button"
                    className="secondary"
                    onClick={() => editTaskSummary(job.id, { manual: true })}
                  >
                    自行填写
                  </Button>
                )}
              </div>
            )}
            <label>
              <span>任务名称</span>
              <Input
                autoFocus
                aria-label="任务名称"
                maxLength={160}
                value={job.title}
                disabled={busy || generating || !ready}
                onChange={(event) => editTaskSummary(job.id, { title: event.target.value })}
                placeholder={generating ? "正在整理任务名称…" : "填写任务名称"}
              />
            </label>
            <label>
              <span>任务说明</span>
              <Textarea
                aria-label="任务说明"
                maxLength={16000}
                rows={6}
                value={job.instruction}
                disabled={busy || generating || !ready}
                onChange={(event) => editTaskSummary(job.id, { instruction: event.target.value })}
                placeholder={generating ? "正在归纳目标、范围和验收要求…" : "填写任务说明"}
              />
            </label>
            {!job.messageId && session?.mode !== "team" && (
              <label className="session-task-option">
                <Checkbox
                  checked={job.linked}
                  disabled={busy}
                  onChange={(event) => editTaskSummary(job.id, { linked: event.target.checked })}
                />
                <span>
                  在原会话中跟进<small>保留会话内容，任务状态随执行进展更新。</small>
                </span>
              </label>
            )}
            {!job.linked && (
              <p className="task-connection-hint">
                创建后等待你开始执行，来源会话会保留在任务记录中。
              </p>
            )}
            {(!session || session.archivedAt) && (
              <p className="task-connection-error" role="alert">
                来源会话已移除或归档，请保留草稿后重新选择来源。
              </p>
            )}
            {error && (
              <p className="task-connection-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              {generating ? (
                <>
                  <Button
                    type="button"
                    className="plain"
                    onClick={() => void action(() => stopTaskSummary(job.id))}
                  >
                    停止生成
                  </Button>
                  <Button type="button" className="secondary" onClick={hide}>
                    后台继续
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    type="button"
                    className="plain"
                    disabled={busy}
                    onClick={() => void action(() => dismissTaskSummary(job.id))}
                  >
                    取消
                  </Button>
                  <Button type="button" className="secondary" disabled={busy} onClick={hide}>
                    稍后审查
                  </Button>
                </>
              )}
              <Button
                className="primary"
                loading={busy}
                disabled={
                  busy ||
                  generating ||
                  !ready ||
                  !session ||
                  !!session.archivedAt ||
                  !job.title.trim() ||
                  !job.instruction.trim()
                }
              >
                确认创建
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
