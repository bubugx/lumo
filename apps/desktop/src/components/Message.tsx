import { getLocale, t as translate, useLocale } from "../lib/i18n";
import { LumoTasks } from "./LumoTasks";
import type { LumoWork } from "@lumo/protocol/lumo";
import { executionMessage } from "../lib/execution";
import { messageBody, visibleMessageReferences } from "../lib/text-references";
import { requestSessionTask, useTaskInbox } from "../lib/task-inbox";
import { TextReferences } from "./TextReferences";
import { ComposerSurface, ComposerSendButton } from "./ComposerSurface";
import { RichEditor } from "./RichEditor";
import { deviceCoordinator } from "../lib/devices";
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
import {
  ArrowUpRight,
  CornerDownLeft,
  ListTodo,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Puzzle,
  RotateCcw,
  SquareTerminal,
  Workflow,
} from "lucide-react";
import { ApprovalCard } from "./ApprovalCard";
import { ShieldCheck, Loader2, Check, Copy, FileText } from "lucide-react";
import { MessageMarkdown } from "./MessageMarkdown";
import {
  messageFailureText,
  stoppedPendingRecord,
  visibleAssistantText,
} from "@lumo/protocol/message-text";
import { useHub } from "../lib/store";
import { formatTime, errorText } from "../lib/bridge";
import type { Message } from "../lib/types";
import { AgentMark } from "./AgentMark";
import { Avatar } from "./Avatar";
import { activityLabel, isToolActivity } from "../lib/activity";
import { agentFailureGuidance, agentFailureText } from "../lib/agent-health";
import { ExecutionTrace } from "./ExecutionTrace";
import { AgentRunStatus } from "./AgentRunStatus";
import { visibleTeamBlocks } from "../lib/team";
import {
  canReadFullMessage,
  messageMarkdownText,
  messageText,
  truncatedMessageSuffix,
} from "../lib/message-text";
import { openArtifact } from "../lib/file-preview";
import { openSearchTarget } from "../lib/search-navigation";
import { MessageAttachment } from "./MessageAttachment";
import { lazy, memo, Suspense, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useConversationSource, type ConversationTextBlock } from "../lib/conversation-source";
import { computerObjectId } from "../lib/computer-identity";
import { openWorkspaceBrowser } from "../lib/browser-navigation";
import { useShallow } from "zustand/react/shallow";
import { TaskCheckpoints } from "./TaskCheckpoints";
import { openWorkflowArtifact } from "../lib/workflow-conversation";
import { lumoMessageTime, lumoStoppedReplyText, lumoSummary } from "../lib/lumo-discussion";
import { openLumoMessageTool } from "../lib/tool-resources";
import { MessageContextMenu } from "./MessageContextMenu";
import "./LumoConversation.less";
const RemoteDeviceSession = lazy(() =>
  import("./DevicesSettings").then((module) => ({ default: module.RemoteDeviceSession })),
);

