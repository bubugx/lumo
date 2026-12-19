import type { MobileSession, Snapshot } from "./remote-types";

function olderVersion(previous?: string, incoming?: string) {
  const old = previous?.split(":"),
    next = incoming?.split(":");
  return !!(
    old?.length === 2 &&
    next?.length === 2 &&
    old[0] === next[0] &&
    Number.isSafeInteger(Number(old[1])) &&
    Number.isSafeInteger(Number(next[1])) &&
    Number(next[1]) < Number(old[1])
  );
}

/** Keep the desktop's transcript order, including replies inserted into earlier turns. */
export function mergeHistory(
  previous: Snapshot,
  incoming: Snapshot,
  replaceHistoryFor?: string,
): Snapshot {
  const previousById = new Map<string, MobileSession>();
  for (const session of previous.sessions)
    if (!previousById.has(session.id)) previousById.set(session.id, session);
  const sessions = incoming.sessions.map((session) => {
    const old = previousById.get(session.id);
    const view =
      session.messageView ||
      (incoming.selectedSessionId !== undefined && incoming.selectedSessionId !== session.id
        ? "preview"
        : "full");
    const received: MobileSession = {
      ...session,
      messageView: view,
      historyVersion: view === "full" ? session.historyVersion || session.detailVersion : undefined,
    };
    if (old && olderVersion(old.detailVersion, session.detailVersion)) return old;
    if (session.id === replaceHistoryFor) return received;
    if (
      !old ||
      (session.messageTotal !== undefined &&
        old.messageTotal !== undefined &&
        session.messageTotal < old.messageTotal)
    )
      return received;
    if (
      view === "full" &&
      session.messageTotal !== undefined &&
      session.messages.length >= session.messageTotal
    )
      return received;
    if (view === "preview" && old.messageView === "full") {
      const unchanged = old.detailVersion === session.detailVersion;
      return {
        ...received,
        messageView: "full" as const,
        historyVersion: old.historyVersion || old.detailVersion,
        messages: old.messages,
        ...(unchanged
          ? {
              queuedMessages: old.queuedMessages,
              pendingApprovals: old.pendingApprovals,
              teamRun: old.teamRun,
            }
          : {}),
      };
    }
    const latest = new Set(session.messages.map((message) => message.id));
    const boundary = old.messages.findIndex((message) => latest.has(message.id));
    const prefix = boundary < 0 ? old.messages : old.messages.slice(0, boundary);
    return { ...received, messages: [...prefix, ...session.messages] };
  });
  return { ...incoming, sessions };
}

/** Each paired channel owns a bounded cache; active reading is never evicted. */
export class HistoryCache {
  private recent = new Map<string, number>();
  private sequence = 0;
  private sizes = new WeakMap<MobileSession["messages"], number>();
  constructor(
    private maxInactive = 12,
    private maxBytes = 8 * 1024 * 1024,
  ) {}
  clear() {
    this.recent.clear();
  }
  merge(previous: Snapshot, incoming: Snapshot, replaceHistoryFor?: string) {
    const result = mergeHistory(previous, incoming, replaceHistoryFor);
    const incomingById = new Map<string, MobileSession>();
    for (const session of incoming.sessions)
      if (!incomingById.has(session.id)) incomingById.set(session.id, session);
    for (const id of this.recent.keys()) if (!incomingById.has(id)) this.recent.delete(id);
    if (incoming.selectedSessionId) this.recent.set(incoming.selectedSessionId, ++this.sequence);
    const inactive = result.sessions
      .filter((session) => session.id !== incoming.selectedSessionId)
      .sort((a, b) => (this.recent.get(b.id) || 0) - (this.recent.get(a.id) || 0));
    let bytes = 0,
      count = 0;
    const evicted = new Set<string>();
    for (const session of inactive) {
      if (session.messageView !== "full") continue;
      let size = this.sizes.get(session.messages);
      if (size === undefined) {
        size = session.messages.reduce(
          (sum, message) =>
            sum +
            2 *
              (message.text.length +
                (message.blocks || []).reduce((total, block) => total + block.text.length, 0)),
          0,
        );
        this.sizes.set(session.messages, size);
      }
      if (++count > this.maxInactive || bytes + size > this.maxBytes) evicted.add(session.id);
      else bytes += size;
    }
    if (!evicted.size) return result;
    return {
      ...result,
      sessions: result.sessions.map((session) => {
        if (!evicted.has(session.id)) return session;
        const preview = incomingById.get(session.id)!;
        return {
          ...preview,
          messageView: "preview" as const,
          historyVersion: undefined,
          messages: preview.messages.slice(-3).map((message) => ({
            ...message,
            text: message.text.slice(0, 4000),
            blocks: message.blocks
              ?.filter((block) => block.type === "text")
              .map((block) => ({
                ...block,
                text: block.text.slice(0, 16000),
              })),
          })),
        };
      }),
    };
  }
}
