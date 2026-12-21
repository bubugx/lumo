import { computerReference } from "./computer-identity";
import { mentionMatches, type MentionSource } from "./mention-suggestions";
import type { Session, Workspace } from "./types";

type ConversationTarget = Pick<
  Session,
  "id" | "mode" | "kind" | "archivedAt" | "scheduleId" | "deviceTask"
>;

export const SESSION_MENTION_PREFIX = "session:";
export const SESSION_DROP_EVENT = "lumo:session-drop";

export function canMentionSession(session: ConversationTarget, sourceId?: string) {
  return (
    session.id !== sourceId &&
    !computerReference(session.id) &&
    session.mode === "single" &&
    session.kind !== "lumo" &&
    !session.archivedAt &&
    !session.scheduleId &&
    !session.deviceTask
  );
}

export function sessionMentionName(session: Pick<Session, "name">) {
  return session.name.trim() || "未命名会话";
}

export function sessionMentionSource(
  sourceId: string,
  readState: () => { sessions: Session[]; workspaces: Workspace[] },
): MentionSource {
  return {
    id: "existing-sessions",
    label: "会话",
    search: async (query, offset, limit) => {
      const { sessions, workspaces } = readState();
      const names = new Map(workspaces.map(({ id, name }) => [id, name]));
      return sessions
        .filter((session) => canMentionSession(session, sourceId))
        .map((session) => {
          const project = names.get(session.workspaceId);
          return {
            id: SESSION_MENTION_PREFIX + session.id,
            name: sessionMentionName(session),
            kind: "session",
            description: project ? `派发到会话 · ${project}` : "派发到会话",
            keywords: [project, session.id].filter(Boolean).join(" "),
          };
        })
        .filter((candidate) => mentionMatches(candidate, query))
        .slice(offset, offset + limit);
    },
  };
}