function safeExternalUrl(url?: string) {
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

function SessionAssignmentLinks({
  assignment,
  outgoing,
  instruction,
}: {
  assignment: NonNullable<Message["sessionAssignment"]>;
  outgoing: boolean;
  instruction?: string;
}) {
  const ids = outgoing ? assignment.sessionIds : [assignment.sourceSessionId];
  const sessions = useHub(
    useShallow((state) => state.sessions.filter((session) => ids.includes(session.id))),
  );
  return (
    <section
      className="lumo-message-work session-assignment-cards"
      aria-label={
        outgoing ? translate("会话派发", "Dispatch Session") : translate("来源会话", "Source Session")
      }
    >
      <div className="lumo-work-list">
        {ids.map((id) => {
          const session = sessions.find((item) => item.id === id);
          const title =
            session?.name || assignment.sessionNames?.[id] || translate("会话", "Session");
          return (
            <UiButton
              key={id}
              className="lumo-work-row"
              disabled={!session}
              title={instruction || title}
              aria-label={`${outgoing ? translate("打开目标会话", "Open target session") : translate("返回来源会话", "Return to source session")}，${title}`}
              onClick={() => openSearchTarget({ kind: "session", id })}
            >
              <MessageSquare size={16} aria-hidden="true" />
              <span>
                <strong>{title}</strong>
                {instruction && <small>{instruction}</small>}
              </span>
              <em>
                {!session
                  ? translate("会话不可用", "Session Unavailable")
                  : outgoing
                    ? translate("已派发", "Dispatched")
                    : translate("来源会话", "Source Session")}
              </em>
              {session && <ArrowUpRight size={13} aria-hidden="true" />}
            </UiButton>
          );
        })}
      </div>
    </section>
  );
}

const noMessageTextSubscription = () => () => {};

const MessageText = memo(function MessageText({
  text,
  assistant,
  remote = false,
  streaming = false,
  mentionNames,
  block,
  messageId,
  sessionId,
}: {
  text: string;
  assistant: boolean;
  remote?: boolean;
  streaming?: boolean;
  mentionNames?: readonly string[];
  block?: ConversationTextBlock;
  messageId?: string;
  sessionId?: string;
}) {
  useLocale();
  const source = useConversationSource();
  const reader = messageId && block && canReadFullMessage(block) ? source?.messageText : undefined;
  const read = useSyncExternalStore(
    reader?.subscribe ?? noMessageTextSubscription,
    () => (reader && block && messageId ? reader.get(messageId, block) : undefined),
    () => undefined,
  );
  const { text: expanded, loading, error } = read ?? {};
  const hasMore = !!reader && expanded === undefined;
  const body = expanded ?? (hasMore ? text.replace(truncatedMessageSuffix, "") : text);
  return (
    <MessageMarkdown
      messageBody
      shareExclude={!!block?.textReference}
      appLinks={assistant}
      remote={remote}
      streaming={streaming && expanded === undefined}
      mentionNames={mentionNames}
      sessionId={sessionId}
      text={messageMarkdownText(body, assistant)}
      messageId={messageId}
      blockId={block?.id}
      tail={
        hasMore && (
          <>
            <span aria-hidden="true">…</span>
            <span className="message-load-controls">
              <UiButton
                type="button"
                className="message-load-full"
                disabled={!source?.online}
                aria-disabled={loading || undefined}
                aria-busy={loading || undefined}
                title={
                  !source?.online
                    ? translate(
                        "连接执行电脑后可加载完整消息",
                        "Message Connect execution computer to load full messages.",
                      )
                    : undefined
                }
                onClick={() => {
                  if (source?.online && block && messageId) void reader?.load(messageId, block);
                }}
              >
                {loading
                  ? translate("正在加载…", "Loading…")
                  : error
                    ? translate("重试加载完整消息", "Retry loading full message")
                    : translate("加载完整消息", "Load Full Messages")}
              </UiButton>
              {error && (
                <span className="message-load-error" role="alert">
                  {error}
                </span>
              )}
            </span>
          </>
        )
      }
    />
  );
});

export function LumoExecutionDetails({
  sessionId,
  messageId,
}: {
  sessionId?: string;
  messageId?: string;
}) {
  const source = useConversationSource();
  const local = useHub((state) => state.sessions.find((session) => session.id === sessionId));
  const session = source?.session || local;
  const selected = session?.messages.find((message) => message.id === messageId);
  if (!session || !selected)
    return (
      <div className="tool-empty">
        {translate("这条消息已不可用", "This message is no longer available.")}
      </div>
    );
  const messages = selected.runId
    ? session.messages.filter(
        (message) => message.role === "assistant" && message.runId === selected.runId,
      )
    : [selected];
  return (
    <MessageContextMenu sessionId={session.id}>
      <section
        className="lumo-execution-details"
        aria-label={translate("管家执行详情", "Loading full message")}
      >
        {messages.map((message) => (
          <MessageView
            key={message.id}
            message={message}
            sessionId={session.id}
            display="execution"
          />
        ))}
      </section>
    </MessageContextMenu>
  );
}
export const MessageView = memo(function MessageView({
  message,
  sessionId,
  assignmentReceipts,
  display = "timeline",
  relatedCount,
  messageWork,
  beforeReply,
  shareControl,
  shareSelected,
  onShareClick,
}: {
  message: Message;
  sessionId?: string;
  assignmentReceipts?: Message[];
  display?: "timeline" | "execution" | "discussion";
  relatedCount?: number;
  messageWork?: LumoWork[];
  beforeReply?: () => void;
  shareControl?: React.ReactNode;
  shareSelected?: boolean;
  onShareClick?: React.MouseEventHandler<HTMLElement>;
}) {
  useLocale();
  const source = useConversationSource();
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
  const [remoteChanges, setRemoteChanges] = useState<{
    key: string;
    files: NonNullable<Message["fileChanges"]>;
  }>();
  const [readingChanges, setReadingChanges] = useState(false);
  const [editingText, setEditingText] = useState<string | null>(null);
  const [branching, setBranching] = useState(false);
  const [branchStart, setBranchStart] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const taskMenu = useRef<HTMLSpanElement>(null);

  const getSession = (state: ReturnType<typeof useHub.getState>) =>
    source?.session ||
    (sessionId
      ? state.sessions.find((t) => t.id === sessionId)
      : state.sessions.find((t) => t.messages.some((item) => item.id === m.id)));
  const {
    changesReady,
    showArtifacts,
    ownerId,
    checkpointDirectory,
    failed,
    disabled,
    agent,
    role,
  } = useHub(
    useShallow((state) => {
      const session = getSession(state);
      return {
        changesReady: messageChangesReady(m, session),
        showArtifacts:
          m.role === "assistant" &&
          (m.status === undefined || messageChangesReady(m)) &&
          (deliverySegments(m, session)?.at(-1)?.id ?? m.id) === m.id,
        ownerId: session?.id,
        checkpointDirectory:
          !source && session && session.kind !== "lumo" && m.role === "assistant" && m.runId
            ? session.directory ||
              state.workspaces.find((item) => item.id === session.workspaceId)?.path
            : undefined,
        failed: source
          ? source.failed.has(m.id)
          : !!session && m.role === "user" && failedUserMessage(session, m.id),
        disabled:
          submitting ||
          !session ||
          !!session.archivedAt ||
          sessionBusy(session) ||
          (!!source && !source.online),
        agent: state.agents.find((a) => a.id === m.agentId),
        role: source ? undefined : state.roles.find((r) => r.id === m.roleId),
      };
    }),
  );
  const s = useHub.getState();
  const send = source?.send || s.send;
  const mentionNames = useMemo(
    () =>
      source
        ? m.mentionNames
        : m.role === "user"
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
    [source, m.role, m.mentionNames, m.mentionIds, s.resources, s.roles, s.plugins],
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
      aria-label={translate("查看任务", "View tasks")}
      onClick={() => useHub.getState().update({ page: "inbox", inboxTargetId: trackedTask.id })}
    >
      <ListTodo size={13} />
      <span>{translate("查看任务", "View tasks")}</span>
    </UiButton>
  );
  const session = getSession(s);
  const pluginPush = m.pluginPush;
  const pushPlugin = pluginPush
    ? s.plugins.find((plugin) => plugin.id === pluginPush.pluginId)
    : undefined;
  const pushSourceUrl = safeExternalUrl(pluginPush?.sourceRef?.url);
  const concierge =
    !pluginPush && display !== "execution" && session?.kind === "lumo" && m.role === "assistant";
  const settled = m.status === undefined || ["completed", "error", "cancelled"].includes(m.status);
  const stopped = stoppedPendingRecord(m);
  const streamingReply = !settled && !m.approval && !stopped;
  const summary =
    concierge && (settled || streamingReply)
      ? lumoSummary(m, deliverySegments(m, session), streamingReply)
      : "";
  const relatedLabel =
    ownerId && relatedCount
      ? translate(
          "查看相关对话 · {0} 条",
          "Message View related conversations · {0} messages.",
          relatedCount,
        )
      : "";
  const executionLink = concierge && ownerId && m.runId && !m.lumoProgress && (
    <UiButton
      className="lumo-execution-link"
      aria-label={translate("查看执行详情", "View execution details")}
      title={translate("查看执行详情", "View execution details")}
      onClick={() => openLumoMessageTool("lumo-execution", ownerId, m.id)}
    >
      <SquareTerminal size={13} aria-hidden="true" />
      <span>
        <span className="lumo-execution-verb">{translate("查看", "View")}</span>
        {translate("执行详情", "Run details")}
      </span>
    </UiButton>
  );
  const initialChanges = m.fileChanges || [];
  const changeCount = source ? (m.fileChangeCount ?? initialChanges.length) : initialChanges.length;
  const changesKey = source
    ? JSON.stringify([source.session.id, m.id, changeCount, initialChanges])
    : "";
  const changes = remoteChanges?.key === changesKey ? remoteChanges.files : initialChanges;
  const hasMoreChanges = changes.length < changeCount;
  const readMoreChanges = async () => {
    if (!source || readingChanges || !source.online) return;
    setReadingChanges(true);
    try {
      const page = await source.readChanges(m.id, changes.length);
      if (
        page.total !== changeCount ||
        !page.changes.length ||
        (page.nextOffset ?? changeCount) !== changes.length + page.changes.length
      )
        throw Error(
          translate(
            "文件变更已更新，请刷新后重试。",
            "Message File changes have been updated. Refresh and retry.",
          ),
        );
      setRemoteChanges({ key: changesKey, files: [...changes, ...page.changes] });
      setAllChanges(true);
    } catch (error) {
      s.notify(errorText(error));
    } finally {
      setReadingChanges(false);
    }
  };
  const editMessage = async () => {
    if (disabled) return;
    if (!source) {
      setEditingText(messageBody(m));
      return;
    }
    setSubmitting(true);
    try {
      setEditingText(await source.readUserMessage(m.id));
    } catch (error) {
      s.notify(errorText(error));
    } finally {
      setSubmitting(false);
    }
  };
  const saveEdit = async () => {
    if (disabled || !editingText?.trim()) return;
    setSubmitting(true);
    try {
      await send(editingText, m.attachments, {
        sessionId: ownerId,
        editMessageId: m.id,
        mentionIds: m.mentionIds,
        contextIds: m.contextIds,
        commands: m.commands,
        onAccepted: () => setEditingText(null),
      });
    } catch (error) {
      s.notify(errorText(error));
    } finally {
      setSubmitting(false);
    }
  };
  const viewChange = (path: string) => openArtifact(path, true, ownerId, "user", m.runId, m.id);
  const replyText = m.blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
  const executionKind =
    m.role === "user" ? m.executionKind || executionMessage(replyText)?.kind : undefined;
  const copy = async () => {
    try {
      const fullText = concierge
        ? summary
        : source
          ? (
              await Promise.all(
                m.blocks
                  .filter((block) => block.type === "text")
                  .map(async (block) =>
                    (block as typeof block & { truncated?: boolean }).truncated || block.textSource
                      ? (await source.readBlock(m.id, block)).text
                      : block.text,
                  ),
              )
            ).join("\n")
          : replyText;
      await navigator.clipboard.writeText(
        m.role === "assistant" ? messageText(visibleAssistantText(fullText)) : fullText,
      );
      s.notify(
        m.role === "assistant"
          ? translate("回复已复制", "Reply Copied")
          : translate("消息已复制", "Message Copied"),
      );
    } catch (error) {
      s.notify(translate("复制失败：", "Could not copy: ") + errorText(error));
    }
  };
  // Text stays in the timeline when later tool calls arrive. Only contiguous
  // process blocks are grouped; a response is never moved into a collapsed trace.
  const references = m.role === "user" ? visibleMessageReferences(m) : [];
  const recordedFailure = messageFailureText(m);
  const failure = recordedFailure
    ? agentFailureText(recordedFailure) || recordedFailure
    : undefined;
  const failureGuidance =
    failure &&
    agentFailureGuidance(
      failure,
      (deliverySegments(m, session) || [m]).some(
        (segment) =>
          (segment.fileChangeCount ?? segment.fileChanges?.length ?? 0) > 0 ||
          segment.blocks.some(isToolActivity),
      ),
    );
  const timeline: { blocks: typeof m.blocks; text: boolean }[] = [];
  for (const block of concierge ? [] : m.blocks) {
    if (recordedFailure && block.type === "text" && block.text.trim() === recordedFailure) continue;
    if (m.role === "user" && block.type === "text" && (block.textReference || !block.text.trim()))
      continue;
    const text = block.type === "text";
    const last = timeline.at(-1);
    if (!text && last && !last.text) last.blocks.push(block);
    else timeline.push({ text, blocks: [block] });
  }
  const visibleReply = concierge ? summary : messageText(visibleAssistantText(replyText)).trim();
  const assistantActions = m.role === "assistant" && (settled || executionLink) && (
    <div
      className="assistant-message-actions"
      aria-label={translate("回复操作", "Reply to Operation")}
    >
      {executionLink}
      {settled && (
        <>
          {taskLink}
          {checkpointDirectory && m.runId && ownerId && (
            <TaskCheckpoints cwd={checkpointDirectory} sessionId={ownerId} runId={m.runId} />
          )}
          {!!visibleReply &&
            !source &&
            display !== "execution" &&
            session?.kind === "lumo" &&
            ownerId && (
              <UiButton
                className="message-reply-action"
                aria-label={translate("回复管家", "Reply to Lumo Assistant")}
                title={translate(
                  "引用这条回复继续询问管家",
                  "Message Refer to this reply to continue asking the assistant.",
                )}
                onClick={() => {
                  beforeReply?.();
                  window.dispatchEvent(
                    new CustomEvent("lumo:compose", {
                      detail: {
                        mode: "append",
                        sessionId: ownerId,
                        text: "",
                        attachments: [],
                        textReferences: [
                          {
                            id: `reply:${m.id}`,
                            sessionId: ownerId,
                            messageId: m.id,
                            text: visibleReply,
                          },
                        ],
                      },
                    }),
                  );
                }}
              >
                <CornerDownLeft size={13} />
                <span>{translate("回复", "Reply")}</span>
              </UiButton>
            )}
          {!!visibleReply && (
            <UiButton
              className="copy-response"
              aria-label={translate("复制回复", "Copy Reply")}
              title={translate("复制回复", "Copy Reply")}
              onClick={() => void copy()}
            >
              <Copy size={13} />
            </UiButton>
          )}
          {ownerId && (
            <span className="message-more-actions" ref={taskMenu}>
              <Menu
                label={translate("消息操作", "Message Operation")}
                items={[
                  ...(!source && !session?.archivedAt
                    ? [
                        {
                          label: translate("创建任务…", "Create Task…"),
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
                    label: translate("从此处创建分支", "Create branch from here"),
                    onSelect: () => {
                      setBranchStart(session?.messages[0]?.id || "");
                      setBranching(true);
                    },
                  },
                  {
                    label: translate("移除这条消息", "Remove this message"),
                    disabled,
                    danger: true,
                    onSelect: () => setDeleting(true),
                  },
                ]}
              />
            </span>
          )}
        </>
      )}
    </div>
  );

  return (
    <article
      id={
        display === "timeline"
          ? `message-${source ? computerObjectId(source.deviceId, m.id) : m.id}`
          : undefined
      }
      data-message-id={m.id}
      data-share-row={shareControl ? m.id : undefined}
      data-share-checked={shareSelected || undefined}
      onClick={onShareClick}
      tabIndex={0}
      className={`message ${m.role}${concierge ? " lumo-bubble-message" : ""}${pluginPush ? ` plugin-push-message plugin-push-${pluginPush.mode}` : ""} ${editingText !== null ? "is-editing" : ""} ${m.roleId ? "has-role" : ""} ${agent?.avatar ? "has-agent-avatar" : ""}`}
    >
      {shareControl}
      <div className="message-avatar">
        {pluginPush ? (
          pushPlugin?.iconData ? (
            <img className="plugin-push-avatar" src={pushPlugin.iconData} alt="" />
          ) : (
            <span className="plugin-push-avatar-fallback" aria-hidden="true">
              <Puzzle size={15} />
            </span>
          )
        ) : m.role === "user" ? (
          <span className="user-avatar">{translate("你", "You")}</span>
        ) : m.role === "system" ? (
          <ShieldCheck size={17} />
        ) : m.roleId ? (
          <Avatar avatar={role?.avatar || m.avatar} name={m.name} size={29} />
        ) : (
          <AgentMark agent={agent} size={29} />
        )}
      </div>
      <div className="message-main">
        <div
          className={`message-heading${relatedLabel ? " has-lumo-related" : ""}${pluginPush ? " has-plugin-push" : ""}`}
        >
          <strong>{pluginPush ? pluginPush.pluginName : m.name}</strong>
          {pluginPush && (
            <span className="plugin-push-badge">
              {pluginPush.mode === "wake"
                ? translate("事件唤醒", "Event Activation")
                : translate("插件推送", "Plugin Push")}
            </span>
          )}
          {pluginPush?.sourceRef &&
            (pushSourceUrl ? (
              <a
                className="plugin-push-source"
                href={pushSourceUrl}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  try {
                    openWorkspaceBrowser(pushSourceUrl, undefined, ownerId || sessionId);
                  } catch (error) {
                    useHub.getState().notify(errorText(error));
                  }
                }}
              >
                <span>{pluginPush.sourceRef.label}</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </a>
            ) : (
              <span className="plugin-push-source">{pluginPush.sourceRef.label}</span>
            ))}
          {m.deviceExecution && (
            <UiButton
              className="plain message-device-badge"
              title={translate(
                "查看执行电脑的会话和审批",
                "Message Check session and approval on the execution computer.",
              )}
              disabled={!remoteView?.sessionId}
              onClick={() => setRemoteOpen(true)}
            >
              {translate("电脑 · ", "Computer · ")}
              {m.deviceExecution.deviceName}
            </UiButton>
          )}
          {remoteTask?.status === "uncertain" && (
            <UiButton
              className="plain"
              onClick={() =>
                void deviceCoordinator.reconcile(remoteTask.id).catch((e) => s.notify(errorText(e)))
              }
            >
              {translate("核对任务", "Verify Tasks")}
            </UiButton>
          )}
          {remoteOpen && remoteView && (
            <Suspense
              fallback={
                <Modal
                  title={translate(
                    "{0} · 协作会话",
                    "{0} · Collaborative session",
                    remoteView.deviceName,
                  )}
                  onClose={() => setRemoteOpen(false)}
                >
                  <p role="status">
                    {translate("正在加载会话…", "This message is no longer available")}
                  </p>
                </Modal>
              }
            >
              <RemoteDeviceSession task={remoteView} onClose={() => setRemoteOpen(false)} />
            </Suspense>
          )}
          {role && <span className="message-agent-label">{agent?.name}</span>}
          {m.teamTaskTitle && <span className="message-task-title">{m.teamTaskTitle}</span>}
          {m.role !== "user" && <time>{formatTime(concierge ? lumoMessageTime(m) : m.time)}</time>}
          {ownerId && relatedLabel && (
            <UiButton
              className="lumo-related-link"
              aria-label={relatedLabel}
              title={relatedLabel}
              onClick={() => openLumoMessageTool("lumo-discussion", ownerId, m.id)}
            >
              <MessagesSquare size={13} aria-hidden="true" />
              <span>
                {translate("查看相关对话", "Lumo execution details")}
                <span className="lumo-related-count">
                  {" "}
                  · {relatedCount}
                  {translate(" 条", " Threads")}
                </span>
              </span>
            </UiButton>
          )}
          {m.role !== "user" && !concierge && m.status === "thinking" && !stopped && (
            <span className="thinking-label">
              <Loader2 size={11} className="spin" />
              {translate("正在工作", "Working")}
            </span>
          )}
          {m.role !== "user" && !concierge && m.status === "completed" && (
            <Check size={12} className="text-sage" />
          )}
          {m.role !== "user" && !concierge && m.status === "cancelled" && (
            <span className="muted">{translate("已停止", "Stopped")}</span>
          )}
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
                    <small>{translate("文件夹引用", "Folder References")}</small>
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
                messageId={m.id}
              />
            ))}
          </div>
        )}
        <TextReferences references={references} />
        {editingText !== null ? (
          <div
            className="message-inline-editor"
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <ComposerSurface>
              <RichEditor
                autoFocus
                label={translate("编辑消息内容", "Edit message")}
                value={editingText}
                onChange={(value) => setEditingText(value)}
                placeholder={translate("编辑这条消息…", "Loading session…")}
                onFiles={() =>
                  s.notify(
                    translate(
                      "请在底部输入框添加新附件；原消息附件会随本次编辑保留",
                      "Add new attachments in the bottom input box; original message attachments will be retained in this edit.",
                    ),
                  )
                }
                onSubmit={() => void saveEdit()}
              />
              <div className="composer-bottom">
                <UiButton className="plain" onClick={() => setEditingText(null)}>
                  {translate("取消", "Cancel")}
                </UiButton>
                <span className="composer-spacer" />
                <ComposerSendButton
                  title={translate("保存并重新发送", "Save and resend")}
                  aria-label={translate("保存并重新发送", "Save and resend")}
                  disabled={disabled || !editingText.trim()}
                  onClick={() => void saveEdit()}
                />
              </div>
            </ComposerSurface>
          </div>
        ) : pluginPush ? (
          <div className="plugin-push-card">
            {pluginPush.title && <div className="plugin-push-title">{pluginPush.title}</div>}
            {m.blocks
              .filter((block) => block.type === "text")
              .map((block) => (
                <MessageText
                  key={block.id}
                  block={block}
                  messageId={m.id}
                  sessionId={ownerId}
                  text={block.text}
                  assistant={false}
                  remote={!!m.deviceExecution}
                />
              ))}
          </div>
        ) : concierge ? (
          <>
            <div className="lumo-reply-bubble">
              {summary ? (
                <MessageText
                  text={summary}
                  assistant
                  remote={!!m.deviceExecution}
                  streaming={streamingReply}
                  sessionId={ownerId}
                  messageId={m.id}
                />
              ) : streamingReply ? (
                <p className="lumo-reply-state lumo-reply-loading" role="status">
                  <Loader2 className="spin" size={14} aria-hidden="true" />
                  {translate("正在处理…", "Processing...")}
                </p>
              ) : (
                <p className="lumo-reply-state" role={settled ? undefined : "status"}>
                  {m.approval
                    ? translate("有一项需要你确认。", "View related conversation")
                    : m.status === "error"
                      ? translate(
                          "这次处理遇到了问题，可以打开执行详情查看原因。",
                          "The processing had problems and the details of the execution could be opened to see why.",
                        )
                      : m.status === "cancelled" || stopped
                        ? lumoStoppedReplyText(m)
                        : translate("本轮处理已结束。", "Edit this message…")}
                </p>
              )}
            </div>
            {assistantActions}
          </>
        ) : (
          <>
            <AgentRunStatus message={m} />
            {timeline.map((entry, index) =>
              entry.text ? (
                entry.blocks.map((b) => (
                  <MessageText
                    key={b.id}
                    block={b}
                    messageId={m.id}
                    sessionId={ownerId}
                    text={b.text}
                    assistant={m.role === "assistant"}
                    remote={!!m.deviceExecution}
                    streaming={m.status === "thinking" && !stopped}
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
        {!concierge &&
          m.status === "completed" &&
          !m.blocks.some((b) => b.type === "text") &&
          m.blocks.some((b) => activityLabel(b).kind === "compact") && (
            <div className="markdown">
              <p>
                {translate(
                  "上下文已压缩。可以继续当前会话。",
                  "Message Context has been compressed. Continue the current session.",
                )}
              </p>
            </div>
          )}
        {!concierge &&
          m.status === "thinking" &&
          !stopped &&
          !m.blocks.length &&
          m.teamTaskTitle && (
            <p className="team-live-status">
              {m.name}
              {translate(" 正在", " Currently")}
              {m.teamTaskTitle}
              {translate(
                "，等待 Agent 返回内容；执行输出会实时显示在这里。",
                "Wait for the agent to return content; the execution output will be displayed in real-time here.",
              )}
            </p>
          )}
        {!concierge && m.status === "thinking" && !stopped && !m.blocks.length && (
          <div
            className="thinking-dots"
            role="status"
            aria-label={
              m.teamTaskTitle
                ? translate("正在{0}", "Currently {0}", m.teamTaskTitle)
                : translate("正在等待 Agent 输出", "Message Waiting for Agent output.")
            }
          >
            <i />
            <i />
            <i />
          </div>
        )}
        {!m.lumoProgress && m.role === "assistant" && !m.deviceExecution && !source && (
          <MessagePluginDeliveries message={m} sessionId={ownerId || sessionId || ""} />
        )}
        {m.workflowArtifact && (
          <section
            className="message-artifacts"
            aria-label={translate("工作流产物", "Workflow Deliverables")}
          >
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
                  {m.workflowArtifact.updated
                    ? translate("已更新工作流", "There is something you need to confirm.")
                    : translate("已创建工作流", "Current processing has ended")}
                  {translate(" · 点击查看", " Work flow has been updated")}
                </small>
              </span>
              <ArrowUpRight size={15} />
            </UiButton>
          </section>
        )}
        {!concierge && showArtifacts && (
          <MessageArtifacts message={m} sessionId={ownerId || sessionId || ""} />
        )}
        {!concierge && changesReady && !!initialChanges.length && (
          <section
            className="message-changes"
            aria-label={translate("本次文件变更", "A work flow has been created")}
          >
            <header>
              <strong>
                {translate("已修改 ", "Modified ")}
                {changeCount}
                {translate(" 个文件", " File")}
              </strong>
              <UiButton onClick={() => viewChange(initialChanges[0].path)}>
                {translate("查看变更", "View Changes")}
              </UiButton>
            </header>
            {(allChanges ? changes : initialChanges.slice(0, 10)).map((f) => (
              <UiButton
                key={f.path}
                title={f.path}
                data-message-file={!m.deviceExecution ? f.path : undefined}
                data-message-file-deleted={f.status === "D" ? "" : undefined}
                onClick={() => viewChange(f.path)}
              >
                <span>{f.path}</span>
                {typeof f.additions === "number" && <ins>+{f.additions}</ins>}
                {typeof f.deletions === "number" && <del>-{f.deletions}</del>}
              </UiButton>
            ))}
            {changeCount > 10 && (
              <UiButton
                className="changes-expand"
                disabled={
                  !!source &&
                  !source.online &&
                  hasMoreChanges &&
                  changes.length === initialChanges.length &&
                  !allChanges
                }
                loading={readingChanges}
                onClick={() => {
                  if (
                    !allChanges &&
                    source &&
                    hasMoreChanges &&
                    changes.length === initialChanges.length
                  )
                    void readMoreChanges();
                  else setAllChanges((v) => !v);
                }}
              >
                {allChanges
                  ? translate("收起变更", "Collapse Changes")
                  : translate(
                      "展开其余 {0} 个文件",
                      "Message Expanding {0} remaining files.",
                      changeCount - 10,
                    )}
              </UiButton>
            )}
            {source && allChanges && hasMoreChanges && (
              <UiButton
                className="changes-expand"
                disabled={!source.online}
                loading={readingChanges}
                onClick={() => void readMoreChanges()}
              >
                {translate("加载更多变更", "· Click to view")}
              </UiButton>
            )}
          </section>
        )}
        {m.approval && (
          <ApprovalCard
            key={m.approval.id}
            message={m}
            onRespond={source?.approve}
            disabled={!!source && !source.online}
          />
        )}
        {!concierge && m.status === "error" && (m.role !== "user" || !!failure) && (
          <div className="message-error">
            {failureGuidance && <div>{failureGuidance}</div>}
            {failure ||
              translate(
                "执行遇到问题，请检查上方信息后重试。",
                "If you have a problem with implementation, please check the information above and try again.",
              )}
          </div>
        )}
        {executionKind && (
          <span className="message-execution-tag">
            {executionKind === "goal"
              ? translate("目标执行", "Target Execution")
              : translate("循环执行", "Loop Execution")}
          </span>
        )}
        {!source && m.sessionAssignment && (
          <SessionAssignmentLinks assignment={m.sessionAssignment} outgoing={m.role === "system"} />
        )}
        {assignmentReceipts?.map((receipt) => (
          <SessionAssignmentLinks
            key={receipt.id}
            assignment={receipt.sessionAssignment!}
            outgoing
            instruction={messageBody(receipt)}
          />
        ))}
        {session && !!messageWork?.length && (
          <LumoTasks
            sessionId={session.id}
            messageWork={messageWork}
            relatedWork={!!m.lumoWorkIds?.length}
            variant="message"
          />
        )}
        {m.role === "user" && (
          <div className="user-message-actions">
            {taskLink}
            <time
              dateTime={new Date(m.time).toISOString()}
              title={new Date(m.time).toLocaleString(getLocale())}
            >
              {formatTime(m.time)}
            </time>
            <UiButton
              aria-label={translate("复制消息", "Copy message")}
              title={translate("复制消息", "Copy message")}
              onClick={() => void copy()}
            >
              <Copy size={13} />
            </UiButton>
            {session && !disabled && !pluginPush && (
              <>
                <UiButton disabled={disabled} onClick={() => void editMessage()}>
                  <Pencil size={13} />
                  {translate("编辑", "Edit Knowledge Library")}
                </UiButton>
                {failed && (
                  <UiButton
                    disabled={disabled}
                    onClick={() =>
                      void send(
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
                      ).catch((error) => s.notify(errorText(error)))
                    }
                  >
                    <RotateCcw size={13} />
                    {translate("重试", "Try again")}
                  </UiButton>
                )}
              </>
            )}
            {ownerId && (
              <span className="message-more-actions" ref={taskMenu}>
                <Menu
                  label={translate("消息操作", "Message Operation")}
                  items={[
                    ...(!source && !session?.archivedAt
                      ? [
                          {
                            label: translate("创建任务…", "Create Task…"),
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
                      label: translate("从此处创建分支", "Create branch from here"),
                      onSelect: () => {
                        setBranchStart(session?.messages[0]?.id || "");
                        setBranching(true);
                      },
                    },
                    ...(!disabled
                      ? [
                          {
                            label: translate("移除这条消息", "Remove this message"),
                            danger: true,
                            onSelect: () => setDeleting(true),
                          },
                        ]
                      : []),
                  ]}
                />
              </span>
            )}
          </div>
        )}
        {!concierge && assistantActions}

        {branching && session && (
          <Modal
            title={translate("创建会话分支", "This file change")}
            onClose={() => setBranching(false)}
          >
            <p>
              {translate(
                "选择起始消息，分支将包含从起点到当前消息的历史。",
                "Select the starting message, and the branch will include the history from the start to the current message.",
              )}
            </p>
            <label>
              {translate("历史起点", "Historical Origin")}
              <Select
                label={translate("分支历史起点", "Load more changes")}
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
                        .slice(0, 70) || translate("工具活动", "Tool Activities")
                    }`,
                  }))}
              />
            </label>
            <div className="form-actions">
              <UiButton className="secondary" onClick={() => setBranching(false)}>
                {translate("取消", "Cancel")}
              </UiButton>
              <UiButton
                className="primary"
                onClick={() => {
                  if (source)
                    void source
                      .fork(branchStart, m.id)
                      .then(() => setBranching(false))
                      .catch((error) => s.notify(errorText(error)));
                  else {
                    s.forkSession(ownerId!, { fromMessageId: branchStart, toMessageId: m.id });
                    setBranching(false);
                  }
                }}
              >
                {translate("创建分支", "Create Branch")}
              </UiButton>
            </div>
          </Modal>
        )}
        {deleting && (
          <Modal title={translate("移除消息", "Remove Message")} onClose={() => setDeleting(false)}>
            <p>
              {translate(
                "从此会话中移除这条消息。后续发送将使用保留的历史重新建立上下文，项目文件会保留。",
                "Removes this message from this session. The following sender will recreate the context using the history of the reservation, and the project document will be retained.",
              )}
            </p>
            <div className="form-actions">
              <UiButton className="secondary" onClick={() => setDeleting(false)}>
                {translate("取消", "Cancel")}
              </UiButton>
              <UiButton
                className="primary danger"
                disabled={disabled}
                onClick={() => {
                  if (source)
                    void source
                      .remove(m.id)
                      .then(() => setDeleting(false))
                      .catch((error) => s.notify(errorText(error)));
                  else {
                    s.removeMessages(ownerId!, [m.id]);
                    setDeleting(false);
                  }
                }}
              >
                {translate("移除消息", "Remove Message")}
              </UiButton>
            </div>
          </Modal>
        )}
      </div>
    </article>
  );
});
