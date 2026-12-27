import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { decryptPacket, encode64, encryptPacket } from "@lumo/protocol";
import type { PacketJob, PacketResult } from "../src/lib/remote-packet";

class TestWorker {
  static instances: TestWorker[] = [];
  readonly jobs: PacketJob[] = [];
  onmessage?: (event: { data: PacketResult }) => void;
  onerror?: (event: Event) => void;
  terminate = vi.fn();

  constructor() {
    TestWorker.instances.push(this);
  }

  postMessage(job: PacketJob) {
    this.jobs.push(structuredClone(job));
  }

  respond(data: PacketResult) {
    this.onmessage?.({ data });
  }
}

const room = "fixture-room";
const key = encode64(new Uint8Array(32));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("Worker", TestWorker);
  TestWorker.instances = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shares the worker across peers and resolves each reply to its own caller", async () => {
  const { encodeRemotePacket, decodeRemotePacket, trimRemoteSnapshot } =
    await import("../src/lib/remote-packet");
  const value = { type: "snapshot", text: "协作👩‍💻".repeat(16_000) };
  const packet = encryptPacket(key, room, value, (size) => new Uint8Array(size));
  const encoded = encodeRemotePacket(key, room, value);
  const decoded = decodeRemotePacket(key, room, packet);
  const input = { sessions: [{ id: "chat", messages: [{ text: "消息" }] }] };
  const trimmed = trimRemoteSnapshot(input, "chat");
  expect(TestWorker.instances).toHaveLength(1);
  const [worker] = TestWorker.instances;
  const [encode, decode, trim] = worker.jobs;
  expect(worker.jobs.map(({ operation }) => operation)).toEqual(["encode", "decode", "trim"]);
  worker.respond({ id: decode.id, value });
  worker.respond({ id: trim.id, value: input });
  worker.respond({ id: encode.id, value: packet });
  expect(decryptPacket(key, room, await encoded)).toEqual(value);
  await expect(decoded).resolves.toEqual(value);
  await expect(trimmed).resolves.toEqual(input);
});

it("handles bad input, replaces a stalled worker and ignores its late reply", async () => {
  const { encodeRemotePacket } = await import("../src/lib/remote-packet");
  await expect(encodeRemotePacket(key, room, { uncloneable: () => null })).rejects.toThrow();
  const failed = encodeRemotePacket(key, room, "invalid");
  const [worker] = TestWorker.instances;
  worker.respond({ id: worker.jobs[0].id, failed: true });
  await expect(failed).rejects.toThrow("远程消息处理失败");

  const hung = encodeRemotePacket(key, room, "timeout");
  const rejected = expect(hung).rejects.toThrow("处理线程不可用");
  await vi.advanceTimersByTimeAsync(30_000);
  await rejected;
  expect(worker.terminate).toHaveBeenCalledOnce();
  const next = encodeRemotePacket(key, room, "fresh");
  const replacement = TestWorker.instances[1];
  const packet = encryptPacket(key, room, "fresh", (size) => new Uint8Array(size));
  const { id } = replacement.jobs[0];
  worker.respond({ id, failed: true });
  replacement.respond({ id, value: packet });
  await expect(next).resolves.toEqual(packet);
});

it("bounds outstanding jobs and accepts new work as soon as one completes", async () => {
  const { encodeRemotePacket } = await import("../src/lib/remote-packet");
  const jobs = Array.from({ length: 32 }, (_, index) => encodeRemotePacket(key, room, index));
  const rejected = Promise.allSettled(jobs.slice(1));
  await expect(encodeRemotePacket(key, room, 32)).rejects.toThrow("请稍后重试");
  const [worker] = TestWorker.instances;
  const packet = encryptPacket(key, room, 0, (size) => new Uint8Array(size));
  worker.respond({ id: worker.jobs[0].id, value: packet });
  await expect(jobs[0]).resolves.toEqual(packet);
  const next = encodeRemotePacket(key, room, 33);
  const recovery = expect(next).rejects.toThrow("处理线程不可用");
  worker.onerror?.(new Event("error"));
  await recovery;
  expect((await rejected).every(({ status }) => status === "rejected")).toBe(true);
});

it("continues remote operations when the WebView cannot construct a module worker", async () => {
  const construct = vi.fn(function () {
    throw new DOMException("Module workers unavailable", "NotSupportedError");
  });
  vi.stubGlobal("Worker", construct);
  const { encodeRemotePacket, decodeRemotePacket, trimRemoteSnapshot } =
    await import("../src/lib/remote-packet");
  const message = { type: "hello", name: "fixture" };
  const encoded = await encodeRemotePacket(key, room, message);
  await expect(decodeRemotePacket(key, room, encoded)).resolves.toEqual(message);
  const snapshot = { sessions: [{ id: "chat", messages: [{ text: "消息" }] }] };
  await expect(trimRemoteSnapshot(snapshot, "chat")).resolves.toEqual(snapshot);
  expect(construct).toHaveBeenCalledOnce();
});

it("recovers queued operations when the worker fails to load before replying", async () => {
  const { encodeRemotePacket, decodeRemotePacket } = await import("../src/lib/remote-packet");
  const message = { type: "request", id: "1" };
  const packet = encryptPacket(key, room, message, (size) => new Uint8Array(size));
  const decoding = decodeRemotePacket(key, room, packet);
  const encoding = encodeRemotePacket(key, room, message);
  // Observe rejections in both requests if the worker fails to recover.
  const delivery = Promise.all([decoding, encoding]);
  const [worker] = TestWorker.instances;
  const failed = new Event("error", { cancelable: true });
  worker.onerror?.(failed);
  const [decoded, encoded] = await delivery;
  expect(decoded).toEqual(message);
  expect(decryptPacket(key, room, encoded)).toEqual(message);
  expect(failed.defaultPrevented).toBe(true);
  expect(worker.terminate).toHaveBeenCalledOnce();
  await expect(decodeRemotePacket(key, room, encoded)).resolves.toEqual(message);
  expect(TestWorker.instances).toHaveLength(1);
});
