import { Button as UiButton } from "@lumo/ui";
import { useState } from "react";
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
import { errorText } from "../lib/bridge";
import { messageBody, messageReferences } from "../lib/text-references";
import { isLumoReceiptMessage } from "@lumo/protocol/message-text";
export function TaskTray({ session, embedded = false }: { session?: Session; embedded?: boolean }) {
  const [busy, setBusy] = useState("");
  const queued = (session?.queuedMessages || []).filter(
    (message) => !isLumoReceiptMessage(message),
  );
  if (!session || (!session.execution && !queued.length)) return null;
  const edit = async (message: Message) => {
    setBusy(message.id);
    try {
      const extracted = await useHub.getState().takeQueued(session.id, message.id);
      if (extracted) {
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
              text: messageBody(extracted),
              mode: "append",
              sessionId: session.id,
              attachments: extracted.attachments || [],
              mentionIds: extracted.mentionIds || [],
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
    <div className="task-tray" aria-label="目标与任务队列">
      <ExecutionBar session={session} />
      <QueueTray
        key={session.id}
        queued={queued.map((message) => ({
          ...message,
          text:
            messageBody(message) || message.attachments?.map((file) => file.name).join("、") || "",
        }))}
        paused={session.queuePaused}
        detail={session.queueDetail}
        disabled={!!busy}
        busyId={busy}
        editTitle="移回输入框编辑"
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
  count = queued.length,
  paused,
  detail,
  disabled = false,
  busyId,
  editTitle = "编辑任务",
  onEdit,
  onSend,
  onRemove,
  onResume,
  onReorder,
}: {
  queued: T[];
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
    <section className="queue-tray" aria-label="待执行任务队列">
      {paused && onResume && (
        <div className="queue-pause-notice" role="status">
          <AlertCircle size={15} />
          <div>
            <strong>队列已暂停</strong>
            <p>
              {detail === "队列已暂停"
                ? "当前任务已停止，待执行任务已保留。"
                : detail || "待执行任务已保留，检查当前结果后可继续。"}
            </p>
          </div>
          <UiButton
            loading={busyId === queued[0]?.id}
            className="queue-resume"
            disabled={disabled || !queued[0] || !!queued[0].queuePending}
            onClick={() => queued[0] && void onResume?.(queued[0])}
          >
            <Play size={13} />
            继续队列
          </UiButton>
        </div>
      )}
      <UiButton
        className="queue-tray-heading"
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <ListTodo size={15} />
        <strong>待执行任务</strong>
        <span>{count}</span>
        {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </UiButton>
      {expanded && (
        <div className="queue-tray-list">
          {queued.map((m, i) => (
            <article
              className={`queued-message ${dragged === m.id ? "is-dragging" : ""}`}
              key={m.id}
              aria-label="待执行消息"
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
                      <small role="status">正在入队…</small>{" "}
                    </>
                  )}
                  {m.queuePreparing && (
                    <>
                      <small>已入队 · 待准备</small>{" "}
                    </>
                  )}
                  {m.teamRequested && (
                    <>
                      <small>完成当前任务后启动团队</small>{" "}
                    </>
                  )}
                  {m.pluginPush && <small>插件事件 · {m.pluginPush.pluginName} </small>}
                  {m.text || "附件任务"}
                </span>
              </UiButton>
              <div className="queue-task-actions">
                {onReorder && (
                  <>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label="上移任务"
                      disabled={disabled || !!m.queuePending || i === 0}
                      onClick={() => reorder(m.id, queued[i - 1].id)}
                    >
                      <ChevronUp size={13} />
                    </UiButton>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label="下移任务"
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
                  aria-label="编辑任务"
                  title={editTitle}
                  disabled={disabled || !!m.queuePending || !!m.pluginPush}
                  onClick={() => void onEdit(m)}
                >
                  <Pencil size={13} />
                </UiButton>
                <UiButton
                  className="icon-button"
                  type="button"
                  aria-label="立即发送"
                  title={m.pluginPush ? "优先处理插件事件" : "立即发送为引导消息"}
                  disabled={disabled || !!m.queuePending}
                  onClick={() => void onSend(m)}
                >
                  <Send size={13} />
                </UiButton>
                <UiButton
                  className="icon-button"
                  type="button"
                  aria-label="移除"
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
