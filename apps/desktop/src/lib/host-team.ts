import { recordTeamFrames } from "./team-events";
import type { Message, Session, Status, TaskExecution, TeamRun } from "./types";
import type { StoredHostEvent } from "./host-stream";
import { projectExecution } from "./host-execution";
import { insertTurnReply } from "./sessions";

export type TeamView = {
  id: string;
  sessionId: string;
  revision: number;
  teamRun: TeamRun | null;
  execution: TaskExecution | null;
  status: Status;
};
type Event = Pick<StoredHostEvent, "kind" | "sessionId" | "data"> &
  Partial<Pick<StoredHostEvent, "sequence" | "at">>;

function applyTeamState(session: Session, view: TeamView, event?: Event): Session {
  return {
    ...session,
    teamVersions: { ...session.teamVersions, [view.id]: view.revision },
    teamStateSequence: event?.sequence ?? session.teamStateSequence,
    roleIds: view.teamRun?.memberIds || session.roleIds,
    teamRun: view.teamRun
      ? {
          ...view.teamRun,
          timeline: recordTeamFrames(session.teamRun, view.teamRun, event?.at || Date.now()),
        }
      : undefined,
    ...(session.mode === "team"
      ? {
          execution:
            view.execution || (session.execution?.hostManaged ? undefined : session.execution),
          status:
            view.status === "thinking" && session.messages.some((m) => m.status === "approval")
              ? "approval"
              : view.status,
        }
      : {}),
  };
}

/** Host snapshots are ordered by creation. Restore a missing failed workflow only
 * when the saved turn still contains its originating request and failed attempt. */
export function hydrateTeamViews(sessions: Session[], views: TeamView[]): Session[] {
  const latest = new Map(views.map((view) => [view.sessionId, view]));
  return sessions.map((session) => {
    const view = latest.get(session.id);
    if (!view) return session;
    const run = view.teamRun;
    if (
      !session.teamRun &&
      session.mode === "team" &&
      session.status === "error" &&
      session.teamVersions?.[view.id] === view.revision &&
      run?.id === view.id &&
      run.hostManaged &&
      run.status === "error" &&
      session.messages.findLast((message) => message.role === "assistant")?.teamRunId === run.id &&
      session.messages.some(
        (message) => message.role === "user" && message.id === run.userMessageId,
      ) &&
      run.tasks.some(
        (task) =>
          task.status === "error" &&
          session.messages.some(
            (message) =>
              message.role === "assistant" &&
              message.id === task.messageId &&
              message.teamRunId === run.id &&
              message.teamTaskId === task.id,
          ),
      )
    ) {
      return applyTeamState(session, view);
    }
    return projectTeam([session], {
      kind: "team.state",
      sessionId: view.sessionId,
      data: view as unknown as Record<string, unknown>,
    })[0];
  });
}

export function replaceFailedTeamReply(messages: Message[], reply: Message): Message[] | undefined {
  const previous = messages.find((message) => message.id === reply.id);
  if (
    previous?.role !== "assistant" ||
    previous.teamTaskId !== reply.teamTaskId ||
    previous.runId === reply.runId
  )
    return;
  const sameRun = (message: Message) =>
    message === previous || (!!previous.runId && message.runId === previous.runId);
  const failed = messages.findLast(sameRun);
  if (failed?.status !== "error") return;
  // A user follow-up may have split this attempt. Keep the failed segment's
  // position and clear the old attempt's output.
  return messages.flatMap((message) => {
    if (message === failed) return [reply];
    return sameRun(message) ? [] : [message];
  });
}

/** Only a projection: never dispatches a member, including during replay. */
export function projectTeam(sessions: Session[], event: Event): Session[] {
  if (event.kind === "team.files")
    return projectExecution(sessions, { ...event, kind: "execution.files" });
  return sessions.map((s) => {
    if (s.id !== event.sessionId) return s;
    if (event.kind === "team.state") {
      const view = event.data as unknown as TeamView;
      if (!view.id || view.revision <= (s.teamVersions?.[view.id] ?? -1)) return s;
      if (s.mode === "single" && s.teamRun?.id !== view.id) return s;
      // Snapshots/live delivery overlap; an old workflow cannot replace a
      // newer one merely because its own revision is numerically larger.
      if (event.sequence !== undefined && event.sequence < (s.teamStateSequence ?? -1)) return s;
      if (
        event.sequence === undefined &&
        s.teamRun &&
        s.teamRun.id !== view.id &&
        s.teamVersions?.[view.id] !== undefined
      )
        return s;
      return applyTeamState(s, view, event);
    }
    if (event.kind === "team.turn" || event.kind === "team.guidance") {
      const message = event.data.message as Message;
      if (!message?.id || s.messages.some((m) => message.runId && m.runId === message.runId))
        return s;
      const previous = s.messages.find((m) => m.id === message.id);
      const replacement =
        event.kind === "team.turn" && message.retryOf && previous?.teamRunId === message.teamRunId
          ? replaceFailedTeamReply(s.messages, message)
          : undefined;
      if (previous && !replacement) return s;
      return {
        ...s,
        messages:
          replacement ??
          (event.kind === "team.turn" && s.teamRun && s.teamRun.id === message.teamRunId
            ? insertTurnReply(s.messages, s.teamRun.userMessageId, message)
            : [...s.messages, message]),
        status: s.mode === "team" && event.kind === "team.turn" ? "thinking" : s.status,
      };
    }
    if (event.kind === "team.finished") {
      const status = event.data.status as Status;
      const error = event.data.error;
      return {
        ...s,
        messages: s.messages.map((m) =>
          m.runId === event.data.runId && !m.segmentClosed
            ? {
                ...m,
                status,
                sendError: status === "error" && typeof error === "string" ? error : m.sendError,
                approval: undefined,
                finishedAt: m.finishedAt || event.at || Date.now(),
                ...(m.teamExecutionSite && event.at !== undefined
                  ? {
                      teamExecutionSite: {
                        ...m.teamExecutionSite,
                        verification: {
                          status: event.data.notStarted ? "not-started" : status,
                          at: event.at,
                          source: "run",
                        },
                      },
                    }
                  : {}),
              }
            : m,
        ),
      };
    }
    return s;
  });
}
