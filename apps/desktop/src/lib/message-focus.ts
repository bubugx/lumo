import { create } from "zustand";

/** Transient navigation intent, retained until the conversation is mounted. */
export const useMessageFocus = create<{
  sessionId: string;
  messageId: string;
  revision: number;
}>(() => ({ sessionId: "", messageId: "", revision: 0 }));

export function revealHistoryMessage(sessionId: string, messageId: string) {
  useMessageFocus.setState((state) => ({
    sessionId,
    messageId,
    revision: state.revision + 1,
  }));
}
