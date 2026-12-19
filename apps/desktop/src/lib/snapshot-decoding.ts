import { decodeSnapshotBytes, isGzip } from "./snapshot-bytes";

export type DecodedPart =
  | { session: unknown }
  | { snapshot: { sessions?: unknown[] } | null; count: number }
  | { failed: true };

async function decodeInWorker<T>(buffer: ArrayBuffer) {
  const worker = new Worker(new URL("./snapshot-decoding.worker.ts", import.meta.url), {
    type: "module",
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      const sessions: unknown[] = [];
      const fail = () => reject(Error("工作区读取线程不可用"));
      timeout = setTimeout(fail, 30_000);
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<DecodedPart>) => {
        if ("session" in data) {
          sessions.push(data.session);
          return;
        }
        if ("failed" in data || data.count !== sessions.length) return fail();
        if (sessions.length) {
          if (!Array.isArray(data.snapshot?.sessions)) return fail();
          data.snapshot.sessions = sessions;
        }
        resolve(data.snapshot as T);
      };
      // Keep the original bytes available if a WebView cannot start a worker,
      // decompress in that worker, or clone one of the returned sessions.
      worker.postMessage(buffer);
    });
  } finally {
    clearTimeout(timeout);
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
  }
}

export function decodeWorkspaceSnapshot<T>(bytes: ArrayBuffer | number[]): Promise<T> {
  const buffer = Array.isArray(bytes) ? Uint8Array.from(bytes).buffer : bytes;
  if (buffer.byteLength >= 8 && new DataView(buffer).getUint32(0) === 0x4c575031) {
    return import("./snapshot-pages").then(
      ({ decodePagedSnapshot }) => decodePagedSnapshot(buffer) as T,
    );
  }
  // Native startup sends a single gzip member. Its ISIZE is only a scheduling
  // hint. Both paths decode the actual bytes and propagate corrupt input.
  const size =
    isGzip(buffer) && buffer.byteLength >= 18
      ? new DataView(buffer).getUint32(buffer.byteLength - 4, true)
      : buffer.byteLength;
  if (size < 8 * 1024 * 1024 || typeof Worker !== "function") return decodeSnapshotBytes<T>(buffer);
  return decodeInWorker<T>(buffer).catch(() => decodeSnapshotBytes<T>(buffer));
}
