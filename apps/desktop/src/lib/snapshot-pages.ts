import { decompress } from "fzstd";
import type { Message, Snapshot } from "./types";

type Blocks = Message["blocks"];
type Page = [compressed: number, expanded: number, blocks: number];
type Entry = [
  session: number,
  message: number,
  pages: Page[],
  lengths: number[],
  characters: number,
];
type Estimate = { lengths: readonly number[]; characters: number };
export type SnapshotPage = { bytes: Uint8Array; length: number; count: number };
const pending = new WeakMap<
  object,
  { identity: Blocks; bytes: Uint8Array; pages: Page[]; estimate: Estimate }
>();
export function coldEstimate(message: Pick<Message, "blocks">) {
  return pending.get(message)?.estimate;
}
export function readSearchBlocks(message: Message): Blocks {
  const history = pending.get(message);
  return history ? readSnapshotBlocks(history) : message.blocks;
}

// The same array identity survives the first access. Never expose a placeholder
// array to application code or force a read just to send an unchanged delta.
export function pendingBlocks(message: Message) {
  return pending.get(message)?.identity;
}

export function pendingBlockPages(
  message: object,
): { bytes: Uint8Array; pages: Page[] } | undefined {
  return pending.get(message);
}

const decoder = new TextDecoder("utf-8", { fatal: true });

export function decodeSnapshotPage({ bytes, length, count }: SnapshotPage): Blocks {
  const raw = decompress(bytes);
  if (raw.length !== length) throw Error("会话历史页长度不一致");
  const blocks = JSON.parse(decoder.decode(raw));
  if (!Array.isArray(blocks) || blocks.length !== count) throw Error("会话历史内容不完整");
  return blocks;
}

export function readSnapshotBlocks({ bytes, pages }: { bytes: Uint8Array; pages: Page[] }): Blocks {
  const blocks: Blocks = [];
  let offset = 0;
  for (const [size, length, count] of pages) {
    blocks.push(
      ...decodeSnapshotPage({ bytes: bytes.subarray(offset, offset + size), length, count }),
    );
    offset += size;
  }
  return blocks;
}

function attach(message: Message, bytes: Uint8Array, pages: Page[], estimate: Estimate) {
  const identity: Blocks = [];
  pending.set(message, { identity, bytes, pages, estimate });
  const install = (blocks: Blocks) => {
    Object.defineProperty(message, "blocks", {
      enumerable: true,
      configurable: true,
      writable: true,
      value: blocks,
    });
    pending.delete(message);
    return blocks;
  };
  Object.defineProperty(message, "blocks", {
    enumerable: true,
    configurable: true,
    get() {
      const decoded = readSnapshotBlocks({ bytes, pages });
      for (const block of decoded) identity.push(block);
      return install(identity);
    },
    set: install,
  });
}

// The host validates the original pages before sending them. Check framing and
// destinations before returning any state, even for an unopened conversation.
export function decodePagedSnapshot(buffer: ArrayBuffer): Snapshot {
  const headerEnd = 8 + new DataView(buffer).getUint32(4, true);
  const [state, entries] = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 8, headerEnd - 8)),
  ) as [Snapshot & { _historyBase: string }, Entry[]];
  if (
    state?.version !== 1 ||
    !Array.isArray(state.sessions) ||
    !Array.isArray(entries) ||
    !entries.length ||
    !/^[0-9a-f]{64}$/.test(state._historyBase)
  )
    throw Error("会话历史索引无效");
  let offset = headerEnd;
  for (const [si, mi, pages, lengths, characters] of entries) {
    const msg = state.sessions[si]?.messages?.[mi];
    if (
      !Number.isSafeInteger(si) ||
      !Number.isSafeInteger(mi) ||
      !msg ||
      Object.hasOwn(msg, "blocks") ||
      !Array.isArray(pages) ||
      !pages.length ||
      msg.status === "thinking" ||
      msg.status === "approval"
    )
      throw Error("会话历史位置无效");
    let count = 0;
    const start = offset;
    for (const page of pages) {
      if (page.length !== 3 || !page.every((n) => Number.isSafeInteger(n) && n > 0) || page[2] > 64)
        throw Error("会话历史页无效");
      count += page[2];
      offset += page[0];
      if (offset > buffer.byteLength) throw Error("会话历史传输中断");
    }
    // A message retained by a search result must not pin the whole response.
    if (
      !Array.isArray(lengths) ||
      lengths.length !== count ||
      !lengths.every((n) => Number.isSafeInteger(n) && n >= -1 && n <= 12000) ||
      !Number.isSafeInteger(characters) ||
      characters < 0
    )
      throw Error("会话长度信息无效");
    attach(msg, new Uint8Array(buffer.slice(start, offset)), pages, { lengths, characters });
  }
  if (offset !== buffer.byteLength) throw Error("会话历史长度无效");
  for (const session of state.sessions) {
    if (
      !Array.isArray(session.messages) ||
      session.messages.some((message) => !pending.has(message) && !Array.isArray(message?.blocks))
    )
      throw Error("会话消息缺少正文");
  }
  return state;
}
