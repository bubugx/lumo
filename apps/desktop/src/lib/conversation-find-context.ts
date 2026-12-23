import { createContext, type RefObject } from "react";

export const conversationFindEvent = "lumo:conversation-find";

export function openConversationFind() {
  return !window.dispatchEvent(new Event(conversationFindEvent, { cancelable: true }));
}

export function findBlockKey(messageId: string, blockId?: string) {
  return JSON.stringify([messageId, blockId]);
}

export const ConversationFindSlot = createContext<RefObject<HTMLDivElement | null> | null>(null);

export const ConversationFindContext = createContext<{
  query: string;
  blocks: ReadonlyMap<string, unknown>;
  active?: { key: string; occurrence: number };
} | null>(null);
