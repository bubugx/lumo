import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  GripVertical,
  ListTodo,
  Pencil,
  Send,
  Trash2,
  AlertCircle,
  Play,
} from "lucide-react";
import { useHub } from "../lib/store";
import type { Message, Session } from "../lib/types";
import { ExecutionBar } from "./ExecutionBar";
import { TeamProgress } from "./TeamProgress";
import { conversationTeamRun } from "../lib/team-governance";
import { errorText } from "../lib/bridge";
import { mentionShortcode, restoreMentionShortcodes } from "../lib/message-mentions";
import { MANUAL_ROLE_MENTION_PREFIX } from "../lib/role-mode";
import { messageBody, messageReferences } from "../lib/text-references";
import { useMessageFocus } from "../lib/message-focus";
import { isLumoReceiptMessage } from "@lumo/protocol/message-text";
export function TaskTray({ session, embedded = false }: { session?: Session; embedded?: boolean }) {
  const [busy, setBusy] = useState("");
  const queued = (session?.queuedMessages || []).filter(
    (message) => !isLumoReceiptMessage(message),
  );
  const teamRun = conversationTeamRun(session);
  if (!session || (!session.execution && !queued.length && !teamRun)) return null;
  const edit = async (message: Message) => {
    setBusy(message.id);
    try {
      const extracted = await useHub.getState().takeQueued(session.id, message.id);
      if (extracted) {
        const assignments = extracted.directRoleIds || [];
        const roles = useHub.getState().roles;
        const candidates = assignments.map((id) => ({
          id: MANUAL_ROLE_MENTION_PREFIX + id,
          name: roles.find((role) => role.id === id)?.name || id,
        }));
        const assignmentIds = candidates.map((candidate) => candidate.id);
        const body = messageBody(extracted);
        const restored = restoreMentionShortcodes(body, assignmentIds, candidates);
        // Restore to this conversation before delivering the draft; switching
        // conversations during IPC must not silently discard a removed task.
        if (!embedded)
          useHub.getState().update({
            activeSession: session.id,
            activeWorkspace: session.workspaceId,
            page: "workbench",
          });
        window.dispatchEvent(
          new CustomEvent("lumo:compose", {
            detail: {
              text: [
                restored.value,
                ...candidates
                  .filter(({ id }) => restored.unplaced.includes(id))
                  .map(({ id, name }) => mentionShortcode(id, name)),
              ]
                .filter(Boolean)
                .join(" "),
              mode: "append",
              sessionId: session.id,
              attachments: extracted.attachments || [],
              mentionIds: [
                ...(extracted.mentionIds || []).filter((id) => !assignments.includes(id)),
                ...assignmentIds,
              ],
              textReferences: messageReferences(extracted),
            },
          }),
        );
      }
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      setBusy("");
    }
  };
  const send = async (message: Message, immediate: boolean) => {
    setBusy(message.id);
    try {
      await useHub.getState().sendQueued(session.id, message.id, immediate);
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      setBusy("");
    }
  };
  return (
    <div
      className="task-tray"
      aria-label={
        teamRun
          ? translate("执行状态与任务队列", "Execution status and task queue")
          : translate("目标与任务队列", "Target and task queue")
      }
    >
      {session.execution && <ExecutionBar session={session} />}
      <QueueTray
        key={session.id}
        focusSessionId={embedded ? undefined : session.id}
        queued={queued.map((message) => ({
          ...message,
          text:
            messageBody(message) || message.attachments?.map((file) => file.name).join("、") || "",
        }))}
        paused={session.queuePaused}
        detail={session.queueDetail}
        disabled={!!busy}
        busyId={busy}
        editTitle={translate("移回输入框编辑", "Move back into the input box edit")}
        onEdit={edit}
        onSend={(message) => send(message, true)}
        onResume={(message) => send(message, false)}
        onRemove={(message) => void useHub.getState().removeQueued(session.id, message.id)}
        onReorder={(ordered) =>
          void useHub.getState().reorderQueued(
            session.id,
            ordered.map((item) => item.id),
          )
        }
      />
      {teamRun && <TeamProgress session={session} />}
    </div>
  );
}

type QueueMessage = {
  id: string;
  text: string;
  queuePending?: boolean;
  queuePreparing?: boolean;
  teamRequested?: boolean;
  pluginPush?: Message["pluginPush"];
};

