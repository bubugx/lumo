import { applySnapshotPart, type SnapshotPart } from "./snapshot-parts";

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

async function encode(snapshot: unknown, gzip: boolean): Promise<ArrayBuffer> {
  const json = JSON.stringify(snapshot);
  if (!gzip || json.length < 64 * 1024 || typeof CompressionStream !== "function") {
    return new Blob([json]).arrayBuffer();
  }
  const source = new Blob([json]);
  const stream = source.stream().pipeThrough(new CompressionStream("gzip"));
  const compressed = await new Response(stream).arrayBuffer();
  return compressed.byteLength < source.size ? compressed : source.arrayBuffer();
}

snapshotWorker.onmessage = async ({ data }) => {
  try {
    if (data.parts) {
      for (const part of data.parts) applySnapshotPart(streamed, part);
      if (!data.complete) return;
    }
    const bytes = await encode(data.parts ? streamed.value : data.snapshot, data.gzip);
    snapshotWorker.postMessage({ id: data.id, bytes }, [bytes]);
  } catch {
    snapshotWorker.postMessage({ id: data.id, error: "无法序列化客户端状态" }, []);
  }
};
export {};
