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
      return {
        ...s,
        teamVersions: { ...s.teamVersions, [view.id]: view.revision },
        teamStateSequence: event.sequence ?? s.teamStateSequence,
        roleIds: view.teamRun?.memberIds || s.roleIds,
        teamRun: view.teamRun
          ? {
              ...view.teamRun,
              timeline: recordTeamFrames(s.teamRun, view.teamRun, event.at || Date.now()),
            }
          : undefined,
        ...(s.mode === "team"
          ? {
              execution: view.execution || (s.execution?.hostManaged ? undefined : s.execution),
              status:
                view.status === "thinking" && s.messages.some((m) => m.status === "approval")
                  ? "approval"
                  : view.status,
            }
          : {}),
      };
    }
    if (event.kind === "team.turn" || event.kind === "team.guidance") {
      const message = event.data.message as Message;
      if (
        !message?.id ||
        s.messages.some((m) => m.id === message.id || (message.runId && m.runId === message.runId))
      )
        return s;
      return {
        ...s,
        messages:
          event.kind === "team.turn" && s.teamRun && s.teamRun.id === message.teamRunId
            ? insertTurnReply(s.messages, s.teamRun.userMessageId, message)
            : [...s.messages, message],
        status: s.mode === "team" && event.kind === "team.turn" ? "thinking" : s.status,
      };
    }
    if (event.kind === "team.finished") {
      const status = event.data.status as Status;
      return {
        ...s,
        messages: s.messages.map((m) =>
          m.runId === event.data.runId && !m.segmentClosed
            ? {
                ...m,
                status,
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
