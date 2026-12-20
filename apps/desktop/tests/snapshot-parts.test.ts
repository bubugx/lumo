import { expect, it } from "vitest";
import { applySnapshotPart, snapshotParts } from "../src/lib/snapshot-parts";

function roundtrip(value: unknown) {
  const root = { value: undefined as unknown };
  for (const part of snapshotParts(value)) applySnapshotPart(root, structuredClone(part));
  return root.value;
}

it("preserves JSON values, field order, shared objects, holes and native date cloning", () => {
  const shared = { text: "共享文本" };
  const messages = new Array<unknown>(3);
  messages[0] = messages[1] = shared;
  messages.push(null, false, 0, "");
  const value = {
    version: 1,
    active: null,
    unused: undefined,
    sessions: [{ messages }],
    date: new Date("2026-12-18T00:00:00Z"),
  };
  expect(JSON.stringify(roundtrip(value))).toBe(JSON.stringify(value));
  for (const scalar of [null, undefined, false, 1, ""]) expect(roundtrip(scalar)).toBe(scalar);
});

it("splits large strings without losing surrogate pairs or changing Unicode history", () => {
  const text = "x".repeat(128 * 1024 - 1) + "👩‍💻中文".repeat(60000);
  const value = { cursor: 42, sessions: [{ messages: [{ blocks: [{ text }] }] }] };
  const parts = [...snapshotParts(value)];
  expect(parts.filter((part) => part.append).length).toBeGreaterThan(1);
  expect(
    parts.every((part) => typeof part.value !== "string" || part.value.length <= 128 * 1024),
  ).toBe(true);
  expect(roundtrip(value)).toEqual(value);
  expect(roundtrip(text)).toBe(text);
});

it("restores special JSON keys as own properties without changing object prototypes", () => {
  const value = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":1}}');
  const restored = roundtrip(value);
  expect(JSON.stringify(restored)).toBe(JSON.stringify(value));
  expect(Object.getPrototypeOf(restored)).toBe(Object.prototype);
  expect(Object.prototype).not.toHaveProperty("polluted");
});

it("rejects cycles and preserves non-cloneable input failures", () => {
  const value: { self?: unknown } = {};
  value.self = value;
  expect(() => roundtrip(value)).toThrow("循环引用");
  expect(() => roundtrip({ callback: () => {} })).toThrow();
});

it("groups nested metadata and small arrays while accounting for text in the batch limit", () => {
  const block = { id: "tool", text: "输出".repeat(8192), status: "done", detail: null };
  const value = { changes: [{ path: "src/测试.ts", added: 3 }], blocks: [block] };
  const parts = [...snapshotParts(value)];
  expect(parts).toHaveLength(1);
  expect(parts[0].estimatedBytes).toBeGreaterThanOrEqual(block.text.length * 2);
  expect(roundtrip(value)).toEqual(value);
  expect([...snapshotParts({ ...block, text: "x".repeat(128 * 1024) })].length).toBeGreaterThan(1);
});

it("does not invoke accessors twice when checking whether a record can be grouped", () => {
  let reads = 0;
  const record = {
    get value() {
      return ++reads;
    },
  };
  expect(roundtrip(record)).toEqual({ value: 1 });
  expect(reads).toBe(1);
});
