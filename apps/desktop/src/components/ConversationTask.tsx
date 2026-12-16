import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Input, Textarea, message } from "@lumo/ui";
import { ArrowUpRight, ListTodo, Plus } from "lucide-react";
import { taskInboxStatus } from "@lumo/protocol/task-inbox";
import { call, errorText, uid } from "../lib/bridge";
import { inboxDraft, requestSessionTask, taskInbox, useTaskInbox } from "../lib/task-inbox";
import { syncHostProjection, useHub } from "../lib/store";
import type { Session } from "../lib/types";
import { Modal } from "./Modal";
import "./task-connections.less";

export function ConversationTask({ session }: { session: Session }) {
  const item = useTaskInbox((s) => s.page.items.find((i) => i.sessionId === session.id));
  return (
    <div className="conversation-task-link">
      <Button
        className="plain"
        onClick={(event) =>
          item
            ? useHub.getState().update({ page: "inbox", inboxTargetId: item.id })
            : requestSessionTask(session.id, undefined, event.currentTarget)
        }
      >
        <ListTodo size={14} aria-hidden="true" />
        {item ? (
          <>
            <span>{item.title}</span>
            <small>{taskInboxStatus(item)}</small>
            <ArrowUpRight size={13} />
          </>
        ) : (
          <>
            <span>跟进为任务</span>
            <Plus size={13} />
          </>
        )}
      </Button>
    </div>
  );
}

export function SessionTaskDialog() {
  const [target, setTarget] = useState<{ sessionId: string; messageId?: string; key: string }>();
  const session = useHub((s) => s.sessions.find((i) => i.id === target?.sessionId));
  const [title, setTitle] = useState("");
  const [instruction, setInstruction] = useState("");
  const [linked, setLinked] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState(false);
  const [manual, setManual] = useState(false);
  const [summaryError, setSummaryError] = useState("");
  const [generation, setGeneration] = useState(0);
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
        .sessions.find((s) => s.id === detail?.sessionId && !s.archivedAt);
      if (!session) return;
      const existing = useTaskInbox.getState().page.items.find((i) => i.sessionId === session.id);
      if (existing && !detail.messageId) {
        useHub.getState().update({ page: "inbox", inboxTargetId: existing.id });
        return;
      }
      setTitle("");
      setInstruction("");
      setGenerated(false);
      setManual(false);
      setSummaryError("");
      setLinked(!detail.messageId && session.mode !== "team");
      setError("");
      returnFocus.current = detail.returnFocus || (document.activeElement as HTMLElement | null);
      setTarget({ ...detail, key: uid() });
    };
    window.addEventListener("lumo:session-task", open);
    return () => window.removeEventListener("lumo:session-task", open);
  }, []);
  useEffect(() => {
    if (!target) return;
    let active = true;
    let started = false;
    const requestId = uid();
    setGenerating(true);
    setSummaryError("");
    void (async () => {
      await syncHostProjection();
      if (!active) return;
      started = true;
      const draft = await call<{ title: string; instruction: string }>("task_inbox_summarize", {
        sessionId: target.sessionId,
        messageId: target.messageId,
        requestId,
      });
      if (!active) return;
      setTitle(draft.title);
      setInstruction(draft.instruction);
      setGenerated(true);
      setManual(false);
    })()
      .catch((e) => {
        if (active) setSummaryError(errorText(e));
      })
      .finally(() => {
        if (active) setGenerating(false);
      });
    return () => {
      active = false;
      if (started) void call("task_inbox_cancel_summary", { requestId }).catch(() => {});
    };
  }, [target?.key, generation]);
  if (!target || !session) return null;
  const agentName =
    useHub.getState().agents.find((a) => a.id === session.agentId)?.name || "当前 Agent";
  const ready = generated || manual;
  return (
    <Modal
      title="从会话创建任务"
      onExitComplete={() => {
        if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
      }}
      onClose={() => {
        if (!pending.current) setTarget(undefined);
      }}
    >
      <form
        className="session-task-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending.current || generating || !ready || !title.trim() || !instruction.trim())
            return;
          pending.current = true;
          setBusy(true);
          setError("");
          try {
            await taskInbox.fromSession(
              session.id,
              {
                ...inboxDraft(),
                title: title.trim(),
                instruction: instruction.trim(),
                workspaceId: session.workspaceId || "",
                agentId: session.agentId || inboxDraft().agentId,
                profileId: session.profileId || "",
                nativeModel: session.nativeModel,
                reasoningEffort: session.reasoningEffort,
                permissionMode: session.permissionMode || "ask",
              },
              linked,
              target.key,
              target.messageId,
            );
            setTarget(undefined);
            message(
              linked
                ? "已关联任务，可在会话顶部跟进状态。"
                : "任务已创建，可在任务管理中查看并开始执行。",
              "success",
            );
          } catch (e) {
            setError(errorText(e));
          } finally {
            pending.current = false;
            setBusy(false);
          }
        }}
      >
        <p className="task-connection-hint">
          来源：{session.name}
          {target.messageId ? " · 所选消息" : ""}
        </p>
        <div className="task-summary-status">
          <p className="task-connection-hint" role="status">
            {generating
              ? `正在由 ${agentName} 总结任务名称和说明…`
              : generated
                ? `已由 ${agentName} 整理，请核对后确认，也可以直接编辑。`
                : manual
                  ? "可以直接填写任务名称和说明。"
                  : "Agent 未能完成总结，可以重试或自行填写。"}
          </p>
          {!generating && (
            <Button
              type="button"
              className="plain"
              disabled={busy}
              onClick={() => setGeneration((v) => v + 1)}
            >
              重新生成
            </Button>
          )}
        </div>
        {summaryError && (
          <div className="task-connection-error" role="alert">
            <p>{summaryError}</p>
            {!ready && (
              <Button type="button" className="secondary" onClick={() => setManual(true)}>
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
            value={title}
            disabled={busy || generating || !ready}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          <span>任务说明</span>
          <Textarea
            aria-label="任务说明"
            maxLength={16000}
            rows={6}
            value={instruction}
            disabled={busy || generating || !ready}
            onChange={(e) => setInstruction(e.target.value)}
          />
        </label>
        {!target.messageId && session.mode !== "team" && (
          <label className="session-task-option">
            <Checkbox
              checked={linked}
              disabled={busy}
              onChange={(e) => setLinked(e.target.checked)}
            />
            <span>
              在原会话中跟进<small>保留会话内容，任务状态随执行进展更新。</small>
            </span>
          </label>
        )}
        {!linked && (
          <p className="task-connection-hint">创建后等待你开始执行，来源会话会保留在任务记录中。</p>
        )}
        {error && (
          <p className="task-connection-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <Button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => setTarget(undefined)}
          >
            取消
          </Button>
          <Button
            className="primary"
            loading={busy}
            disabled={busy || generating || !ready || !title.trim() || !instruction.trim()}
          >
            确认创建
          </Button>
        </div>
      </form>
    </Modal>
  );
}
