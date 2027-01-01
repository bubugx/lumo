import { readSearchBlocks } from "./snapshot-pages";
import type { Session } from "./types";

export async function searchConversations(
  sessions: readonly Session[],
  query: string,
  signal?: AbortSignal,
) {
  const term = query.toLowerCase();
  const overlap = term.includes(" ") ? term.length - 1 : 0;
  const ids: string[] = [];
  let deadline = performance.now() + 5;
  const pause = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    deadline = performance.now() + 5;
  };
  for (const session of sessions) {
    if (performance.now() >= deadline) await pause();
    if (signal?.aborted) return [];
    if (session.archivedAt || session.scheduleId || session.skydive) continue;

    let tail = "";
    const matches = (part: string) => {
      const text = part.toLowerCase();
      if (text.includes(term)) return true;
      if (overlap && (tail + text.slice(0, overlap)).includes(term)) return true;
      if (overlap)
        tail = text.length >= overlap ? text.slice(-overlap) : (tail + text).slice(-overlap);
      return false;
    };

    if (!term || matches(session.name) || matches(" ")) {
      ids.push(session.id);
      continue;
    }
    let firstBlock = true;
    // One long conversation can span many frames. Keep only the phrase tail
    // across yields and leave unopened messages compressed after searching.
    messages: for (const message of session.messages) {
      if (performance.now() >= deadline) await pause();
      if (signal?.aborted) return [];
      if (message.removedFromConversation) continue;
      for (const block of readSearchBlocks(message)) {
        // Preserve phrase matching across the single spaces used by search.
        if ((!firstBlock && overlap && matches(" ")) || matches(block.text)) {
          ids.push(session.id);
          break messages;
        }
        firstBlock = false;
      }
    }
  }
  return ids;
}
