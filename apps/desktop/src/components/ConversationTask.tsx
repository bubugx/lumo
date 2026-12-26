import { t as translate } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Input, Textarea, message } from "@lumo/ui";
import { PanelRightOpen, Check, CircleAlert, ListTodo, LoaderCircle, Plus } from "lucide-react";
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
  type TaskSummaryEntry,
} from "../lib/task-summaries";

function TaskDraftStatus({ job }: { job: TaskSummaryEntry }) {
  const running = summaryRunning(job);
  const Icon = running ? LoaderCircle : job.phase === "ready" ? Check : CircleAlert;
  return (
    <small
      className="conversation-task-draft-status"
      data-phase={job.phase}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      title={summaryPhases[job.phase]}
    >
      <Icon size={12} className={running ? "spin" : undefined} aria-hidden="true" />
      <span key={job.phase} className="conversation-task-draft-label">
        {running
          ? translate("生成中", "Generating")
          : job.phase === "ready"
            ? translate("待审查", "In review")
            : job.phase === "error"
              ? translate("生成失败", "Generating Failed")
              : translate("已停止", "Stopped")}
      </span>
    </small>
  );
}

export function ConversationTask({ session }: { session: Session }) {
  const item = useTaskInbox((s) => s.page.items.find((i) => i.sessionId === session.id));
  const jobs = useTaskSummaries((s) => s.jobs);
  const drafts = jobs.filter((job) => job.sessionId === session.id);
  const primaryDraft = item ? undefined : drafts.find((job) => !job.messageId);
  const otherDrafts = drafts.filter((job) => job !== primaryDraft);
  return (
    <div className="conversation-task-link">
      <Button
        className="plain"
        title={
          primaryDraft
            ? translate("{0}，点击查看", "{0}, click for", summaryPhases[primaryDraft.phase])
            : undefined
        }
        onClick={(event) =>
          item
            ? openConversationTask(session.id, item)
            : requestSessionTask(session.id, undefined, event.currentTarget)
        }
      >
        <ListTodo size={14} aria-hidden="true" />
        <span>{item ? item.title : translate("跟进为任务", "Follow up to the mission.")}</span>
        {primaryDraft ? (
          <TaskDraftStatus job={primaryDraft} />
        ) : (
          item && <small>{taskInboxStatus(item, translate)}</small>
        )}
        <span className="conversation-task-action" aria-hidden="true">
          {item ? <PanelRightOpen size={15} /> : <Plus size={15} />}
        </span>
      </Button>
      {otherDrafts.map((job, index) => (
        <Button
          key={job.id}
          className="plain"
          title={`${job.sourceName}${job.messageId ? translate(" · 所选消息", " • Selected information") : ""}：${summaryPhases[job.phase]}`}
          onClick={(event) => requestSessionTask(session.id, job.messageId, event.currentTarget)}
        >
          <ListTodo size={14} aria-hidden="true" />
          <span>
            {job.messageId
              ? translate(
                  "消息任务{0}",
                  "Message Task {0}",
                  otherDrafts.length > 1 ? ` ${index + 1}` : "",
                )
              : translate("任务草稿", "Draft mandate")}
          </span>
          <TaskDraftStatus job={job} />
          <span className="conversation-task-action" aria-hidden="true">
            <PanelRightOpen size={15} />
          </span>
        </Button>
      ))}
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
      returnFocus.current = detail.returnFocus || (document.activeElement as HTMLElement | null);
      setError("");
      const draft = useTaskSummaries
        .getState()
        .jobs.find((job) => job.sessionId === session.id && job.messageId === detail.messageId);
      if (draft) {
        selectTaskSummary(draft.id);
        return;
      }
      const existing = useTaskInbox
        .getState()
        .page.items.find((item) => item.sessionId === session.id);
      if (existing && !detail.messageId) {
        openConversationTask(session.id, existing);
        return;
      }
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
  return (
    <>
      {job && (
        <Modal
          title={translate("从会话创建任务", "Create task from session")}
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
                    permissionMode: job.linked ? session.permissionMode || "ask" : "default",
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
                    ? translate(
                        "已关联任务，可在会话顶部跟进状态。",
                        "The task is connected and the status can be followed at the top of the session.",
                      )
                    : translate(
                        "任务已创建，可在任务管理中查看并开始执行。",
                        "Tasks have been created and can be viewed and started in task management.",
                      ),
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
              {translate("来源：", "Source:")}
              {job.sourceName}
              {job.messageId ? translate(" · 所选消息", " • Selected information") : ""}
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
                    ? translate(
                        "{0} 秒",
                        "{0} seconds",
                        Math.max(0, Math.floor((now - job.startedAt) / 1000)),
                      )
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
                  <ol
                    className="task-summary-steps"
                    aria-label={translate("整理步骤", "Collate Steps")}
                  >
                    {[
                      translate("准备资料", "Preparation of information"),
                      translate("归纳任务", "Summary Tasks"),
                      translate("检查结果", "Inspection results"),
                    ].map((label, index) => {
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
                  ? translate(
                      "由 {0} 整理，可以关闭窗口继续其他工作，完成后会提醒你审查。",
                      "ConversationTask {0} will organize it, allowing you to close the window to continue other work. You will be reminded to review after completion.",
                      job.agentName,
                    )
                  : job.phase === "ready"
                    ? translate(
                        "请核对任务名称和说明，也可以直接编辑；确认后才会创建任务。",
                        "Please check the name and description of the task or edit it directly; the task will not be created until confirmed.",
                      )
                    : translate(
                        "可以重新生成，或自行填写任务信息。",
                        "The task information can be regenerated or self-filled.",
                      )}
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
                  {translate("重新生成", "Regenerate")}
                </Button>
                {!ready && (
                  <Button
                    type="button"
                    className="secondary"
                    onClick={() => editTaskSummary(job.id, { manual: true })}
                  >
                    {translate("自行填写", "Fill it out yourself.")}
                  </Button>
                )}
              </div>
            )}
            <label>
              <span>{translate("任务名称", "Task Name")}</span>
              <Input
                autoFocus
                aria-label={translate("任务名称", "Task Name")}
                maxLength={160}
                value={job.title}
                disabled={busy || generating || !ready}
                onChange={(event) => editTaskSummary(job.id, { title: event.target.value })}
                placeholder={
                  generating
                    ? translate("正在整理任务名称…", "Suggesting a task title…")
                    : translate("填写任务名称", "Enter task name")
                }
              />
            </label>
            <label>
              <span>{translate("任务说明", "Task instructions")}</span>
              <Textarea
                aria-label={translate("任务说明", "Task instructions")}
                maxLength={16000}
                rows={6}
                value={job.instruction}
                disabled={busy || generating || !ready}
                onChange={(event) => editTaskSummary(job.id, { instruction: event.target.value })}
                placeholder={
                  generating
                    ? translate(
                        "正在归纳目标、范围和验收要求…",
                        "Summarying objectives, scope and acceptance requirements...",
                      )
                    : translate("填写任务说明", "Fill out the mission statement")
                }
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
                  {translate("在原会话中跟进", "Follow up on original session")}
                  <small>
                    {translate(
                      "保留会话内容，任务状态随执行进展更新。",
                      "Keep the session content and the status of the task updated as implementation progresses.",
                    )}
                  </small>
                </span>
              </label>
            )}
            {!job.linked && (
              <p className="task-connection-hint">
                {translate(
                  "执行时使用任务全局设置中的默认操作权限，来源会话会保留在任务记录中。",
                  "ConversationTask Default operation permissions in task global settings will be used when executing, and the source session will be retained in the task record.",
                )}
              </p>
            )}
            {(!session || session.archivedAt) && (
              <p className="task-connection-error" role="alert">
                {translate(
                  "来源会话已移除或归档，请保留草稿后重新选择来源。",
                  "Source session has been removed or archived. Please re-select the source after keeping the draft.",
                )}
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
                    {translate("停止生成", "Stop Generating")}
                  </Button>
                  <Button type="button" className="secondary" onClick={hide}>
                    {translate("后台继续", "Keep going backstage.")}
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
                    {translate("取消", "Cancel")}
                  </Button>
                  <Button type="button" className="secondary" disabled={busy} onClick={hide}>
                    {translate("稍后审查", "Reviewed later.")}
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
                {translate("确认创建", "Confirm creation")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
