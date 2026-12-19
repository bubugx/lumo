import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { decodeWorkspaceSnapshot, type DecodedPart } from "../src/lib/snapshot-decoding";

const state = {
  version: 1,
  sessions: [{ id: "中文👩‍💻" }, { id: "second", messages: [{ text: null }] }],
  settings: { visible: true },
};
const large = " ".repeat(8 * 1024 * 1024) + JSON.stringify(state);
const gzip = Array.from(gzipSync(large));

class Decoder {
  static latest: Decoder;
  onmessage?: (event: { data: DecodedPart }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  terminate = vi.fn();
  constructor() {
    Decoder.latest = this;
  }
  postMessage = vi.fn();
  send(data: DecodedPart) {
    this.onmessage?.({ data });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps small raw and compressed workspaces on the direct path", async () => {
  const worker = vi.fn();
  vi.stubGlobal("Worker", worker);
  const json = JSON.stringify(state);
  expect(await decodeWorkspaceSnapshot(new TextEncoder().encode(json).buffer)).toEqual(state);
  expect(await decodeWorkspaceSnapshot(Array.from(gzipSync(json)))).toEqual(state);
  expect(worker).not.toHaveBeenCalled();
});

it("reassembles actual worker messages in order without exposing partial history", async () => {
  vi.stubGlobal("Worker", Decoder);
  const reply = vi.fn((part: DecodedPart) => Decoder.latest.send(structuredClone(part)));
  const scope = {
    postMessage: reply,
    onmessage: null as null | ((e: { data: ArrayBuffer }) => Promise<void>),
  };
  vi.stubGlobal("self", scope);
  await import("../src/lib/snapshot-decoding.worker");
  for (const input of [gzip, new TextEncoder().encode(large).buffer]) {
    const loaded = decodeWorkspaceSnapshot(input);
    const worker = Decoder.latest;
    await scope.onmessage!({ data: worker.postMessage.mock.calls[0][0] });
    expect(reply.mock.calls.map(([part]) => part)).toEqual([
      { session: state.sessions[0] },
      { session: state.sessions[1] },
      { snapshot: { ...state, sessions: [] }, count: 2 },
    ]);
    expect(JSON.stringify(await loaded)).toBe(JSON.stringify(state));
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.onmessage).toBeNull();
    reply.mockClear();
  }
});

it.each(["construct", "send", "error", "clone", "failed", "missing", "timeout"])(
  "discards partial history and reuses original bytes after worker failure (%s)",
  async (failure) => {
    if (failure === "timeout") vi.useFakeTimers();
    vi.stubGlobal(
      "Worker",
      class extends Decoder {
        constructor() {
          super();
          if (failure === "construct") throw Error("worker unavailable");
          if (failure === "send")
            this.postMessage.mockImplementation(() => {
              throw Error("clone");
            });
        }
      },
    );
    const loaded = decodeWorkspaceSnapshot(gzip);
    const worker = Decoder.latest;
    worker.send({ session: { id: "partial" } });
    if (failure === "error") worker.onerror!();
    if (failure === "clone") worker.onmessageerror!();
    if (failure === "failed") worker.send({ failed: true });
    if (failure === "missing") worker.send({ snapshot: { sessions: [] }, count: 2 });
    if (failure === "timeout") await vi.advanceTimersByTimeAsync(30_000);
    expect(await loaded).toEqual(state);
    if (failure !== "construct") expect(worker.terminate).toHaveBeenCalledOnce();
  },
);

it("propagates malformed data even if the worker fails", async () => {
  vi.stubGlobal("Worker", Decoder);
  const loaded = decodeWorkspaceSnapshot(Array.from(gzipSync(large + "!")));
  Decoder.latest.send({ failed: true });
  await expect(loaded).rejects.toThrow();
  expect(Decoder.latest.terminate).toHaveBeenCalledOnce();
});
