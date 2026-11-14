import type { Message, Session } from "./types";
import type {
  PreparedQueueTurn,
  QueueEntry,
  QueueSnapshot,
} from "./host-queue";

/** Resumes an interrupted migration by reading native truth before creating any
 * new run IDs. The local message is removed only by a committed host entry. */
export async function migrateLegacyQueue(options: {
  session: () => Session | undefined;
  refresh: () => Promise<QueueSnapshot>;
  hydrate: (snapshot: QueueSnapshot) => void;
  prepare: (message: Message) => Promise<PreparedQueueTurn>;
  schedule: (
    message: Message,
    spec: PreparedQueueTurn & { requireConfirmation: true },
  ) => Promise<QueueEntry>;
  apply: (entry: QueueEntry) => void;
}) {
  let session = options.session();
  if (
    !session ||
    session.mode !== "single" ||
    !session.queuedMessages?.some((m) => !m.hostQueued)
  )
    return;
  options.hydrate(await options.refresh());
  session = options.session();
  if (!session) return;
  for (const message of session.queuedMessages || []) {
    if (message.hostQueued) continue;
    const prepared = await options.prepare(message);
    const committed = await options.schedule(message, {
      ...prepared,
      requireConfirmation: true,
    });
    options.apply(committed);
  }
}
