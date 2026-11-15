import { expect, it } from "vitest";
import { historyWindowStart } from "../src/lib/history-window";
const message = (text: string) => ({
  blocks: [{ id: "b", type: "tool" as const, text }],
});
it("keeps small conversations and bounds long histories without mutating them", () => {
  const messages = Array.from({ length: 100 }, () => message("small"));
  expect(historyWindowStart(messages)).toBe(60);
  expect(historyWindowStart(messages, 60)).toBe(20);
  expect(historyWindowStart(messages, 20)).toBe(0);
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
it("always includes the latest exchange, including an oversized current reply", () => {
  const messages = [
    message("old"),
    message("question"),
    message("x".repeat(6 * 1024 * 1024)),
  ];
  expect(historyWindowStart(messages)).toBe(1);
  expect(historyWindowStart([])).toBe(0);
});
