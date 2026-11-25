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
} from "lucide-react";
import { useHub } from "../lib/store";
import type { Message, Session } from "../lib/types";
import { ExecutionBar } from "./ExecutionBar";
const messageText = (message: Message) =>
  message.blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text || "")
    .join("\n");
export function TaskTray({ session }: { session?: Session }) {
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
    const extracted = await useHub
      .getState()
      .takeQueued(session.id, message.id);
    if (extracted) {
      // Restore to this conversation before delivering the draft; switching
      // conversations during IPC must not silently discard a removed task.
      useHub
        .getState()
        .update({
          activeSession: session.id,
          activeWorkspace: session.workspaceId,
          page: "workbench",
        });
      window.dispatchEvent(
        new CustomEvent("lumo:compose", {
          detail: {
            text: messageText(extracted),
            mode: "append",
            sessionId: session.id,
            attachments: extracted.attachments || [],
            mentionIds: extracted.mentionIds || [],
          },
        }),
      );
    }
    setBusy("");
  };
  return (
    <div className="task-tray" aria-label="目标与任务队列">
      <ExecutionBar session={session} />
      {!!queued.length && (
        <section className="queue-tray" aria-label="待执行任务队列">
          {session.queuePaused && (
            <p role="status">
              {session.queueDetail || "队列已暂停，可点击任务旁的发送按钮继续"}
            </p>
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
                  {m.queuePending && <small role="status">正在入队…</small>}
                  {m.teamRequested && <small>完成当前任务后启动团队</small>}
                  <UiButton
                    className="queue-task-text"
                    type="button"
                    title="移回输入框编辑"
                    disabled={!!busy || !!m.queuePending}
                    onClick={() => void edit(m)}
                  >
                    {messageText(m) ||
                      m.attachments?.map((a) => a.name).join("、") ||
                      "附件任务"}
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
                      onClick={() =>
                        void useHub
                          .getState()
                          .sendQueued(session.id, m.id, true)
                      }
                    >
                      <Send size={13} />
                    </UiButton>
                    <UiButton
                      className="icon-button"
                      type="button"
                      aria-label="移除"
                      disabled={!!busy || !!m.queuePending}
                      onClick={() =>
                        void useHub.getState().removeQueued(session.id, m.id)
                      }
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
