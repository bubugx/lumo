import { expect, it } from "vitest";
import { zstdCompressSync } from "node:zlib";
import {
  historyIndexAt,
  historyOffsets,
  historyViewportRange,
  historyWindowStart,
} from "../src/lib/history-window";
import { decodePagedSnapshot, pendingBlocks } from "../src/lib/snapshot-pages";
const message = (text: string) => ({
  blocks: [{ id: "b", type: "tool" as const, text }],
});
it("keeps small conversations and bounds long histories without mutating them", () => {
  const messages = Array.from({ length: 100 }, () => message("small"));
  expect(historyWindowStart(messages)).toBe(84);
  expect(historyWindowStart(messages, 84)).toBe(68);
  expect(historyWindowStart(messages, 16)).toBe(0);
  expect(messages).toHaveLength(100);
});
it("does not parse a giant older tool record to render the latest exchange", () => {
  const messages = [
    message("x".repeat(12 * 1024 * 1024)),
    message("question"),
    message("response"),
  ];
  expect(historyWindowStart(messages)).toBe(1);
  expect(historyWindowStart(messages, 1)).toBe(0);
  expect(messages[0].blocks[0].text.length).toBe(12 * 1024 * 1024);
});
it("bounds the initial batch of large replies without losing older pages", () => {
  const messages = Array.from({ length: 6 }, () => message("x".repeat(32 * 1024)));
  const first = historyWindowStart(messages);
  expect(first).toBe(3);
  expect(historyWindowStart(messages, first)).toBe(0);
  messages[5].blocks[0].text += "x";
  expect(historyWindowStart(messages)).toBe(4);
});
it("always includes the latest exchange, including an oversized current reply", () => {
  const messages = [message("old"), message("question"), message("x".repeat(6 * 1024 * 1024))];
  expect(historyWindowStart(messages)).toBe(1);
  expect(historyWindowStart([])).toBe(0);
});

it("uses measured heights and includes the whole viewport through long-history jumps", () => {
  const items = Array.from({ length: 1200 }, (_, index) => ({
    id: String(index),
    ...message("text"),
  }));
  const offsets = historyOffsets(items, new Map([["1", 999]]), 800);
  expect(offsets[2] - offsets[1]).toBe(999);
  expect(historyIndexAt(offsets, offsets[1] - 1)).toBe(0);
  expect(historyIndexAt(offsets, offsets[1])).toBe(1);
  expect(historyIndexAt(offsets, 10 ** 8)).toBe(1199);
  const middle = historyViewportRange(offsets, offsets[550], 600);
  expect(middle.first).toBeLessThan(550);
  expect(middle.end).toBeGreaterThan(550);
  expect(middle.end - middle.first).toBeLessThanOrEqual(90);
  expect(historyViewportRange(offsets, 0, 600).first).toBe(0);
  expect(historyViewportRange(offsets, offsets[1200] - 600, 600).end).toBe(1200);
});

it("estimates a collapsed tool trace as one row even when it has hundreds of blocks", () => {
  const tool = { id: "tool", type: "tool" as const, text: "output" };
  const text = { id: "reply", type: "text" as const, text: "reply" };
  const blocks = Array.from({ length: 450 }, () => tool);
  const compact = { id: "collapsed", blocks: [text, tool] };
  const heavy = { id: "heavy", blocks: [text, ...blocks] };
  const separated = { id: "separated", blocks: [...blocks, text, tool] };
  const offsets = historyOffsets([compact, heavy, separated], new Map(), 860);
  expect(offsets[2] - offsets[1]).toBe(offsets[1]);
  expect(offsets[3] - offsets[2]).toBeGreaterThan(offsets[1]);
});

it("mounts a minimum of nearby rows when a jump exposes a spacer with oversized estimates", () => {
  const offsets = Float64Array.from({ length: 101 }, (_, index) => index * 5000);
  const middle = historyViewportRange(offsets, offsets[50], 800, true);
  expect(middle).toEqual({ first: 40, end: 61 });
  expect(historyViewportRange(offsets, 0, 800, true).first).toBe(0);
  expect(historyViewportRange(offsets, offsets[99], 800, true).end).toBe(100);
});

it("bounds speculative mounting of dense tool traces without dropping the viewport or its runway", () => {
  const items = Array.from({ length: 200 }, () => ({
    blocks: Array.from({ length: 450 }, () => message("tool").blocks[0]),
  }));
  const offsets = Float64Array.from({ length: items.length + 1 }, (_, index) => index * 120);
  const top = offsets[100];
  const unlimited = historyViewportRange(offsets, top, 600);
  const dense = historyViewportRange(offsets, top, 600, false, items);
  expect(dense.first).toBeLessThanOrEqual(historyIndexAt(offsets, top - 600));
  expect(dense.end).toBeGreaterThan(historyIndexAt(offsets, top + 1200));
  expect(dense.end - dense.first).toBeLessThan((unlimited.end - unlimited.first) / 2);

  const light = items.map(() => message("one block"));
  expect(historyViewportRange(offsets, top, 600, false, light)).toEqual(unlimited);
});

it("reuses an estimate for unchanged blocks and recalculates at another width or after an edit", () => {
  const text = "Long response ".repeat(30);
  let reads = 0;
  const block = {
    id: "reply",
    type: "text" as const,
    get text() {
      reads++;
      return text;
    },
  };
  const message = { id: "reply", blocks: [block] };
  const wide = historyOffsets([message], new Map(), 860)[1];
  expect(historyOffsets([{ ...message }], new Map(), 860)[1]).toBe(wide);
  expect(reads).toBe(1);
  expect(historyOffsets([message], new Map([["reply", 77]]), 860)[1]).toBe(77);
  expect(reads).toBe(1);
  expect(historyOffsets([message], new Map(), 240)[1]).toBeGreaterThan(wide);
  expect(reads).toBe(2);
  const edited = { ...message, blocks: [{ id: block.id, type: block.type, text: "Short reply" }] };
  expect(historyOffsets([edited], new Map(), 240)[1]).toBeLessThan(wide);
});

it("uses the same grouped estimates for unopened pages without inflating them", () => {
  const tool = { id: "tool", type: "tool" as const, text: "output" };
  const text = { id: "reply", type: "text" as const, text: "reply" };
  const blocks = [tool, tool, text, tool, tool];
  // One process trace straddles the boundary between two native history pages.
  const rawPages = [blocks.slice(0, 1), blocks.slice(1)].map((page) =>
    Buffer.from(JSON.stringify(page)),
  );
  const pages = rawPages.map((page) => zstdCompressSync(page));
  const spans = pages.map((page, index) => [page.length, rawPages[index].length, index ? 4 : 1]);
  const header = Buffer.from(
    JSON.stringify([
      {
        version: 1,
        _historyBase: "a".repeat(64),
        sessions: [{ messages: [{ id: "cold", status: "completed" }] }],
      },
      [[0, 0, spans, [-1, -1, text.text.length, -1, -1], 29]],
    ]),
  );
  const prefix = Buffer.alloc(8);
  prefix.write("LWP1");
  prefix.writeUInt32LE(header.length, 4);
  const snapshot = decodePagedSnapshot(
    Uint8Array.from(Buffer.concat([prefix, header, ...pages])).buffer,
  );
  const cold = snapshot.sessions[0].messages[0];
  expect(historyOffsets([cold], new Map(), 860)).toEqual(
    historyOffsets([{ id: cold.id, blocks }], new Map(), 860),
  );
  expect(pendingBlocks(cold)).toEqual([]);
});
