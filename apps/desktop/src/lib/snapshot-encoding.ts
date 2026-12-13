let worker: Worker | undefined;
let sequence = 0;
const pending = new Map<
  number,
  { resolve: (bytes: ArrayBuffer) => void; reject: (error: Error) => void }
>();
/** JSON encoding and UTF-8 conversion of large histories must not block typing.
 * save() already serializes writes; transferred bytes avoid a second IPC encode. */
export function encodeSnapshot(snapshot: unknown, gzip = false): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    try {
      if (!worker) {
        worker = new Worker(new URL("./snapshot.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = ({
          data,
        }: MessageEvent<{ id: number; bytes?: ArrayBuffer; error?: string }>) => {
          const job = pending.get(data.id);
          if (!job) return;
          pending.delete(data.id);
          if (data.bytes) job.resolve(data.bytes);
          else job.reject(Error(data.error || "状态序列化失败"));
        };
        worker.onerror = () => {
          for (const job of pending.values()) job.reject(Error("状态保存线程不可用"));
          pending.clear();
          worker?.terminate();
          worker = undefined;
        };
      }
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, snapshot, gzip });
      } catch (error) {
        pending.delete(id);
        throw error;
      }
    } catch (error) {
      reject(error instanceof Error ? error : Error(String(error)));
    }
  });
}
