import { executionMessage } from "../lib/execution";
import { messageBody, messageReferences } from "../lib/text-references";
import { requestSessionTask, useTaskInbox } from "../lib/task-inbox";
import { TextReferences } from "./TextReferences";
import { ComposerSurface, ComposerSendButton } from "./ComposerSurface";
import { RichEditor } from "./RichEditor";
import { deviceCoordinator } from "../lib/devices";
import { RemoteDeviceSession } from "./DevicesSettings";
import { Menu, Select } from "./Select";
import { Modal } from "./Modal";
import { DesignReferences } from "./DesignReferences";
import { MessageArtifacts } from "./MessageArtifacts";
import { MessagePluginDeliveries } from "./MessagePluginDeliveries";
import { Button as UiButton } from "@lumo/ui";
import {
  failedUserMessage,
  sessionBusy,
  messageChangesReady,
  deliverySegments,
} from "../lib/sessions";
import { ArrowUpRight, ListTodo, Pencil, RotateCcw, Workflow } from "lucide-react";
import { ApprovalCard } from "./ApprovalCard";
import { ShieldCheck, Loader2, Check, Copy, FileText } from "lucide-react";
import { MessageMarkdown } from "./MessageMarkdown";
import { visibleAssistantText } from "@lumo/protocol/message-text";
import { useHub } from "../lib/store";
import { formatTime, errorText } from "../lib/bridge";
import type { Message } from "../lib/types";
import { AgentMark } from "./AgentMark";
import { Avatar } from "./Avatar";
import { activityLabel } from "../lib/activity";
import { ExecutionTrace } from "./ExecutionTrace";
import { AgentRunStatus } from "./AgentRunStatus";
import { visibleTeamBlocks } from "../lib/team";
import { messageText } from "../lib/message-text";
import { openArtifact } from "../lib/file-preview";
import { MessageAttachment } from "./MessageAttachment";
import { memo, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { TaskCheckpoints } from "./TaskCheckpoints";
import { openWorkflowArtifact } from "../lib/workflow-conversation";
const MessageText = memo(function MessageText({
  text,
  assistant,
  remote = false,
  streaming = false,
  mentionNames,
}: {
  text: string;
  assistant: boolean;
  remote?: boolean;
  streaming?: boolean;
  mentionNames?: readonly string[];
}) {
  return (
    <MessageMarkdown
      remote={remote}
      streaming={streaming}
      mentionNames={mentionNames}
      text={(assistant
        ? messageText(visibleAssistantText(text))
        : executionMessage(text)?.objective || text
      ).replace(/\s*<lumo-goal>(complete|blocked|continue)<\/lumo-goal>\s*$/, "")}
    />
  );
});
export const MessageView = memo(function MessageView({
  message,
  sessionId,
}: {
  message: Message;
  sessionId?: string;
}) {
  const [remoteOpen, setRemoteOpen] = useState(false);
  const remoteTask = message.deviceExecution
    ? deviceCoordinator.runs
        .flatMap((r) => r.tasks)
        .find((t) => t.id === message.deviceExecution!.taskId)
    : undefined;
  const remoteView = remoteTask || message.deviceExecution;
  const m = useMemo(
    () =>
      message.teamRunId
        ? {
            ...message,
            blocks: visibleTeamBlocks(message.blocks),
          }
        : message,
    [message],
  );
  const [allChanges, setAllChanges] = useState(false);
  const [editingText, setEditingText] = useState<string | null>(null);
  const [branching, setBranching] = useState(false);
  const [branchStart, setBranchStart] = useState("");
  const [deleting, setDeleting] = useState(false);
  const taskMenu = useRef<HTMLSpanElement>(null);

  const getSession = (state: ReturnType<typeof useHub.getState>) =>
    sessionId
      ? state.sessions.find((t) => t.id === sessionId)
      : state.sessions.find((t) => t.messages.some((item) => item.id === m.id));
  const { changesReady, showArtifacts, ownerId, failed, disabled, agent, role } = useHub(
    useShallow((state) => {
      const session = getSession(state);
      return {
        changesReady: messageChangesReady(m, session),
        showArtifacts:
          m.role === "assistant" &&
          (m.status === undefined || messageChangesReady(m)) &&
          (deliverySegments(m, session)?.at(-1)?.id ?? m.id) === m.id,
        ownerId: session?.id,
        failed: !!session && m.role === "user" && failedUserMessage(session, m.id),
        disabled: !session || !!session.archivedAt || sessionBusy(session),
        agent: state.agents.find((a) => a.id === m.agentId),
        role: state.roles.find((r) => r.id === m.roleId),
      };
    }),
  );
  const s = useHub.getState();
  const mentionNames = useMemo(
    () =>
      m.role === "user"
        ? [
            ...s.resources.map((resource) => resource.name),
            ...s.roles.map((role) => role.name),
            ...s.plugins.map((plugin) => plugin.manifest.name),
            ...(m.mentionIds || []).flatMap((id) => {
              const path = /^(file|directory):(.+)$/.exec(id);
              if (!path) return [];
              const name =
                path[2]
                  .replace(/[\\/]+$/, "")
                  .split(/[\\/]/)
                  .pop() || "";
              return path[1] === "directory" ? [name + "/", name] : [name];
            }),
          ]
        : undefined,
    [m.role, m.mentionIds, s.resources, s.roles, s.plugins],
  );
  const trackedTask = useTaskInbox((state) =>
    state.page.items.find(
      (item) => item.source.sessionId === ownerId && item.source.eventId === m.id,
    ),
  );
  const taskLink = trackedTask && (
    <UiButton
      className="message-task-link"
      title={trackedTask.title}
      onClick={() => useHub.getState().update({ page: "inbox", inboxTargetId: trackedTask.id })}
    >
      <ListTodo size={13} />
      查看任务
    </UiButton>
  );
  const session = getSession(s);
  const viewChange = (path: string) => openArtifact(path, true, ownerId, "user", m.runId);
  const replyText = m.blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
  const executionKind =
    m.role === "user" ? m.executionKind || executionMessage(replyText)?.kind : undefined;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        m.role === "assistant" ? messageText(visibleAssistantText(replyText)) : replyText,
      );
      s.notify(m.role === "assistant" ? "回复已复制" : "消息已复制");
    } catch (error) {
      s.notify("复制失败：" + errorText(error));
    }
  };
  // Text stays in the timeline when later tool calls arrive. Only contiguous
  // process blocks are grouped; a response is never moved into a collapsed trace.
  const references = m.role === "user" ? messageReferences(m) : [];
  const timeline: { blocks: typeof m.blocks; text: boolean }[] = [];
  for (const block of m.blocks) {
    if (m.role === "user" && block.type === "text" && (block.textReference || !block.text.trim()))
      continue;
    const text = block.type === "text";
    const last = timeline.at(-1);
    if (!text && last && !last.text) last.blocks.push(block);
    else timeline.push({ text, blocks: [block] });
  }

  return (
    <article
      id={`message-${m.id}`}
      className={`message ${m.role} ${editingText !== null ? "is-editing" : ""} ${m.roleId ? "has-role" : ""} ${agent?.avatar ? "has-agent-avatar" : ""}`}
    >
      <div className="message-avatar">
        {m.role === "user" ? (
          <span className="user-avatar">你</span>
        ) : m.role === "system" ? (
          <ShieldCheck size={17} />
        ) : m.roleId ? (
          <Avatar avatar={role?.avatar || m.avatar} name={m.name} size={29} />
        ) : (
          <AgentMark agent={agent} size={29} />
        )}
      </div>
      <div className="message-main">
        <div className="message-heading">
          <strong>{m.name}</strong>
          {m.deviceExecution && (
            <UiButton
              className="plain message-device-badge"
              title="查看执行电脑的会话和审批"
              disabled={!remoteView?.sessionId}
              onClick={() => setRemoteOpen(true)}
            >
              电脑 · {m.deviceExecution.deviceName}
            </UiButton>
          )}
          {remoteTask?.status === "uncertain" && (
            <UiButton
              className="plain"
              onClick={() =>
                void deviceCoordinator.reconcile(remoteTask.id).catch((e) => s.notify(errorText(e)))
              }
            >
              核对任务
            </UiButton>
          )}
          {remoteOpen && remoteView && (
            <RemoteDeviceSession task={remoteView} onClose={() => setRemoteOpen(false)} />
          )}
          {role && <span className="message-agent-label">{agent?.name}</span>}
          {m.teamTaskTitle && <span className="message-task-title">{m.teamTaskTitle}</span>}
          <time>{formatTime(m.time)}</time>
          {m.status === "thinking" && (
            <span className="thinking-label">
              <Loader2 size={11} className="spin" />
              正在工作
            </span>
          )}
          {m.status === "completed" && <Check size={12} className="text-sage" />}
          {m.status === "cancelled" && <span className="muted">已停止</span>}
        </div>
        {m.role === "user" && ownerId && m.mentionIds?.some((id) => id.startsWith("design:")) && (
          <DesignReferences sessionId={ownerId} mentions={m.mentionIds} />
        )}
        {m.mentionIds?.some((id) => id.startsWith("directory:")) && (
          <div className="message-attachments">
            {m.mentionIds
              .filter((id) => id.startsWith("directory:"))
              .map((id) => (
                <span className="attachment-card" key={id} title={id.slice(10)}>
                  <FileText size={18} />
                  <span>
                    {id.slice(10).split(/[\\/]/).pop()}
                    <small>文件夹引用</small>
                  </span>
                </span>
              ))}
          </div>
        )}
        {!!m.attachments?.length && (
          <div className="message-attachments">
            {m.attachments.map((attachment) => (
              <MessageAttachment
                key={attachment.id}
                attachment={attachment}
                sessionId={m.deviceExecution ? undefined : ownerId}
              />
            ))}
          </div>
        )}
        <TextReferences references={references} />
        {editingText !== null ? (
          <div className="message-inline-editor">
            <ComposerSurface>
              <RichEditor
                autoFocus
                label="编辑消息内容"
                value={editingText}
                onChange={(value) => setEditingText(value)}
                placeholder="编辑这条消息…"
                onFiles={() => s.notify("请在底部输入框添加新附件；原消息附件会随本次编辑保留")}
                onSubmit={() => {
                  if (disabled || !editingText.trim()) return;
                  void s
                    .send(editingText, m.attachments, {
                      sessionId: ownerId,
                      editMessageId: m.id,
                      mentionIds: m.mentionIds,
                      contextIds: m.contextIds,
                      commands: m.commands,
                    })
                    .catch((e) => s.notify(errorText(e)));
                  setEditingText(null);
                }}
              />
              <div className="composer-bottom">
                <UiButton className="plain" onClick={() => setEditingText(null)}>
                  取消
                </UiButton>
                <span className="composer-spacer" />
                <ComposerSendButton
                  title="保存并重新发送"
                  aria-label="保存并重新发送"
                  disabled={disabled || !editingText.trim()}
                  onClick={() => {
                    void s
                      .send(editingText, m.attachments, {
                        sessionId: ownerId,
                        editMessageId: m.id,
                        mentionIds: m.mentionIds,
                        contextIds: m.contextIds,
                        commands: m.commands,
                      })
                      .catch((e) => s.notify(errorText(e)));
                    setEditingText(null);
                  }}
                />
              </div>
            </ComposerSurface>
          </div>
        ) : (
          <>
            <AgentRunStatus message={m} />
            {timeline.map((entry, index) =>
              entry.text ? (
                entry.blocks.map((b) => (
                  <MessageText
                    key={b.id}
                    text={b.text}
                    assistant={m.role === "assistant"}
                    remote={!!m.deviceExecution}
                    streaming={m.status === "thinking"}
                    mentionNames={mentionNames}
                  />
                ))
              ) : (
                <ExecutionTrace
                  key={entry.blocks[0].id}
                  blocks={entry.blocks}
                  message={m}
                  active={index === timeline.length - 1}
                  sessionId={ownerId || ""}
                />
              ),
            )}
          </>
        )}
        {m.status === "completed" &&
          !m.blocks.some((b) => b.type === "text") &&
          m.blocks.some((b) => activityLabel(b).kind === "compact") && (
            <div className="markdown">
              <p>上下文已压缩。可以继续当前会话。</p>
            </div>
          )}
        {m.status === "thinking" && !m.blocks.length && m.teamTaskTitle && (
          <p className="team-live-status">
            {m.name} 正在{m.teamTaskTitle}，等待 Agent 返回内容；执行输出会实时显示在这里。
          </p>
        )}
        {m.status === "thinking" && !m.blocks.length && (
          <div
            className="thinking-dots"
            role="status"
            aria-label={m.teamTaskTitle ? `正在${m.teamTaskTitle}` : "正在等待 Agent 输出"}
          >
            <i />
            <i />
            <i />
          </div>
        )}
        {m.role === "assistant" && !m.deviceExecution && (
          <MessagePluginDeliveries message={m} sessionId={ownerId || sessionId || ""} />
        )}
        {m.workflowArtifact && (
          <section className="message-artifacts" aria-label="工作流产物">
            <UiButton
              className="message-artifact-card"
              onClick={() => openWorkflowArtifact(m.workflowArtifact!.id)}
            >
              <span className="message-artifact-icon">
                <Workflow size={22} />
              </span>
              <span className="message-artifact-name">
                {m.workflowArtifact.name}
                <small>
                  {m.workflowArtifact.updated ? "已更新工作流" : "已创建工作流"} · 点击查看
                </small>
              </span>
              <ArrowUpRight size={15} />
            </UiButton>
          </section>
        )}
        {showArtifacts && <MessageArtifacts message={m} sessionId={ownerId || sessionId || ""} />}
        {changesReady && !!m.fileChanges?.length && (
          <section className="message-changes" aria-label="本次文件变更">
            <header>
              <strong>已修改 {m.fileChanges.length} 个文件</strong>
              <UiButton onClick={() => viewChange(m.fileChanges![0].path)}>查看变更</UiButton>
            </header>
            {(allChanges ? m.fileChanges : m.fileChanges.slice(0, 10)).map((f) => (
              <UiButton key={f.path} title={f.path} onClick={() => viewChange(f.path)}>
                <span>{f.path}</span>
                {typeof f.additions === "number" && <ins>+{f.additions}</ins>}
                {typeof f.deletions === "number" && <del>-{f.deletions}</del>}
              </UiButton>
            ))}
            {m.fileChanges.length > 10 && (
              <UiButton className="changes-expand" onClick={() => setAllChanges((v) => !v)}>
                {allChanges ? "收起变更" : `展开其余 ${m.fileChanges.length - 10} 个文件`}
              </UiButton>
            )}
          </section>
        )}
        {m.approval && <ApprovalCard key={m.approval.id} message={m} />}
        {m.status === "error" && (
          <div className="message-error">
            {m.sendError || "执行遇到问题，请检查上方信息后重试。"}
          </div>
        )}
        {executionKind && (
          <span className="message-execution-tag">
            {executionKind === "goal" ? "目标执行" : "循环执行"}
          </span>
        )}
        {m.role === "user" && (
          <div className="user-message-actions">
            {taskLink}
            <time
              dateTime={new Date(m.time).toISOString()}
              title={new Date(m.time).toLocaleString()}
            >
              {formatTime(m.time)}
            </time>
            <UiButton aria-label="复制消息" title="复制消息" onClick={() => void copy()}>
              <Copy size={13} />
            </UiButton>
            {session && !disabled && (
              <>
                <UiButton disabled={disabled} onClick={() => setEditingText(messageBody(m))}>
                  <Pencil size={13} />
                  编辑
                </UiButton>
                {failed && (
                  <UiButton
                    disabled={disabled}
                    onClick={() =>
                      void s
                        .send(
                          m.blocks
                            .filter((b) => b.type === "text")
                            .map((b) => b.text)
                            .join("\n"),
                          m.attachments,
                          {
                            sessionId: session!.id,
                            retryMessageId: m.id,
                            mentionIds: m.mentionIds,
                            contextIds: m.contextIds,
                            commands: m.commands,
                          },
                        )
                        .catch((error) => s.notify(errorText(error)))
                    }
                  >
                    <RotateCcw size={13} />
                    重试
                  </UiButton>
                )}
              </>
            )}
            {ownerId && (
              <span className="message-more-actions" ref={taskMenu}>
                <Menu
                  label="消息操作"
                  items={[
                    ...(!session?.archivedAt
                      ? [
                          {
                            label: "创建任务…",
                            onSelect: () =>
                              requestSessionTask(
                                ownerId,
                                m.id,
                                taskMenu.current?.querySelector("button"),
                              ),
                          },
                        ]
                      : []),
                    {
                      label: "从此处创建分支",
                      onSelect: () => {
                        setBranchStart(session?.messages[0]?.id || "");
                        setBranching(true);
                      },
                    },
                    ...(!disabled
                      ? [{ label: "移除这条消息", danger: true, onSelect: () => setDeleting(true) }]
                      : []),
                  ]}
                />
              </span>
            )}
          </div>
        )}
        {m.role === "assistant" &&
          (m.status === undefined || ["completed", "error", "cancelled"].includes(m.status)) && (
            <div className="assistant-message-actions" aria-label="回复操作">
              {taskLink}
              {m.runId && ownerId && <TaskCheckpoints sessionId={ownerId} runId={m.runId} />}
              {!!messageText(visibleAssistantText(replyText)).trim() && (
                <UiButton
                  className="copy-response"
                  aria-label="复制回复"
                  title="复制回复"
                  onClick={() => void copy()}
                >
                  <Copy size={13} />
                </UiButton>
              )}
              {ownerId && (
                <span className="message-more-actions" ref={taskMenu}>
                  <Menu
                    label="消息操作"
                    items={[
                      ...(!session?.archivedAt
                        ? [
                            {
                              label: "创建任务…",
                              onSelect: () =>
                                requestSessionTask(
                                  ownerId,
                                  m.id,
                                  taskMenu.current?.querySelector("button"),
                                ),
                            },
                          ]
                        : []),
                      {
                        label: "从此处创建分支",
                        onSelect: () => {
                          setBranchStart(session?.messages[0]?.id || "");
                          setBranching(true);
                        },
                      },
                      {
                        label: "移除这条消息",
                        disabled,
                        danger: true,
                        onSelect: () => setDeleting(true),
                      },
                    ]}
                  />
                </span>
              )}
            </div>
          )}

        {branching && session && (
          <Modal title="创建会话分支" onClose={() => setBranching(false)}>
            <p>选择起始消息，分支将包含从起点到当前消息的历史。</p>
            <label>
              历史起点
              <Select
                label="分支历史起点"
                value={branchStart}
                onValueChange={setBranchStart}
                options={session.messages
                  .slice(0, session.messages.findIndex((item) => item.id === m.id) + 1)
                  .map((item) => ({
                    value: item.id,
                    label: `${item.name} · ${
                      item.blocks
                        .filter((b) => b.type === "text")
                        .map((b) => b.text)
                        .join(" ")
                        .slice(0, 70) || "工具活动"
                    }`,
                  }))}
              />
            </label>
            <div className="form-actions">
              <UiButton className="secondary" onClick={() => setBranching(false)}>
                取消
              </UiButton>
              <UiButton
                className="primary"
                onClick={() => {
                  s.forkSession(ownerId!, { fromMessageId: branchStart, toMessageId: m.id });
                  setBranching(false);
                }}
              >
                创建分支
              </UiButton>
            </div>
          </Modal>
        )}
        {deleting && (
          <Modal title="移除消息" onClose={() => setDeleting(false)}>
            <p>从此会话中移除这条消息。后续发送将使用保留的历史重新建立上下文，项目文件会保留。</p>
            <div className="form-actions">
              <UiButton className="secondary" onClick={() => setDeleting(false)}>
                取消
              </UiButton>
              <UiButton
                className="primary danger"
                disabled={disabled}
                onClick={() => {
                  s.removeMessages(ownerId!, [m.id]);
                  setDeleting(false);
                }}
              >
                移除消息
              </UiButton>
            </div>
          </Modal>
        )}
      </div>
    </article>
  );
});
