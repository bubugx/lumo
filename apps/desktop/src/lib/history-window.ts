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
    const size = messages[first - 1].blocks.reduce((sum, block) => sum + block.text.length, 0);
    if (end - first >= 2 && characters + size > budget.characters) break;
    characters += size;
    first--;
  }
  return first;
}

export function historyOffsets(
  messages: readonly Pick<Message, "id" | "blocks">[],
  measured: ReadonlyMap<string, number>,
  width: number,
) {
  const offsets = new Float64Array(messages.length + 1);
  const charactersPerLine = Math.max(12, (width - 125) / 10);
  messages.forEach((message, index) => {
    const height =
      measured.get(message.id) ??
      message.blocks.reduce(
        (estimate, block) =>
          estimate +
          (block.type === "text"
            ? 22 * Math.max(1, Math.ceil(Math.min(block.text.length, 12000) / charactersPerLine))
            : 12),
        82,
      );
    offsets[index + 1] = offsets[index] + height;
  });
  return offsets;
}

export function historyIndexAt(offsets: Float64Array, position: number) {
  let first = 0;
  let last = offsets.length - 1;
  while (first < last) {
    const middle = (first + last) >>> 1;
    if (offsets[middle + 1] <= position) first = middle + 1;
    else last = middle;
  }
  return Math.min(first, offsets.length - 2);
}

export function historyViewportRange(offsets: Float64Array, top: number, height: number) {
  const visibleFirst = historyIndexAt(offsets, top);
  const visibleLast = historyIndexAt(offsets, top + height);
  // WebKit scrolls asynchronously. Prepare multiple screens before the
  // viewport reaches the edge, including when the wheel changes direction.
  const ahead = Math.max(4200, height * 5);
  return {
    first: Math.max(0, visibleFirst - 40, historyIndexAt(offsets, top - ahead)),
    end: Math.min(
      offsets.length - 1,
      visibleLast + 41,
      historyIndexAt(offsets, top + height + ahead) + 1,
    ),
  };
}
