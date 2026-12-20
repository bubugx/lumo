import { applySnapshotPart, type SnapshotPart } from "./snapshot-parts";
import { snapshotBytes } from "./snapshot-bytes";

const snapshotWorker = globalThis as unknown as {
  onmessage: (
    event: MessageEvent<{
      id: number;
      snapshot?: unknown;
      gzip: boolean;
      parts?: SnapshotPart[];
      complete?: boolean;
    }>,
  ) => void;
  postMessage: (value: unknown, transfer: Transferable[]) => void;
};
const streamed = { value: undefined as unknown };
let workerMs = 0;

snapshotWorker.onmessage = async ({ data }) => {
  const started = performance.now();
  try {
    if (data.parts) {
      for (const part of data.parts) applySnapshotPart(streamed, part);
      if (!data.complete) {
        workerMs += performance.now() - started;
        return;
      }
    }
    const json = JSON.stringify(data.parts ? streamed.value : data.snapshot);
    streamed.value = undefined;
    const bytes = await snapshotBytes(json, data.gzip);
    snapshotWorker.postMessage(
      { id: data.id, bytes, workerMs: workerMs + performance.now() - started },
      [bytes],
    );
  } catch {
    snapshotWorker.postMessage({ id: data.id, error: "无法序列化客户端状态" }, []);
  }
};
export {};
