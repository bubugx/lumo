import { Button as UiButton } from "@lumo/ui";
import { useEffect, useState } from "react";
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
export function TaskTray({ session, embedded = false }: { session?: Session; embedded?: boolean }) {
  const [expanded, setExpanded] = useState(true);
  const [dragged, setDragged] = useState("");
  const [busy, setBusy] = useState("");
  useEffect(() => {
    setExpanded(true);
    setDragged("");
    setBusy("");
  }, [session?.id]);
  const queued = session?.queuedMessages || [];
  if (!session || (!session.execution && !queued.length)) return null;
  const reorder = (from: string, to: string) => {
    const ids = queued.map((m) => m.id),
      source = ids.indexOf(from),
      destination = ids.indexOf(to);
    if (source < 0 || destination < 0 || source === destination) return;
    ids.splice(destination, 0, ids.splice(source, 1)[0]);
    void useHub.getState().reorderQueued(session.id, ids);
    setDragged("");
  };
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
      {!!queued.length && (
        <section className="queue-tray" aria-label="待执行任务队列">
          {session.queuePaused && (
            <div className="queue-pause-notice" role="status">
              <AlertCircle size={15} />
              <div>
                <strong>队列已暂停</strong>
                <p>
                  {session.queueDetail === "队列已暂停"
                    ? "当前任务已停止，待执行任务已保留。"
                    : session.queueDetail || "待执行任务已保留，检查当前结果后可继续。"}
                </p>
              </div>
              <UiButton
                loading={busy === queued[0]?.id}
                className="queue-resume"
                disabled={!!busy || !!queued[0]?.queuePending}
                onClick={() => void send(queued[0], false)}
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
            <span>{queued.length}</span>
            {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </UiButton>
          {expanded && (
            <div className="queue-tray-list">
              {queued.map((m, i) => (
                <article
                  className={`queued-message ${dragged === m.id ? "is-dragging" : ""}`}
                  key={m.id}
                  aria-label="待执行消息"
                  draggable={!busy && !m.queuePending}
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
                  <GripVertical size={13} aria-hidden="true" />
                  <span className="queue-index">{i + 1}</span>
                  <UiButton
                    className="queue-task-text"
                    type="button"
                    title="移回输入框编辑"
                    disabled={!!busy || !!m.queuePending}
                    onClick={() => void edit(m)}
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
                      {messageBody(m) || m.attachments?.map((a) => a.name).join("、") || "附件任务"}
                    </span>
                  </UiButton>
                  <div className="queue-task-actions">
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label="上移任务"
                      disabled={!!busy || !!m.queuePending || i === 0}
                      onClick={() => reorder(m.id, queued[i - 1].id)}
                    >
                      <ChevronUp size={13} />
                    </UiButton>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label="下移任务"
                      disabled={!!busy || !!m.queuePending || i === queued.length - 1}
                      onClick={() => reorder(m.id, queued[i + 1].id)}
                    >
                      <ChevronDown size={13} />
                    </UiButton>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label="编辑任务"
                      title="移回输入框编辑"
                      disabled={!!busy || !!m.queuePending}
                      onClick={() => void edit(m)}
                    >
                      <Pencil size={13} />
                    </UiButton>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label="立即发送"
                      title="立即发送为引导消息"
                      disabled={!!busy || !!m.queuePending}
                      onClick={() => void send(m, true)}
                    >
                      <Send size={13} />
                    </UiButton>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label="移除"
                      disabled={!!busy || !!m.queuePending}
                      onClick={() => void useHub.getState().removeQueued(session.id, m.id)}
                    >
                      <Trash2 size={13} />
                    </UiButton>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
