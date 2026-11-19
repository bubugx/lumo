import type { Session } from "./types";
import { executionStarted, sessionBusy } from "./sessions";

/** Navigation needs identity, activity and state, never streamed block content.
 * Retain previous references so background tokens don't invalidate the app tree. */
export function createNavigationSelector() {
  let previous: Session[] = [];
  return (state: { sessions: Session[] }) => {
    const byId = new Map(previous.map(s => [s.id, s]));
    const next = state.sessions.map(session => {
      const old = byId.get(session.id);
      return old && old.name === session.name && old.workspaceId === session.workspaceId &&
        old.mode === session.mode && old.status === session.status && old.agentId === session.agentId &&
        old.archivedAt === session.archivedAt && old.scheduleId === session.scheduleId &&
        old.pinnedAt === session.pinnedAt && old.created === session.created &&
        old.messages.at(-1)?.time === session.messages.at(-1)?.time &&
        sessionBusy(old) === sessionBusy(session) && executionStarted(old) === executionStarted(session)
        ? old : session;
    });
    if (next.length !== previous.length || next.some((s,i) => s !== previous[i])) previous = next;
    return previous;
  };
}
