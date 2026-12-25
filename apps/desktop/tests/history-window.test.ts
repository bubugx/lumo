import { expect, it } from "vitest";
import {
  historyIndexAt,
  historyOffsets,
  historyViewportRange,
  historyWindowStart,
} from "../src/lib/history-window";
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
