export const SNAPSHOT_BYTES = 384 * 1024;

type Message = {
  text: string;
  role?: string;
  approval?: unknown;
  blocks?: {
    id: string;
    text: string;
    truncated?: boolean;
    summary?: { label: string; detail: string };
  }[];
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
  const lastUserMessage = value.sessions
    .find((session) => session.id === selected)
    ?.messages.findLast((message) => message.role === "user");
  let blocks = candidates.flatMap((s) => s.messages).flatMap((m) => m.blocks || []);
  const refreshBlocks = () => {
    blocks = candidates.flatMap((s) => s.messages).flatMap((m) => m.blocks || []);
  };
  let truncated = false;
  const shorten = (item: { text: string }, minimum: number, suffix: string) => {
    const next = item.text.slice(0, Math.max(minimum, Math.floor(item.text.length / 2))) + suffix;
    // JSON escaping, non-ASCII UTF-8 and split surrogate pairs all count as
    // encoded JSON strings, rather than an estimate from character lengths.
    size += bytes(next) - bytes(item.text);
    item.text = next;
  };
  const shortenBlock = (block: NonNullable<Message["blocks"]>[number], minimum: number) => {
    shorten(block, minimum, "…[内容已截取]");
    if (block.truncated !== true) {
      size += block.truncated === false ? -1 : ',"truncated":true'.length;
      block.truncated = true;
    }
  };
  while (size > SNAPSHOT_BYTES) {
    // Tool output is expandable detail. Keep conversational turns accessible
    // before sacrificing the selected session's history to verbose tool blocks.
    const verbose = blocks.find((b) => b.text.length > 1000);
    if (verbose) {
      shortenBlock(verbose, 500);
      truncated = true;
      continue;
    }
    // Once we reach the latest user turn, trim its details rather than sending
    // a reply that appears to have no prompt. Keep the remaining history contiguous.
    const history = candidates.find(
      (s) => s.messages.length > 1 && s.messages[0] !== lastUserMessage,
    );
    if (history) {
      size -= bytes(history.messages.shift()) + 1; // Removed item and comma.
      refreshBlocks();
    } else {
      // A long-running turn can contain hundreds of short tool calls.
      // Their summaries also count toward the packet budget, not just output.
      const detail = blocks.find((b) => b.summary?.detail);
      if (detail?.summary) {
        size += bytes("") - bytes(detail.summary.detail);
        detail.summary.detail = "";
        truncated = true;
        continue;
      }
      const shortBlock = blocks.find((b) => b.text.length > 101);
      if (shortBlock) {
        shortenBlock(shortBlock, 40);
        truncated = true;
        continue;
      }
      const text = candidates.flatMap((s) => s.messages).find((m) => m.text.length > 201);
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
        const preview = candidates.find(
          (s) => s.id !== selected && (s.messages.length || s.queuedMessages?.length),
        );
        if (!preview) {
          // Preserve session IDs even when unusually verbose metadata fills the
          // packet. Catalog display strings do not need full diagnostic text.
          const field = candidates
            .flatMap((session) =>
              Object.entries(session).map(([key, value]) => ({ session, key, value })),
            )
            .find(
              ({ key, value }) => key !== "id" && typeof value === "string" && value.length > 500,
            );
          if (field) {
            const text = field.value as string,
              next = text.slice(0, 499) + "…";
            size += bytes(next) - bytes(text);
            (field.session as unknown as Record<string, unknown>)[field.key] = next;
          } else {
            // An unusually large irreducible turn still needs a contiguous tail.
            const remaining = candidates.find((session) => session.messages.length > 1);
            if (!remaining) break;
            size -= bytes(remaining.messages.shift()) + 1;
            refreshBlocks();
          }
          truncated = true;
          continue;
        }
        size -= bytes(preview.messages) - 2;
        preview.messages = [];
        refreshBlocks();
        if (preview.queuedMessages) {
          size -= bytes(preview.queuedMessages) - 2;
          preview.queuedMessages = [];
        }
      }
    }
    truncated = true;
  }
  return Object.assign(value, truncated ? { truncated: true } : {});
}
