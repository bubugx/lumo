import type { MobileAttachment, MobileSession } from "./connection-types";

export type OutgoingMessage = {
  deviceId: string;
  sessionId: string;
  id: string;
  text: string;
  attachments: MobileAttachment[];
  accepted: boolean;
  initialIds?: string[];
};

export function isOnDesktop(turn: OutgoingMessage, session?: MobileSession) {
  if (!session) return false;
  const matches = (item: { id: string; text: string; attachments?: MobileAttachment[] }) => {
    if (item.id === turn.id) return true;
    // Older peers assign their own ID and truncate text in the snapshot.
    return turn.initialIds !== undefined && !turn.initialIds.includes(item.id) &&
      turn.text.trim().startsWith(item.text.trim()) &&
      (!!item.text.trim() || !!item.attachments?.length) &&
      (item.attachments?.length ?? 0) === turn.attachments.length &&
      turn.attachments.every(file => item.attachments?.some(attachment => attachment.id === file.id));
  };
  return session.messages.some(item => item.role === "user" && matches(item)) ||
    !!session.queuedMessages?.some(matches);
}
