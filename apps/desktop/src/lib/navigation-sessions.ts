import type { Session } from "./types";
import { executionStarted, sessionActivity, sessionBusy, sessionResult } from "./sessions";
import { taskExecutionRoleId } from "./role-mode";
import type { SessionResult } from "@lumo/protocol/remote-types";
import { shallow } from "zustand/shallow";

export type NavigationSession = Pick<
  Session,
  | "id"
  | "kind"
  | "name"
  | "workspaceId"
  | "mode"
  | "fixedRoleId"
  | "archivedAt"
  | "scheduleId"
  | "pinnedAt"
  | "created"
> & {
  activity: number;
  completedAt?: number;
  busy: boolean;
  approval: boolean;
  started: boolean;
  computerName?: string;
  result?: SessionResult;
  taskRoleId?: string;
};

/** Navigation needs identity, activity and state, never streamed block content.
 * Store only metadata so the sidebar cannot retain obsolete transcript snapshots. */
export function createNavigationSelector() {
  let previousInput: Session[] | undefined;
  let previous: NavigationSession[] = [];
  let byId = new Map<string, NavigationSession>();
  const projections = new WeakMap<Session, NavigationSession>();
  return (state: { sessions: Session[] }) => {
    if (state.sessions === previousInput) return previous;
    previousInput = state.sessions;
    const next = state.sessions.flatMap((session) => {
      if (session.skydive) return [];
      const cached = projections.get(session);
      if (cached) return cached;
      const old = byId.get(session.id);
      const busy = sessionBusy(session);
      const projection: NavigationSession = {
        id: session.id,
        kind: session.kind,
        name: session.name,
        workspaceId: session.workspaceId,
        mode: session.mode,
        fixedRoleId: session.fixedRoleId,
        taskRoleId: taskExecutionRoleId(session),
        archivedAt: session.archivedAt,
        scheduleId: session.scheduleId,
        pinnedAt: session.pinnedAt,
        created: session.created,
        ...sessionActivity(session, session.messages, busy),
        busy,
        started: executionStarted(session),
        result: sessionResult(session),
        approval:
          session.status === "approval" ||
          session.messages.some((message) => message.status === "approval" && message.approval),
      };
      if (old?.result && shallow(old.result, projection.result)) projection.result = old.result;
      const retained = old && shallow(old, projection) ? old : projection;
      projections.set(session, retained);
      return retained;
    });
    if (
      next.length !== previous.length ||
      next.some((session, index) => session !== previous[index])
    ) {
      previous = next;
      byId = new Map(next.map((session) => [session.id, session]));
    }
    return previous;
  };
}
