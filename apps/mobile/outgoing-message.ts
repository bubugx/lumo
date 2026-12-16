import type { MobileAttachment, MobileSession } from "./connection-types";

export type OutgoingMessage = {
  deviceId: string;
  sessionId: string;
  id: string;
  text: string;
  attachments: MobileAttachment[];
  accepted: boolean;
  queued?: boolean;
  initialIds?: string[];
  afterId?: string;
};

export function isOnDesktop(turn: OutgoingMessage, session?: MobileSession) {
  if (!session) return false;
  const matches = (item: { id: string; text: string; attachments?: MobileAttachment[] }) => {
    if (item.id === turn.id) return true;
    // Older peers assign their own ID and truncate text in the snapshot.
    return (
      turn.initialIds !== undefined &&
      !turn.initialIds.includes(item.id) &&
      turn.text.trim().startsWith(item.text.trim()) &&
      (!!item.text.trim() || !!item.attachments?.length) &&
      (item.attachments?.length ?? 0) === turn.attachments.length &&
      turn.attachments.every((file) =>
        item.attachments?.some((attachment) => attachment.id === file.id),
      )
    );
  };
  return (
    session.messages.some((item) => item.role === "user" && matches(item)) ||
    !!session.queuedMessages?.some(matches)
  );
}

export function outgoingByAnchor(messages: MobileSession["messages"], turns: OutgoingMessage[]) {
  const ids = new Set(messages.map((message) => message.id));
  const rows = new Map<string, OutgoingMessage[]>();
  for (const turn of turns) {
    if (turn.queued) continue;
    const anchor = turn.afterId && ids.has(turn.afterId) ? turn.afterId : "";
    const items = rows.get(anchor) ?? [];
    items.push(turn);
    rows.set(anchor, items);
  }
  return rows;
}

export function shouldQueueOutgoing(
  session?: Pick<MobileSession, "busy" | "status" | "queueCount" | "mode" | "execution">,
) {
  return (
    !!session &&
    session.mode !== "team" &&
    session.execution?.status !== "active" &&
    (!!session.busy || ["thinking", "approval"].includes(session.status) || !!session.queueCount)
  );
}
