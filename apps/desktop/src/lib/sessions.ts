import type { Message, Session } from "./types";
import type { SessionResult } from "@lumo/protocol/remote-types";
import { visibleTeamText } from "./team";

export function lastMessage(messages: Message[], predicate: (message: Message) => boolean) {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (predicate(messages[index])) return messages[index];
  }
}

export const sessionBusy = (session: Session) =>
  ["thinking", "approval"].includes(session.status) ||
  session.execution?.status === "active" ||
  session.teamRun?.status === "active";

const results = new WeakMap<Session, SessionResult | undefined>();

export function sessionResult(session: Session): SessionResult | undefined {
  if (results.has(session)) return results.get(session);
  const result = latestResult(session);
  results.set(session, result);
  return result;
}

function latestResult(session: Session): SessionResult | undefined {
  if (sessionBusy(session) || session.teamRun?.status === "waiting") return;
  const last = session.messages.at(-1);
  const failed =
    session.status === "error" ||
    session.teamRun?.status === "error" ||
    (session.status === "idle" && last?.status === "error");
  if (!failed && session.status !== "completed") return;
  const kind = failed ? "error" : "completed";
  let result: Message | undefined;
  let at = 0;
  for (const message of session.messages) {
    if (failed ? message.status !== "error" : message.role !== "assistant") continue;
    const finished = Math.max(message.time, message.finishedAt || 0);
    if (finished < at) continue;
    result = message;
    at = finished;
  }
  result ??= last;
  at ||= result?.time || session.created;
  const id = JSON.stringify([kind, result?.id || session.teamRun?.id || null, at]);
  return { id, kind, at, viewed: session.viewedResultId === id || undefined };
}

export function sessionActivity(
  session: { created: number; status: string },
  messages: readonly { time: number; finishedAt?: number; role: string }[],
  busy: boolean,
) {
  let activity = 0;
  let latestReplyAt = 0;
  for (const message of messages) {
    const at = Math.max(message.time, message.finishedAt || 0);
    activity = Math.max(activity, at);
    if (message.role === "assistant") latestReplyAt = Math.max(latestReplyAt, at);
  }
  return {
    activity: activity || session.created,
    completedAt:
      !busy && session.status === "completed" && latestReplyAt ? latestReplyAt : undefined,
  };
}

export function sessionModeBlockReason(session?: Session) {
  if (!session) return;
  if (session.archivedAt) return "请先恢复归档会话";
  if (
    sessionBusy(session) ||
    session.workflowInProgress ||
    session.messages.some(
      (message) =>
        (message.runId || message.deviceExecution) &&
        !message.segmentClosed &&
        (message.status === "thinking" || message.status === "approval"),
    )
  )
    return "请先停止任务再切换模式";
  if (session.mode === "team" && session.teamRun?.status === "waiting")
    return "请先处理团队待确认的事项，再切换模式";
  if (session.execution && session.execution.status !== "complete")
    return "请先结束持续任务再切换模式";
  if (session.queuedMessages?.length) return "请先处理待发送消息再切换模式";
}

/** A draft or imported source alone is not an executed conversation. */
export const executionStarted = (session?: Pick<Session, "messages">) =>
  !!session?.messages.some(
    (m) => m.role === "assistant" && (!!m.runId || !!m.status || m.blocks.length > 0),
  );

// Message arrays are immutable store snapshots. Build turn/run indexes once per
// snapshot rather than scanning the entire history for every subscribed row.
const historyIndexes = new WeakMap<
  Session["messages"],
  {
    activeRuns: Set<string>;
    assistantRuns: Map<string, Session["messages"]>;
    failedTurns: Set<string>;
    lastUser?: string;
  }
>();
function historyIndex(messages: Session["messages"]) {
  const cached = historyIndexes.get(messages);
  if (cached) return cached;
  const activeRuns = new Set<string>();
  const assistantRuns = new Map<string, Session["messages"]>();
  const failedTurns = new Set<string>();
  let lastUser: string | undefined;
  for (const message of messages) {
    if (message.role === "user") lastUser = message.id;
    if (message.role === "assistant" && message.runId) {
      const segments = assistantRuns.get(message.runId);
      if (segments) segments.push(message);
      else assistantRuns.set(message.runId, [message]);
    }
    if (lastUser && ["error", "cancelled"].includes(message.status || ""))
      failedTurns.add(lastUser);
    if (
      message.runId &&
      !message.segmentClosed &&
      ["thinking", "approval"].includes(message.status || "")
    )
      activeRuns.add(message.runId);
  }
  const index = { activeRuns, assistantRuns, failedTurns, lastUser };
  historyIndexes.set(messages, index);
  return index;
}

export function deliverySegments(message: Session["messages"][number], session?: Session) {
  if (!session || !message.runId) return undefined;
  return historyIndex(session.messages).assistantRuns.get(message.runId);
}

