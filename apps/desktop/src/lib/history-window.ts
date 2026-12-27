import { coldEstimate } from "./snapshot-pages";
import type { Message } from "./types";

/** Bound initial rendering by both message count and payload size. Large tool
 * records can make a short conversation more costly than hundreds of messages. */
export function historyWindowStart(
  messages: readonly Pick<Message, "blocks">[],
  end = messages.length,
  budget = { messages: 16, characters: 96 * 1024 },
): number {
  let first = end,
    characters = 0;
  while (first > 0 && end - first < budget.messages) {
    const message = messages[first - 1];
    const size =
      coldEstimate(message)?.characters ??
      message.blocks.reduce((sum, block) => sum + block.text.length, 0);
    if (end - first >= 2 && characters + size > budget.characters) break;
    characters += size;
    first--;
  }
  return first;
}

const estimatedHeights = new WeakMap<object, { charactersPerLine: number; height: number }>();

function estimateHeight(message: Pick<Message, "blocks">, charactersPerLine: number) {
  // Read immutable UTF-16 lengths for unopened pages, then use the blocks
  // themselves once available. Neither key keeps its history alive.
  const blocks = coldEstimate(message)?.lengths ?? message.blocks;
  const cached = estimatedHeights.get(blocks);
  if (cached?.charactersPerLine === charactersPerLine) return cached.height;
  let height = 82;
  let inTrace = false;
  for (const block of blocks) {
    const length =
      typeof block === "number" ? block : block.type === "text" ? block.text.length : -1;
    // Consecutive process blocks are rendered as one collapsed trace.
    if (length < 0) {
      if (!inTrace) height += 41;
    } else {
      height += 22 * Math.max(1, Math.ceil(Math.min(length, 12000) / charactersPerLine));
    }
    inTrace = length < 0;
  }
  estimatedHeights.set(blocks, { charactersPerLine, height });
  return height;
}

export function historyOffsets(
  messages: readonly Pick<Message, "id" | "blocks">[],
  measured: ReadonlyMap<string, number>,
  width: number,
) {
  const offsets = new Float64Array(messages.length + 1);
  const charactersPerLine = Math.max(12, (width - 125) / 10);
  messages.forEach((message, index) => {
    offsets[index + 1] =
      offsets[index] + (measured.get(message.id) ?? estimateHeight(message, charactersPerLine));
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

export function historyViewportRange(
  offsets: Float64Array,
  top: number,
  height: number,
  cover = false,
  messages?: readonly Pick<Message, "blocks">[],
) {
  const visibleFirst = historyIndexAt(offsets, top);
  const visibleLast = historyIndexAt(offsets, top + height);
  // WebKit scrolls asynchronously. Prepare multiple screens before the
  // viewport reaches the edge, including when the wheel changes direction.
  const ahead = Math.max(4200, height * 5);
  // Cover a screen of ordinary rows when an estimate may be too tall.
  const minimum = cover ? Math.min(24, Math.ceil(height / 80)) : 0;
  const range = {
    first: Math.max(
      0,
      visibleFirst - 40,
      Math.min(visibleFirst - minimum, historyIndexAt(offsets, top - ahead)),
    ),
    end: Math.min(
      offsets.length - 1,
      visibleLast + 41,
      Math.max(visibleLast + 1 + minimum, historyIndexAt(offsets, top + height + ahead) + 1),
    ),
  };
  if (!messages) return range;

  const blockCount = (index: number) =>
    coldEstimate(messages[index])?.lengths.length ?? messages[index].blocks.length;
  // Always mount the viewport and at least one extra screen of runway. A
  // distant buffer of dense tool traces can otherwise dominate the swap.
  let first = Math.max(
    range.first,
    Math.min(visibleFirst - minimum, historyIndexAt(offsets, top - height)),
  );
  let end = Math.min(
    range.end,
    Math.max(visibleLast + 1 + minimum, historyIndexAt(offsets, top + height * 2) + 1),
  );
  let blocks = 0;
  for (; first > range.first && blocks < 2048; first--) blocks += blockCount(first - 1);
  blocks = 0;
  for (; end < range.end && blocks < 2048; end++) blocks += blockCount(end);
  return { first, end };
}
