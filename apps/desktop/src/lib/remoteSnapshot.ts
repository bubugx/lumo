export const SNAPSHOT_BYTES = 384 * 1024;

type Message = {
  text: string;
  approval?: unknown;
  blocks?: { id: string; text: string }[];
};
type Session = {
  id: string;
  messages: Message[];
  queuedMessages?: { text: string }[];
};

// Encryption adds base64 overhead. Leave room below the relay's 1 MiB frame limit.
export function limitSnapshot<T extends { sessions: Session[] }>(
  value: T,
  selected: string,
): T & { truncated?: boolean } {
  const encoder = new TextEncoder();
  const bytes = (item: unknown) => encoder.encode(JSON.stringify(item)).length;
  // Measure the entire document once. Re-serializing all tool output after
  // every small cut makes a large streamed snapshot quadratic and blocks UI.
  let size = bytes(value);
  const candidates = [
    ...value.sessions.filter((s) => s.id !== selected),
    ...value.sessions.filter((s) => s.id === selected),
  ];
  let truncated = false;
  const shorten = (item: { text: string }, minimum: number, suffix: string) => {
    const next =
      item.text.slice(0, Math.max(minimum, Math.floor(item.text.length / 2))) +
      suffix;
    // JSON escaping, non-ASCII UTF-8 and split surrogate pairs all count as
    // encoded JSON strings, rather than an estimate from character lengths.
    size += bytes(next) - bytes(item.text);
    item.text = next;
  };
  while (size > SNAPSHOT_BYTES) {
    // Tool output is expandable detail. Keep conversational turns accessible
    // before sacrificing the selected session's history to verbose tool blocks.
    const verbose = candidates.flatMap(s=>s.messages).flatMap(m=>m.blocks||[]).find(b=>b.text.length>1000);
    if(verbose){shorten(verbose,500,"…[内容已截取]");truncated=true;continue;}
    const history = candidates.find((s) => s.messages.length > 1);
    if (history) {
      size -= bytes(history.messages.shift()) + 1; // Removed item and comma.
    } else {
      const block = candidates
        .flatMap((s) => s.messages)
        .flatMap((m) => m.blocks || [])
        .find((b) => b.text.length > 1000);
      if (block) {
        shorten(block, 500, "…[内容已截取]");
        truncated = true;
        continue;
      }
      const text = candidates
        .flatMap((s) => s.messages)
        .find((m) => m.text.length > 201);
      if (text) shorten(text, 200, "…");
      else {
        const queued = candidates
          .flatMap((s) => s.queuedMessages || [])
          .find((m) => m.text.length > 201);
        if (queued) {
          shorten(queued, 200, "…");
          truncated = true;
          continue;
        }
        const index = value.sessions.findIndex((s) => s.id !== selected);
        if (index < 0) break;
        const removed = value.sessions[index];
        size -= bytes(removed) + (value.sessions.length > 1 ? 1 : 0);
        value.sessions.splice(index, 1);
        candidates.splice(candidates.indexOf(removed), 1);
      }
    }
    truncated = true;
  }
  return Object.assign(value, truncated ? { truncated: true } : {});
}
