import { snapshotParts, type SnapshotPart } from "./snapshot-parts";

let sequence = 0;
type EncodingPhases = { queueMs: number; copyMs: number; workerMs: number };
type EncodingJob = {
  snapshot: unknown;
  gzip: boolean;
  queuedAt: number;
  report?: (phases: EncodingPhases) => void;
  resolve: (bytes: ArrayBuffer) => void;
  reject: (error: Error) => void;
};
const waiting: EncodingJob[] = [];
let active: EncodingJob | undefined;

function pump() {
  if (active) return;
  const job = waiting.shift();
  if (!job) return;
  active = job;
  const id = ++sequence;
  const queueMs = performance.now() - job.queuedAt;
  let copyMs = 0;
  let worker: Worker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let channel: MessageChannel | undefined;
  const finish = (result: { bytes: ArrayBuffer } | { error: unknown }) => {
    if (active !== job) return;
    clearTimeout(timeout);
    channel?.port1.close();
    channel?.port2.close();
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    active = undefined;
    if ("bytes" in result) job.resolve(result.bytes);
    else job.reject(result.error instanceof Error ? result.error : Error(String(result.error)));
    queueMicrotask(pump);
  };
  try {
    // WebKit 618 retains native CompressionStream allocations in a long-lived
    // worker after each large save. End the worker after transferring its result
    // so those allocations are released, including on errors and timeouts.
    worker = new Worker(new URL("./snapshot.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({
      data,
    }: MessageEvent<{ id: number; bytes?: ArrayBuffer; error?: string; workerMs?: number }>) => {
      if (data.id !== id) return;
      finish(data.bytes ? { bytes: data.bytes } : { error: Error(data.error || "状态序列化失败") });
      if (data.bytes) job.report?.({ queueMs, copyMs, workerMs: data.workerMs ?? 0 });
    };
    worker.onerror = () => finish({ error: Error("状态保存线程不可用") });
    worker.onmessageerror = () => finish({ error: Error("无法读取状态保存结果") });
    timeout = setTimeout(() => finish({ error: Error("状态保存超时，请重试") }), 120_000);
    const discovery = performance.now();
    const parts = snapshotParts(job.snapshot);
    let next = parts.next();
    copyMs += performance.now() - discovery;
    let first = true;
    const send = () => {
      if (active !== job) return;
      try {
        const batch: SnapshotPart[] = [];
        const started = performance.now();
        let size = 0;
        while (!next.done && size < 512 * 1024 && performance.now() - started < 8) {
          batch.push(next.value);
          size +=
            next.value.estimatedBytes ??
            (typeof next.value.value === "string" ? next.value.value.length * 2 : 128);
          next = parts.next();
        }
        if (first && batch.length === 1 && next.done)
          worker!.postMessage({ id, snapshot: job.snapshot, gzip: job.gzip });
        else worker!.postMessage({ id, parts: batch, complete: next.done, gzip: job.gzip });
        copyMs += performance.now() - started;
        first = false;
        if (!next.done) {
          channel ??= new MessageChannel();
          channel.port1.onmessage = send;
          channel.port2.postMessage(null);
        }
      } catch (error) {
        finish({ error });
      }
    };
    send();
  } catch (error) {
    finish({ error });
  }
}

/** JSON encoding and UTF-8 conversion of large histories must not block typing.
 * Serialize worker jobs too: transcript archives and explicit saves can overlap.
 * Only the active job clones its history; transferred bytes avoid another IPC encode. */
export function encodeSnapshot(
  snapshot: unknown,
  gzip = false,
  report?: (phases: EncodingPhases) => void,
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    waiting.push({ snapshot, gzip, queuedAt: performance.now(), report, resolve, reject });
    pump();
  });
}
