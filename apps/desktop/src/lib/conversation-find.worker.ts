import { conversationFindPattern, conversationFindText } from "./conversation-find-markdown";
import { parseMarkdown } from "./markdown-parser";
import { messageMarkdownText, truncatedMessageSuffix } from "./message-text";

export type FindBlock = {
  key: string;
  messageId: string;
  text: string;
  assistant: boolean;
  truncated?: boolean;
};
export type FindGroup = Pick<FindBlock, "key" | "messageId"> & { count: number };
export type FindBatch = { id: number; query: string; blocks: FindBlock[] };
export type FindBatchResult = { id: number; groups: FindGroup[]; incomplete: boolean };

const cache = new Map<string, string>();
let characters = 0;
const cacheLimit = 4 * 1024 * 1024;

self.onmessage = ({ data: { id, query, blocks } }: MessageEvent<FindBatch>) => {
  const groups: FindGroup[] = [];
  let incomplete = false;
  const pattern = conversationFindPattern(query);
  for (const block of blocks) {
    try {
      const source = block.truncated ? block.text.replace(truncatedMessageSuffix, "") : block.text;
      const key = (block.assistant ? "a" : "u") + source;
      let text = cache.get(key);
      if (text === undefined) {
        const markdown = messageMarkdownText(source, block.assistant);
        text = conversationFindText(parseMarkdown(markdown));
        const length = key.length + text.length;
        if (length <= cacheLimit) {
          while (characters + length > cacheLimit) {
            const oldest = cache.keys().next().value!;
            characters -= oldest.length + cache.get(oldest)!.length;
            cache.delete(oldest);
          }
          cache.set(key, text);
          characters += length;
        }
      }
      let count = 0;
      while (pattern.exec(text)) count++;
      if (count) groups.push({ key: block.key, messageId: block.messageId, count });
    } catch {
      incomplete = true;
    }
  }
  self.postMessage({ id, groups, incomplete } satisfies FindBatchResult);
};
