const chunkSize = 64 * 1024;

export function isGzip(buffer: ArrayBuffer) {
  return buffer.byteLength >= 2 && new DataView(buffer).getUint16(0) === 0x1f8b;
}

export function decodeSnapshotBytes<T>(buffer: ArrayBuffer): Promise<T> {
  const response = new Response(buffer);
  if (isGzip(buffer) && response.body)
    return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
  return response.json();
}

/** Worker only. Feed gzip on demand without staging the entire UTF-8 history in a Blob. */
export async function snapshotBytes(json: string, gzip: boolean): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  // TextEncoder.encode always allocates a fresh, transferable ArrayBuffer.
  const utf8 = (text: string) => encoder.encode(text) as Uint8Array<ArrayBuffer>;
  if (!gzip || json.length < chunkSize || typeof CompressionStream !== "function")
    return utf8(json).buffer;

  let offset = 0;
  let size = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      let end = Math.min(offset + chunkSize, json.length);
      // TextEncoder treats a trailing high surrogate as a replacement character.
      const last = json.charCodeAt(end - 1);
      if (end < json.length && last >= 0xd800 && last <= 0xdbff) end--;
      const bytes = utf8(json.slice(offset, end));
      size += bytes.byteLength;
      offset = end;
      controller.enqueue(bytes);
      if (offset === json.length) controller.close();
    },
  });
  const stream = source.pipeThrough(new CompressionStream("gzip"));
  const compressed = await new Response(stream).arrayBuffer();
  return compressed.byteLength < size ? compressed : utf8(json).buffer;
}