export function QueueTray<T extends QueueMessage>({
  queued,
  focusSessionId,
  count = queued.length,
  paused,
  detail,
  disabled = false,
  busyId,
  editTitle = translate("编辑任务", "Edit Task"),
  onEdit,
  onSend,
  onRemove,
  onResume,
  onReorder,
}: {
  queued: T[];
  focusSessionId?: string;
  count?: number;
  paused?: boolean;
  detail?: string;
  disabled?: boolean;
  busyId?: string;
  editTitle?: string;
  onEdit: (item: T) => void;
  onSend: (item: T) => void;
  onRemove: (item: T) => void;
  onResume?: (item: T) => void;
  onReorder?: (ordered: T[]) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [dragged, setDragged] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const focus = useMessageFocus((state) =>
    state.sessionId === focusSessionId && state.target === "queue" ? state : undefined,
  );
  const focusedId = focus && queued.find((item) => item.id === focus.messageId)?.id;
  useLayoutEffect(() => {
    if (!focus || !focusedId) return;
    const row = list.current?.querySelector<HTMLElement>(
      `[data-queued-message-id="${CSS.escape(focusedId)}"]`,
    );
    if (!row || !row.getClientRects().length) return;
    row.scrollIntoView({ block: "nearest" });
    row.focus({ preventScroll: true });
    setExpanded(true);
    if (useMessageFocus.getState().revision === focus.revision)
      useMessageFocus.setState({ sessionId: "", messageId: "", target: undefined });
  }, [focus, focusedId]);
  const visible = expanded || !!focusedId;
  if (!count) return null;
  const reorder = (from: string, to: string) => {
    if (disabled || !onReorder || queued.some((item) => item.queuePending)) return;
    const ordered = [...queued];
    const source = ordered.findIndex((item) => item.id === from);
    const destination = ordered.findIndex((item) => item.id === to);
    if (source < 0 || destination < 0 || source === destination) return;
    ordered.splice(destination, 0, ordered.splice(source, 1)[0]);
    onReorder(ordered);
    setDragged("");
  };
  return (
    <section className="queue-tray" aria-label={translate("待执行任务队列", "Pending task queues")}>
      {paused && onResume && (
        <div className="queue-pause-notice" role="status">
          <AlertCircle size={15} />
          <div>
            <strong>{translate("队列已暂停", "Queue paused")}</strong>
            <p>
              {detail === "队列已暂停"
                ? translate(
                    "当前任务已停止，待执行任务已保留。",
                    "The current mandate has been discontinued and the outstanding tasks retained.",
                  )
                : detail ||
                  translate(
                    "待执行任务已保留，检查当前结果后可继续。",
                    "The tasks to be carried out are retained and can continue after checking the current results.",
                  )}
            </p>
          </div>
          <UiButton
            loading={busyId === queued[0]?.id}
            className="queue-resume"
            disabled={disabled || !queued[0] || !!queued[0].queuePending}
            onClick={() => queued[0] && void onResume?.(queued[0])}
          >
            <Play size={13} />
            {translate("继续队列", "Continue queue")}
          </UiButton>
        </div>
      )}
      <UiButton
        className="queue-tray-heading"
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={visible}
      >
        <ListTodo size={15} />
        <strong>{translate("待执行任务", "To be implemented")}</strong>
        <span>{count}</span>
        {visible ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </UiButton>
      {visible && (
        <div className="queue-tray-list" ref={list}>
          {queued.map((m, i) => (
            <article
              className={`queued-message ${dragged === m.id ? "is-dragging" : ""}`}
              key={m.id}
              data-queued-message-id={m.id}
              tabIndex={-1}
              aria-label={translate("待执行消息", "Queued messages")}
              draggable={!!onReorder && !disabled && !m.queuePending}
              onDragStart={(e) => {
                setDragged(m.id);
                e.dataTransfer.setData("text/lumo-queue", m.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDragged("")}
              onDragOver={(e) => {
                if (dragged) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                reorder(e.dataTransfer.getData("text/lumo-queue"), m.id);
              }}
            >
              {onReorder && <GripVertical size={13} aria-hidden="true" />}
              <span className="queue-index">{i + 1}</span>
              <UiButton
                className="queue-task-text"
                type="button"
                title={m.pluginPush ? m.pluginPush.pluginName : editTitle}
                disabled={disabled || !!m.queuePending || !!m.pluginPush}
                onClick={() => void onEdit(m)}
              >
                <span>
                  {m.queuePending && (
                    <>
                      <small role="status">
                        {translate("正在入队…", "Joining the team...")}
                      </small>{" "}
                    </>
                  )}
                  {m.queuePreparing && (
                    <>
                      <small>
                        {translate("已入队 · 待准备", "Task tray, queued tasks, preparing.")}
                      </small>{" "}
                    </>
                  )}
                  {m.teamRequested && (
                    <>
                      <small>
                        {translate(
                          "完成当前任务后启动团队",
                          "Task tray, start team after completing current task.",
                        )}
                      </small>{" "}
                    </>
                  )}
                  {m.pluginPush && (
                    <small>
                      {translate("插件事件 · ", "Plugin event. ")}
                      {m.pluginPush.pluginName}{" "}
                    </small>
                  )}
                  {m.text || translate("附件任务", "Attach task")}
                </span>
              </UiButton>
              <div className="queue-task-actions">
                {onReorder && (
                  <>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label={translate("上移任务", "Move Task Up")}
                      disabled={disabled || !!m.queuePending || i === 0}
                      onClick={() => reorder(m.id, queued[i - 1].id)}
                    >
                      <ChevronUp size={13} />
                    </UiButton>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label={translate("下移任务", "Move Task Down")}
                      disabled={disabled || !!m.queuePending || i === queued.length - 1}
                      onClick={() => reorder(m.id, queued[i + 1].id)}
                    >
                      <ChevronDown size={13} />
                    </UiButton>
                  </>
                )}
                <UiButton
                  className="icon-button"
                  type="button"
                  aria-label={translate("编辑任务", "Edit Task")}
                  title={editTitle}
                  disabled={disabled || !!m.queuePending || !!m.pluginPush}
                  onClick={() => void onEdit(m)}
                >
                  <Pencil size={13} />
                </UiButton>
                <UiButton
                  className="icon-button"
                  type="button"
                  aria-label={translate("立即发送", "Send immediately")}
                  title={
                    m.pluginPush
                      ? translate("优先处理插件事件", "Task tray, prioritize plugin events.")
                      : translate(
                          "立即发送为引导消息",
                          "Task tray, send as guide message immediately.",
                        )
                  }
                  disabled={disabled || !!m.queuePending}
                  onClick={() => void onSend(m)}
                >
                  <Send size={13} />
                </UiButton>
                <UiButton
                  className="icon-button"
                  type="button"
                  aria-label={translate("移除", "Remove")}
                  disabled={disabled || !!m.queuePending}
                  onClick={() => void onRemove(m)}
                >
                  <Trash2 size={13} />
                </UiButton>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
