import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encodeSnapshot } from "../src/lib/snapshot-encoding";
import { applySnapshotPart, type SnapshotPart } from "../src/lib/snapshot-parts";

class EncodingWorker {
  static instances: EncodingWorker[] = [];
  static constructionFailure = false;
  static sendFailure = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  request?: { id: number; snapshot: unknown; gzip: boolean };
  parts: { id: number; parts: SnapshotPart[]; complete: boolean }[] = [];
  terminated = false;
  constructor() {
    if (EncodingWorker.constructionFailure) throw Error("worker construction failed");
    EncodingWorker.instances.push(this);
  }
  postMessage(request: NonNullable<EncodingWorker["request"]>) {
    if (EncodingWorker.sendFailure) throw Error("snapshot cannot be cloned");
    this.request = request;
    if ("parts" in request)
      this.parts.push(structuredClone(request) as (typeof this.parts)[number]);
  }
  terminate() {
    this.terminated = true;
  }
  reply(bytes = new ArrayBuffer(8)) {
    this.onmessage?.({ data: { id: this.request!.id, bytes } });
    return bytes;
  }
}

beforeEach(() => {
  EncodingWorker.instances = [];
  EncodingWorker.constructionFailure = EncodingWorker.sendFailure = false;
  vi.stubGlobal("Worker", EncodingWorker);
});

it("yields between bounded history batches and starts a queued job only after completion", async () => {
  const snapshot = { cursor: 7, text: "中文 👩‍💻".repeat(180000) };
  const first = encodeSnapshot(snapshot, true);
  const second = encodeSnapshot({ cursor: 8 });
  const worker = EncodingWorker.instances[0];
  expect(worker.parts).toHaveLength(1);
  expect(worker.parts[0].complete).toBe(false);
  await vi.waitFor(() => expect(worker.parts.at(-1)?.complete).toBe(true));
  expect(EncodingWorker.instances).toHaveLength(1);
  const root = { value: undefined as unknown };
  for (const request of worker.parts)
    for (const part of request.parts) applySnapshotPart(root, part);
  expect(root.value).toEqual(snapshot);
  const bytes = worker.reply();
  expect(await first).toBe(bytes);
  const next = EncodingWorker.instances[1];
  const saved = next.reply();
  expect(await second).toBe(saved);
});

it("discards a partially copied snapshot on failure and can save again", async () => {
  const snapshot: { text: string; cycle?: unknown } = { text: "x".repeat(1024 * 1024) };
  snapshot.cycle = snapshot;
  const failed = expect(encodeSnapshot(snapshot, true)).rejects.toThrow("循环引用");
  const worker = EncodingWorker.instances[0];
  expect(worker.parts).toHaveLength(1);
  await failed;
  expect(worker.terminated).toBe(true);
  expect(worker.parts.at(-1)?.complete).not.toBe(true);
  const retried = encodeSnapshot({ cursor: 8 });
  const bytes = EncodingWorker.instances.at(-1)!.reply();
  expect(await retried).toBe(bytes);
});
afterEach(() => {
  expect(EncodingWorker.instances.every((worker) => worker.terminated)).toBe(true);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("ends each compression worker before resolving its transferred result", async () => {
  for (let revision = 0; revision < 3; revision++) {
    const snapshot = { revision, text: "中文 👩‍💻" };
    const result = encodeSnapshot(snapshot, true);
    const worker = EncodingWorker.instances.at(-1)!;
    expect(worker.request).toMatchObject({ snapshot, gzip: true });
    const bytes = worker.reply();
    expect(worker.terminated).toBe(true);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
    expect(worker.onmessageerror).toBeNull();
    expect(await result).toBe(bytes);
  }
  expect(EncodingWorker.instances).toHaveLength(3);
});

it("clones one snapshot at a time when a save overlaps transcript archives", async () => {
  const jobs = [encodeSnapshot({ revision: 1 }, true), encodeSnapshot({ revision: 2 })];
  expect(EncodingWorker.instances).toHaveLength(1);
  const first = EncodingWorker.instances[0];
  const stale = first.onmessage!;
  const bytes = first.reply();
  expect(await jobs[0]).toBe(bytes);
  const second = EncodingWorker.instances[1];
  expect(first.terminated).toBe(true);
  expect(second.request).toMatchObject({ snapshot: { revision: 2 }, gzip: false });
  stale({ data: { id: first.request!.id, error: "stale worker" } });
  expect(second.terminated).toBe(false);
  const next = second.reply();
  expect(await jobs[1]).toBe(next);
});

it.each(["onerror", "onmessageerror", "reply"] as const)(
  "releases a failed worker and lets the next save finish (%s)",
  async (failure) => {
    const first = expect(encodeSnapshot({ revision: 1 })).rejects.toThrow();
    const second = encodeSnapshot({ revision: 2 });
    const worker = EncodingWorker.instances[0];
    if (failure === "reply")
      worker.onmessage?.({ data: { id: worker.request!.id, error: "encoding failed" } });
    else worker[failure]?.();
    await first;
    const next = EncodingWorker.instances[1];
    expect(worker.terminated).toBe(true);
    const bytes = next.reply();
    expect(await second).toBe(bytes);
  },
);

it.each(["constructionFailure", "sendFailure"] as const)(
  "can retry after a synchronous %s",
  async (failure) => {
    EncodingWorker[failure] = true;
    await expect(encodeSnapshot({ revision: 1 })).rejects.toThrow();
    EncodingWorker[failure] = false;
    const retried = encodeSnapshot({ revision: 2 });
    const bytes = EncodingWorker.instances.at(-1)!.reply();
    expect(await retried).toBe(bytes);
  },
);

it("times out a stuck worker without blocking every later save", async () => {
  vi.useFakeTimers();
  const first = expect(encodeSnapshot({ revision: 1 }, true)).rejects.toThrow("状态保存超时");
  const second = encodeSnapshot({ revision: 2 });
  await vi.advanceTimersByTimeAsync(120_000);
  await first;
  const bytes = EncodingWorker.instances[1].reply();
  expect(await second).toBe(bytes);
});
