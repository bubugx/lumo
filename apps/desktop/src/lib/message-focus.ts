import { create } from "zustand";

type MessageFocusTarget = "message" | "queue" | { approvalId: string };

/** Transient navigation intent, retained until the conversation is mounted. */
export const useMessageFocus = create<{
  sessionId: string;
  messageId: string;
  target?: MessageFocusTarget;
  revision: number;
}>(() => ({ sessionId: "", messageId: "", revision: 0 }));

export function revealHistoryMessage(
  sessionId: string,
  messageId: string,
  target?: MessageFocusTarget,
) {
  useMessageFocus.setState((state) => ({
    sessionId,
    messageId,
    target,
    revision: state.revision + 1,
  }));
}
