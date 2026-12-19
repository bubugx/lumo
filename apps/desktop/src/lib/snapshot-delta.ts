import { pendingBlocks } from "./snapshot-pages";
import type { Message, Snapshot } from "./types";

type Position = {
  sessionIndex: number;
  messageIndex: number;
  sessionId: string;
  messageId: string;
};
type Blocks = Message["blocks"];
type BlockIndex = {
  settled: WeakMap<Blocks, Position>;
  streaming: WeakMap<Blocks[number], Position & { blocks: Blocks }>;
};
type Base = { generation: string; revision: number; index: BlockIndex };
export type SnapshotReceipt = { generation: string | null; postCommitError?: string } | null;

// Matches PAGE_BLOCKS in workspace_history.rs. Leave both final pages out:
// neither needs to be full and an inline message has no history reference.
const pageBlocks = 64;
function commonPages(blocks: Blocks, previous: Blocks) {
  const limit = Math.min(blocks.length, previous.length) - 1;
  let n = 0;
  while (n < limit && blocks[n] && blocks[n] === previous[n]) n++;
  return Math.floor(n / pageBlocks);
}

// Only settled, immutable block arrays are reusable in full. Streaming updates
// copy the array and replace edited blocks, so verify each shared block by identity.
function prepare(snapshot: Snapshot, base?: Base) {
  const index: BlockIndex = { settled: new WeakMap(), streaming: new WeakMap() };
  const reuse: [number, number, number, number][] = [];
  const prefixes: [number, number, number, number, number][] = [];
  const sessions = snapshot.sessions.map((session, sessionIndex) => {
    if (!session?.id || typeof session.id !== "string" || !Array.isArray(session.messages))
      return session;
    let changed = false;
    const messages = session.messages.map((message, messageIndex) => {
      if (!message?.id || typeof message.id !== "string") return message;
      const position = { sessionIndex, messageIndex, sessionId: session.id, messageId: message.id };
      const deferred = pendingBlocks(message);
      const blocks = deferred ?? message.blocks;
      if (!deferred && (!Array.isArray(blocks) || !blocks.length)) return message;
      if (message.status === "thinking" || message.status === "approval") {
        if (blocks.length <= pageBlocks || !blocks[0] || typeof blocks[0] !== "object")
          return message;
        const previous = base?.index.streaming.get(blocks[0]);
        index.streaming.set(blocks[0], { ...position, blocks });
        if (previous?.sessionId !== session.id || previous.messageId !== message.id) return message;
        const pages = commonPages(blocks, previous.blocks);
        if (!pages) return message;
        prefixes.push([
          sessionIndex,
          messageIndex,
          previous.sessionIndex,
          previous.messageIndex,
          pages,
        ]);
        changed = true;
        return { ...message, blocks: blocks.slice(pages * pageBlocks) };
      }
      const previous = base?.index.settled.get(blocks);
      index.settled.set(blocks, position);
      if (previous?.sessionId !== session.id || previous.messageId !== message.id) return message;
      reuse.push([sessionIndex, messageIndex, previous.sessionIndex, previous.messageIndex]);
      changed = true;
      // Object rest destructuring would invoke the getter on a cold message.
      return Object.fromEntries(
        Object.keys(message)
          .filter((key) => key !== "blocks")
          .map((key) => [key, message[key as keyof Message]]),
      );
    });
    return changed ? { ...session, messages } : session;
  });
  // An empty reuse list still guards a replacement against concurrent writes.
  const payload = base
    ? {
        ...snapshot,
        sessions,
        _historyDelta: {
          base: base.generation,
          reuse,
          ...(prefixes.length ? { prefixes } : {}),
        },
      }
    : snapshot;
  return { payload, index };
}

export function createSnapshotTransfer(send: (snapshot: unknown) => Promise<SnapshotReceipt>) {
  let base: Base | undefined;
  let pending = Promise.resolve();

  // A reload observes all preceding writes before the next save starts.
  function ordered<T>(action: () => Promise<T>) {
    const job = pending.then(action);
    pending = job.then(
      () => {},
      () => {},
    );
    return job;
  }

  async function write(snapshot: unknown) {
    const current = snapshot as Snapshot | undefined;
    // A new host session revision has already rebased the native projection.
    // A change to the event cursor alone does not establish a new base.
    const revision = current?.hostSessionRevision ?? 0;
    const next =
      current?.version === 1 && Array.isArray(current.sessions)
        ? prepare(current, base && revision > base.revision ? undefined : base)
        : undefined;
    // On conflict, preserve the last acknowledged generation. Retrying without
    // it could overwrite a newer state that shares the same event cursor.
    const receipt = await send(next?.payload ?? snapshot);
    const generation = receipt?.generation;
    base =
      next && typeof generation === "string" && generation.trim()
        ? { generation, revision, index: next.index }
        : undefined;
    if (receipt?.postCommitError !== undefined) throw Error(receipt.postCommitError);
  }

  return {
    load<T>(read: () => Promise<T>) {
      return ordered(async () => {
        base = undefined;
        const value = await read();
        const snapshot = value as (Snapshot & { _historyBase?: unknown }) | null;
        if (snapshot?.version === 1 && "_historyBase" in snapshot) {
          const generation = snapshot._historyBase;
          delete snapshot._historyBase;
          if (
            typeof generation === "string" &&
            /^[0-9a-f]{64}$/.test(generation) &&
            Array.isArray(snapshot.sessions)
          ) {
            base = {
              generation,
              revision: snapshot.hostSessionRevision ?? 0,
              index: prepare(snapshot).index,
            };
          }
        }
        return value;
      });
    },
    save(snapshot: unknown) {
      return ordered(() => write(snapshot));
    },
  };
}
