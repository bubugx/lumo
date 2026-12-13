import type { Snapshot } from "./remote-types";

/** Keep the desktop's transcript order, including replies inserted into earlier turns. */
export function mergeHistory(previous: Snapshot, incoming: Snapshot): Snapshot {
  const sessions = incoming.sessions.map((session) => {
    const old = previous.sessions.find((item) => item.id === session.id);
    if (
      !old ||
      (session.messageTotal !== undefined &&
        old.messageTotal !== undefined &&
        session.messageTotal < old.messageTotal)
    )
      return session;
    const latest = new Set(session.messages.map((message) => message.id));
    const boundary = old.messages.findIndex((message) => latest.has(message.id));
    const prefix = boundary < 0 ? old.messages : old.messages.slice(0, boundary);
    return { ...session, messages: [...prefix, ...session.messages] };
  });
  return { ...incoming, sessions };
}