export function isTeamReply(message: Message) {
  return message.role === "assistant" && !!message.teamRunId;
}

export function canRemoveConversationMessage(session: Session | undefined, message: Message) {
  if (!session || session.archivedAt || message.removedFromConversation) return false;
  if (!isTeamReply(message)) return !sessionBusy(session);
  return (
    (message.status === undefined ||
      ["completed", "error", "cancelled"].includes(message.status)) &&
    (!message.runId || !historyIndex(session.messages).activeRuns.has(message.runId))
  );
}

export function messageChangesReady(message: Session["messages"][number], session?: Session) {
  if (!["completed", "error", "cancelled"].includes(message.status || "")) return false;
  if (
    message.teamRunId &&
    session?.teamRun?.id === message.teamRunId &&
    session.teamRun.status === "active"
  )
    return false;
  if (
    message.executionId &&
    session?.execution?.id === message.executionId &&
    session.execution.status === "active"
  )
    return false;
  return (
    !message.runId || !session || !historyIndex(session.messages).activeRuns.has(message.runId)
  );
}

export function terminalContextRuns(messages: Session["messages"]): string[] {
  const active = new Set(
    messages
      .filter(
        (m) => m.runId && !m.segmentClosed && ["thinking", "approval"].includes(m.status || ""),
      )
      .map((m) => m.runId),
  );
  return [
    ...new Set(
      messages
        .filter(
          (m) =>
            m.runId &&
            !active.has(m.runId) &&
            ["completed", "error", "cancelled"].includes(m.status || ""),
        )
        .map((m) => m.runId!),
    ),
  ];
}

export function forkSessionSnapshot(
  source: Session,
  range?: { fromMessageId?: string; toMessageId: string },
): Session {
  const fork = structuredClone(source);
  if (range) {
    const start = range.fromMessageId
      ? source.messages.findIndex((m) => m.id === range.fromMessageId)
      : 0;
    const end = source.messages.findIndex((m) => m.id === range.toMessageId);
    if (start < 0 || end < start) throw new Error("请选择有效的历史范围");
    fork.messages = fork.messages.slice(start, end + 1);
  }
  return {
    ...fork,
    kind: undefined,
    id: crypto.randomUUID(),
    name: `${source.name} · 分支`.slice(0, 120),
    forkedFrom: source.id,
    checkpointRestore: undefined,
    created: Date.now(),
    status: "idle",
    renamed: true,
    nativeIds: {},
    queuedMessages: [],
    queueVersions: undefined,
    queueStateSequence: undefined,
    queuePaused: undefined,
    queueDetail: undefined,
    execution: undefined,
    teamRun: undefined,
    teamVersions: undefined,
    teamStateSequence: undefined,
    scheduleId: undefined,
    channelTask: undefined,
    deviceTask: undefined,
    archivedAt: undefined,
    pinnedAt: undefined,
    viewedResultId: undefined,
    messages: fork.messages
      .filter((message) => !message.removedFromConversation)
      .map((message) => ({
        ...message,
        blocks: message.blocks.map((block) =>
          message.teamRunId && block.type === "text"
            ? { ...block, text: visibleTeamText(block.text) }
            : block,
        ),
        id: crypto.randomUUID(),
        approval: undefined,
        runId: undefined,
        hostQueued: undefined,
        retryOf: undefined,
        queueRevision: undefined,
        queueOrdinal: undefined,
        nativeKey: undefined,
        executionId: undefined,
        teamRunId: undefined,
        teamTaskId: undefined,
        teamTaskTitle: undefined,
        status: ["thinking", "approval"].includes(message.status || "")
          ? "cancelled"
          : message.status,
      })),
  };
}

// Associate failures with the user turn up to the next user message.
export function failedUserMessage(session: Session, messageId: string): boolean {
  if (session.teamRun?.userMessageId === messageId && session.teamRun.status === "complete")
    return false;
  const index = historyIndex(session.messages);
  return (
    index.failedTurns.has(messageId) ||
    (index.lastUser === messageId && ["error", "cancelled"].includes(session.status))
  );
}

export function replaceFailedTurn(
  messages: Session["messages"],
  user: Session["messages"][number],
) {
  const index = messages.findIndex((m) => m.id === user.id && m.role === "user");
  if (index < 0) throw new Error("重试消息不存在");
  const next = messages.findIndex((m, i) => i > index && m.role === "user");
  return [...messages.slice(0, index), user, ...messages.slice(next < 0 ? messages.length : next)];
}

export function insertTurnReply(
  messages: Session["messages"],
  userId: string | undefined,
  reply: Session["messages"][number],
) {
  const index = userId ? messages.findIndex((m) => m.id === userId && m.role === "user") : -1;
  const next = index < 0 ? -1 : messages.findIndex((m, i) => i > index && m.role === "user");
  return next < 0
    ? [...messages, reply]
    : [...messages.slice(0, next), reply, ...messages.slice(next)];
}
