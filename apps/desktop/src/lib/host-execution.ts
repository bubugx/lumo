import type { Message, Session, Status, TaskExecution } from "./types";
import type { StoredHostEvent } from "./host-stream";
import { reconcileCompletedExecution } from "./execution";
export type ExecutionView = {
  id: string;
  sessionId: string;
  revision: number;
  /** Durable workflow state; absent on older hosts, never infer from null. */
  lifecycle?: "active" | "paused" | "blocked" | "error" | "complete" | "cleared";
  execution: TaskExecution | null;
  status: Status;
};

/** Execution authority lives in SQLite, independently of a possibly stale UI
 * snapshot. This projection does not start CLI processes or schedule timers. */
export function projectExecution(
  sessions: Session[],
  event: Pick<StoredHostEvent, "kind" | "sessionId" | "data">,
): Session[] {
  return sessions.map((session) => {
    if (session.id !== event.sessionId) return session;
    if (event.kind === "execution.state") {
      const view = event.data as unknown as ExecutionView;
      // Completed historical workflows cannot clear a newer workflow.
      if (!view.execution && session.execution?.id !== view.id) return session;
      return reconcileCompletedExecution({
        ...session,
        execution: view.execution || undefined,
        status: session.messages.some(
          (message) =>
            !message.segmentClosed && ["thinking", "approval"].includes(message.status || ""),
        )
          ? session.status
          : view.status,
      });
    }
    if (event.kind === "execution.turn" || event.kind === "execution.guidance") {
      const message = event.data.message as Message;
      if (
        !message?.id ||
        session.messages.some(
          (old) => old.id === message.id || (message.runId && old.runId === message.runId),
        )
      )
        return session;
      return {
        ...session,
        messages: [...session.messages, message],
        status: event.kind === "execution.turn" ? "thinking" : session.status,
      };
    }
    if (event.kind === "execution.files") {
      let last = -1;
      for (let i = session.messages.length - 1; i >= 0; i--)
        if (session.messages[i].runId === event.data.runId && !session.messages[i].segmentClosed) {
          last = i;
          break;
        }
      if (last < 0) return session;
      return {
        ...session,
        messages: session.messages.map((message, index) =>
          index === last
            ? {
                ...message,
                fileChanges: event.data.files as Message["fileChanges"],
              }
            : message,
        ),
      };
    }
    return session;
  });
}
