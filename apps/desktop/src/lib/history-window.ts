import type { Message } from "./types";
/** Bound initial rendering by both message count and payload size. Large tool
 * records can make a short conversation more costly than hundreds of messages. */
export function historyWindowStart(
  messages: readonly Pick<Message, "blocks">[],
  end = messages.length,
  budget = { messages: 16, characters: 192 * 1024 },
): number {
  let first = end,
    characters = 0;
  while (first > 0 && end - first < budget.messages) {
    const size = messages[first - 1].blocks.reduce(
      (sum, block) => sum + block.text.length,
      0,
    );
    if (end - first >= 2 && characters + size > budget.characters) break;
    characters += size;
    first--;
  }
  return first;
}
