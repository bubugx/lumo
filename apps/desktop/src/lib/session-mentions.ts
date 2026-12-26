import { computerReference } from "./computer-identity";
import { mentionMatches, type MentionSource } from "./mention-suggestions";
import { visibleAssistantText } from "@lumo/protocol/message-text";
import { messageBody, type TextReference } from "./text-references";
import type { Session, Workspace } from "./types";

type ConversationTarget = Pick<
  Session,
  "id" | "mode" | "kind" | "archivedAt" | "scheduleId" | "deviceTask" | "skydive"
>;

export const SESSION_MENTION_PREFIX = "session:";
export const SESSION_DROP_EVENT = "lumo:session-drop";

export function canReferenceSession(
  session: Pick<Session, "id" | "archivedAt" | "skydive">,
  sourceId?: string,
) {
  return (
    session.id !== sourceId &&
    !session.skydive &&
    !computerReference(session.id) &&
    !session.archivedAt
  );
}

export function canMentionSession(session: ConversationTarget, sourceId?: string) {
  return (
    canReferenceSession(session, sourceId) &&
    session.mode === "single" &&
    session.kind !== "lumo" &&
    !session.scheduleId &&
    !session.deviceTask
  );
}

export function sessionMentionName(session: Pick<Session, "name">) {
  return session.name.trim() || "未命名会话";
}

export function sessionTextReferences(
  mentions: readonly string[],
  sourceId: string,
  sessions: readonly Session[],
): TextReference[] {
  const ids = [...new Set(mentions)].flatMap((id) =>
    id.startsWith(SESSION_MENTION_PREFIX) ? [id.slice(SESSION_MENTION_PREFIX.length)] : [],
  );
  if (ids.length > 8) throw Error("每条消息最多引用 8 个会话");
  const excerptLimit = Math.min(800, Math.floor(9600 / Math.max(1, ids.length * 6)));
  return ids.map((id) => {
    const session = sessions.find((item) => item.id === id && canReferenceSession(item, sourceId));
    if (!session) throw Error("引用的会话不可用，请重新选择");
    const title = sessionMentionName(session);
    const excerpts: string[] = [];
    for (let index = session.messages.length - 1; index >= 0 && excerpts.length < 6; index--) {
      const message = session.messages[index];
      if (message.role !== "user" && message.role !== "assistant") continue;
      if (
        message.role === "assistant" &&
        ["thinking", "approval", "error", "cancelled"].includes(message.status || "")
      )
        continue;
      const body = messageBody(message).slice(0, 4000);
      const visible = (message.role === "assistant" ? visibleAssistantText(body) : body).trim();
      if (!visible) continue;
      const clipped =
        visible.length > excerptLimit ? visible.slice(0, excerptLimit) + "…" : visible;
      excerpts.push(`${message.role === "assistant" ? "Agent" : "用户"}：${clipped}`);
    }
    return {
      id: SESSION_MENTION_PREFIX + id,
      sessionId: id,
      source: title,
      conversation: { title },
      text: [
        `引用会话：${JSON.stringify(title)}（会话 ID：${JSON.stringify(id)}）`,
        ...excerpts.reverse(),
      ].join("\n\n"),
    };
  });
}

export function sessionMentionSource(
  sourceId: string | undefined,
  readState: () => { sessions: Session[]; workspaces: Workspace[] },
): MentionSource {
  return {
    id: "existing-sessions",
    label: "会话",
    search: async (query, offset, limit) => {
      const { sessions, workspaces } = readState();
      const names = new Map(workspaces.map(({ id, name }) => [id, name]));
      return sessions
        .filter((session) => canReferenceSession(session, sourceId))
        .map((session) => {
          const project = names.get(session.workspaceId);
          return {
            id: SESSION_MENTION_PREFIX + session.id,
            name: sessionMentionName(session),
            kind: "session",
            description: project ? `引用会话 · ${project}` : "引用会话",
            keywords: [project, session.id].filter(Boolean).join(" "),
          };
        })
        .filter((candidate) => mentionMatches(candidate, query))
        .slice(offset, offset + limit);
    },
  };
}
