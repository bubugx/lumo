import type { RunRequest } from "@lumo/protocol/native-wire";
import type { Message, Session, Status } from "./types";
import type { StoredHostEvent } from "./host-stream";
import { projectExecution } from "./host-execution";
import { insertTurnReply, replaceFailedTurn } from "./sessions";

export type PreparedQueueTurn = {
  request: RunRequest;
  assistant: Message;
  resumePrompt: string;
  contextRuns: string[];
  predecessor?: string;
};
export type QueueEntry = {
  messageId: string;
  sessionId: string;
  revision: number;
  ordinal: number;
  status: string;
  message: Message;
  createdAt: number;
  updatedAt: number;
  preparing?: boolean;
};
export type QueueEditSource = { entry: QueueEntry; contentVersion: string };
export type QueueEditBase = { message: Message; revision: number; contentVersion?: string };
export type QueueSnapshot = {
  cursor: number;
  entries: QueueEntry[];
  sessions: { sessionId: string; paused: boolean; reason?: string }[];
};
type QueueEvent = Pick<StoredHostEvent, "kind" | "sessionId" | "data"> &
  Partial<Pick<StoredHostEvent, "sequence">>;
export const nativeQueueAvailable = () =>
  typeof window !== "undefined" &&
  Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);

function flags(
  session: Session,
  sequence: number | undefined,
  paused: boolean,
  reason?: string,
): Session {
  // Snapshot reads and live delivery overlap. Only the newer authoritative
  // sequence may change session flags; IPC acknowledgements carry no cursor.
  if (sequence === undefined || sequence < (session.queueStateSequence ?? -1)) return session;
  return {
    ...session,
    queueStateSequence: sequence,
    queuePaused: paused,
    queueDetail: reason,
  };
}

export function projectQueue(sessions: Session[], event: QueueEvent): Session[] {
  if (event.kind === "queue.files")
    return projectExecution(sessions, { ...event, kind: "execution.files" });
  return sessions.map((original) => {
    if (original.id !== event.sessionId) return original;
    let session = original;
    if (
      event.kind === "queue.paused" ||
      event.kind === "queue.resumed" ||
      event.kind === "queue.turn"
    ) {
      session = flags(
        session,
        event.sequence,
        event.kind === "queue.paused",
        event.data.reason as string | undefined,
      );
    }
    const entry = event.data.entry as QueueEntry | undefined;
    if (!entry?.messageId || entry.sessionId !== session.id) return session;
    const known = session.queueVersions?.[entry.messageId] ?? -1;
    if (entry.revision <= known) return session;
    const user: Message = {
      ...entry.message,
      hostQueued: true,
      queuePreparing: !!entry.preparing,
      queueRevision: entry.revision,
      queueOrdinal: entry.ordinal,
    };
    const queued = (session.queuedMessages || []).filter((m) => m.id !== entry.messageId);
    let next: Session = {
      ...session,
      queueVersions: {
        ...session.queueVersions,
        [entry.messageId]: entry.revision,
      },
      queuedMessages:
        entry.status === "queued"
          ? [...queued, user].sort(
              (a, b) =>
                (a.queueOrdinal ?? Number.MAX_SAFE_INTEGER) -
                (b.queueOrdinal ?? Number.MAX_SAFE_INTEGER),
            )
          : queued,
    };
    if (event.kind === "queue.turn") {
      const assistant = event.data.message as Message;
      let messages = session.messages.some((m) => m.id === user.id)
        ? replaceFailedTurn(session.messages, { ...user, status: undefined })
        : [...session.messages];
      if (!messages.some((m) => m.id === user.id)) messages.push(user);
      if (assistant?.id && !messages.some((m) => m.id === assistant.id))
        messages = insertTurnReply(messages, user.id, assistant);
      next = { ...next, messages, status: "thinking" };
    } else if (event.kind === "queue.finished") {
      const status = (entry.status === "interrupted" ? "cancelled" : entry.status) as Status;
      const messages = session.messages.map((m) =>
        m.id === entry.messageId
          ? {
              ...m,
              queueRevision: entry.revision,
              status: status === "error" ? ("error" as const) : undefined,
            }
          : m.runId === event.data.runId && !m.segmentClosed
            ? {
                ...m,
                status,
                approval: undefined,
                finishedAt: m.finishedAt || entry.updatedAt,
              }
            : m,
      );
      // A delayed completion must not stop a newer active turn's UI.
      const active = messages.some(
        (m) =>
          m.role === "assistant" &&
          ["thinking", "approval"].includes(m.status || "") &&
          !m.segmentClosed,
      );
      next = { ...next, messages, status: active ? session.status : status };
    }
    return next;
  });
}

export function hydrateQueue(sessions: Session[], snapshot: QueueSnapshot): Session[] {
  let next = sessions;
  for (const entry of snapshot.entries)
    next = projectQueue(next, {
      kind: "queue.snapshot",
      sessionId: entry.sessionId,
      data: { entry },
    });
  return next.map((session) => {
    const flag = snapshot.sessions.find((s) => s.sessionId === session.id);
    return flags(session, snapshot.cursor, flag?.paused ?? false, flag?.reason);
  });
}
