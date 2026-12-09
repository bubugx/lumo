import type { Session } from "./types";

export function matchConversation(query: string) {
  const term = query.toLowerCase();
  const overlap = term.includes(" ") ? term.length - 1 : 0;
  return (session: Session) => {
    if (session.archivedAt || session.scheduleId) return false;
    if (!term) return true;

    let tail = "";
    const matches = (part: string) => {
      const text = part.toLowerCase();
      if (text.includes(term)) return true;
      if (overlap && (tail + text.slice(0, overlap)).includes(term)) return true;
      if (overlap) tail = text.length >= overlap
        ? text.slice(-overlap)
        : (tail + text).slice(-overlap);
      return false;
    };

    if (matches(session.name) || matches(" ")) return true;
    let firstBlock = true;
    for (const message of session.messages) {
      for (const block of message.blocks) {
        // Preserve phrase matching across the single spaces used by search.
        if (!firstBlock && overlap && matches(" ")) return true;
        if (matches(block.text)) return true;
        firstBlock = false;
      }
    }
    return false;
  };
}
