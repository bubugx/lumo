const snapshotWorker = globalThis as unknown as {
  onmessage: (event: MessageEvent<{ id: number; snapshot: unknown; gzip: boolean }>) => void;
  postMessage: (value: unknown, transfer: Transferable[]) => void;
};

async function encode(snapshot: unknown, gzip: boolean): Promise<ArrayBuffer> {
  const json = JSON.stringify(snapshot);
  if (!gzip || json.length < 64 * 1024 || typeof CompressionStream !== "function") {
    return new TextEncoder().encode(json).buffer;
  }
  const source = new Blob([json]);
  const stream = source.stream().pipeThrough(new CompressionStream("gzip"));
  const compressed = await new Response(stream).arrayBuffer();
  return compressed.byteLength < source.size ? compressed : source.arrayBuffer();
}

snapshotWorker.onmessage = async ({ data }) => {
  try {
    const bytes = await encode(data.snapshot, data.gzip);
    snapshotWorker.postMessage({ id: data.id, bytes }, [bytes]);
  } catch {
    snapshotWorker.postMessage({ id: data.id, error: "无法序列化客户端状态" }, []);
  }
};
export {};
