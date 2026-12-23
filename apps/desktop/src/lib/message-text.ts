import { visibleAssistantText } from "@lumo/protocol/message-text";
import type { ConversationTextBlock } from "./conversation-source";
import { executionMessage } from "./execution";

export const truncatedMessageSuffix = /(?:…|\.\.\.)?\[(?:内容|消息)已截取\]\s*$/;

export function messageTextRevision(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}:${hash >>> 0}`;
}

export function canReadFullMessage(block: ConversationTextBlock) {
  return !!(
    block.truncated ||
    block.textSource ||
    (block.truncated === undefined && truncatedMessageSuffix.test(block.text))
  );
}

// Cursor model-routing notices are transport metadata, not assistant answers.
export function messageText(text: string) {
  return text.replace(/(?:^|\n|\s+>\s*)\s*>?\s*Auto routed to [^\r\n]+/gi, "").trimStart();
}

export function messageMarkdownText(text: string, assistant: boolean) {
  return (
    assistant ? messageText(visibleAssistantText(text)) : executionMessage(text)?.objective || text
  ).replace(/\s*<lumo-goal>(complete|blocked|continue)<\/lumo-goal>\s*$/, "");
}
