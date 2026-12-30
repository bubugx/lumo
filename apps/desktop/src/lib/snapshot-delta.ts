import { pendingBlocks } from "./snapshot-pages";
import type { Message, Snapshot } from "./types";

type Position = {
  messageIndex: number;
  messageId: string;
};
type Blocks = Message["blocks"];
type SessionHistory = {
  sessionIndex: number;
  messageCount: number;
  positions: WeakMap<Message, { messageIndex: number; blocks: Blocks }>;
  settled: WeakMap<Blocks, Position>;
  streaming: WeakMap<Blocks[number], Position & { blocks: Blocks }>;
};
type Base = {
  generation: string;
  index: Map<string, SessionHistory>;
};
export type SnapshotReceipt = { generation: string | null; postCommitError?: string } | null;
export class SnapshotCommittedError extends Error {}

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
  const index = new Map<string, SessionHistory>();
  const histories: [number, number][] = [];
  const reuse: [number, number, number, number][] = [];
  const prefixes: [number, number, number, number, number][] = [];
  const sessions = snapshot.sessions.map((session, sessionIndex) => {
    if (!session?.id || typeof session.id !== "string" || !Array.isArray(session.messages))
      return session;
    const previous = base?.index.get(session.id);
    // Keep message state out of a settings save when the renderer still has
    // the same immutable rows as the acknowledged workspace generation.
    if (
      previous &&
      !index.has(session.id) &&
      session.messages.length > 0 &&
      session.messages.length === previous.messageCount &&
      session.messages.findIndex((message, i) => {
        const row = previous.positions.get(message);
        return row?.messageIndex !== i || row.blocks !== (pendingBlocks(message) ?? message.blocks);
      }) === -1
    ) {
      histories.push([sessionIndex, previous.sessionIndex]);
      index.set(session.id, { ...previous, sessionIndex });
      return { ...session, messages: [] };
    }
    const history: SessionHistory = {
      sessionIndex,
      messageCount: session.messages.length,
      positions: new WeakMap(),
      settled: new WeakMap(),
      streaming: new WeakMap(),
    };
    index.set(session.id, history);
    let changed = false;
    const messages = session.messages.map((message, messageIndex) => {
      if (!message || typeof message !== "object") return message;
      const deferred = pendingBlocks(message);
      const blocks = deferred ?? message.blocks;
      history.positions.set(message, { messageIndex, blocks });
      if (!message.id || typeof message.id !== "string") return message;
      const position = { messageIndex, messageId: message.id };
      if (!deferred && (!Array.isArray(blocks) || !blocks.length)) return message;
      if (message.status === "thinking" || message.status === "approval") {
        if (blocks.length <= pageBlocks || !blocks[0] || typeof blocks[0] !== "object")
          return message;
        const streamed = previous?.streaming.get(blocks[0]);
        history.streaming.set(blocks[0], { ...position, blocks });
        if (!previous || streamed?.messageId !== message.id) return message;
        const pages = commonPages(blocks, streamed.blocks);
        if (!pages) return message;
        prefixes.push([
          sessionIndex,
          messageIndex,
          previous.sessionIndex,
          streamed.messageIndex,
          pages,
        ]);
        changed = true;
        return { ...message, blocks: blocks.slice(pages * pageBlocks) };
      }
      const settled = previous?.settled.get(blocks);
      history.settled.set(blocks, position);
      if (!previous || settled?.messageId !== message.id) return message;
      reuse.push([sessionIndex, messageIndex, previous.sessionIndex, settled.messageIndex]);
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
          ...(histories.length ? { histories } : {}),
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
    const next =
      current?.version === 1 && Array.isArray(current.sessions)
        ? prepare(current, base)
        : undefined;
    // On conflict, preserve the last acknowledged generation. Retrying without
    // it could overwrite a newer state that shares the same event cursor.
    const receipt = await send(next?.payload ?? snapshot);
    const generation = receipt?.generation;
    if (next && typeof generation === "string" && generation.trim()) {
      base = { generation, index: generation.startsWith("raw:") ? new Map() : next.index };
    } else if (next && base) {
      // An unconfirmed receipt cannot authorize either history reuse or an unguarded overwrite.
      base = { generation: base.generation, index: new Map() };
      throw Error("会话保存回执未返回有效版本，请重新载入后重试");
    }
    if (receipt?.postCommitError !== undefined)
      throw new SnapshotCommittedError(receipt.postCommitError);
  }

  return {
    load<T>(read: () => Promise<T>, reconcile?: (snapshot: T) => void) {
      return ordered(async () => {
        const value = await read();
        let loaded: Base | undefined =
          value === null ? { generation: "missing", index: new Map() } : undefined;
        const snapshot = value as (Snapshot & { _historyBase?: unknown }) | null;
        if (snapshot?.version === 1 && "_historyBase" in snapshot) {
          const generation = snapshot._historyBase;
          delete snapshot._historyBase;
          if (
            typeof generation === "string" &&
            /^(?:raw:)?[0-9a-f]{64}$/.test(generation) &&
            Array.isArray(snapshot.sessions)
          ) {
            loaded = {
              generation,
              index: generation.startsWith("raw:") ? new Map() : prepare(snapshot).index,
            };
          }
        }
        if (reconcile) {
          // A conflict retry must still be conditional on the exact disk generation.
          if (!loaded || value === null) throw new Error("无法确认会话历史版本，请重新载入后重试");
          reconcile(value);
        }
        base = loaded;
        return value;
      });
    },
    save(snapshot: unknown) {
      return ordered(() => write(snapshot));
    },
  };
}
