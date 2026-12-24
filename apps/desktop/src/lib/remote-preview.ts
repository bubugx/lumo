type FilePage = {
  data: string;
  bytes: number;
  revision?: string | null;
  nextOffset: number | null;
};

export type PreviewProgress = { received: number; total: number };
export type PreviewTransfer = {
  signal: AbortSignal;
  onProgress: (progress: PreviewProgress) => void;
};

const maxPageBytes = 384 * 1024;
const maxPreviewBytes = 128 * 1024 * 1024;
const parallelReads = 4;

/** Binary workspace pages have fixed byte offsets, including on older hosts. */
export async function readRemotePreview(
  readPage: (offset: number, maxBytes: number) => Promise<FilePage>,
  { signal, onProgress }: PreviewTransfer,
): Promise<Uint8Array> {
  const incomplete = () => Error("文件传输未完成，请重新读取。");
  // Early macOS 12 WebViews lack AbortSignal.throwIfAborted().
  function checkAbort() {
    if (signal.aborted) throw signal.reason ?? new DOMException("预览已关闭", "AbortError");
  }
  function decode(page: FilePage) {
    if (typeof page.data !== "string" || page.data.length > (maxPageBytes / 3) * 4)
      throw incomplete();
    try {
      return atob(page.data);
    } catch {
      throw incomplete();
    }
  }

  checkAbort();
  const first = await readPage(0, maxPageBytes);
  checkAbort();
  const total = first.bytes;
  if (!Number.isSafeInteger(total) || total < 0) throw incomplete();
  if (total > maxPreviewBytes) throw Error("文件超过远程预览上限（128 MiB），请在执行电脑打开。");
  const head = decode(first);
  const pageSize = head.length;
  if (
    pageSize > total ||
    first.nextOffset !== (pageSize === total ? null : pageSize) ||
    (!pageSize && total)
  )
    throw incomplete();

  const data = new Uint8Array(total);
  function copy(chunk: string, offset: number) {
    for (let index = 0; index < chunk.length; index++)
      data[offset + index] = chunk.charCodeAt(index);
  }
  copy(head, 0);
  let received = pageSize;
  onProgress({ received, total });
  if (received === total) return data;

  let next = pageSize;
  let failed = false;
  let lastUpdate = performance.now();
  async function read() {
    while (!failed && next < total) {
      checkAbort();
      const offset = next;
      next += pageSize;
      const page = await readPage(offset, maxPageBytes);
      if (failed) return;
      checkAbort();
      if (page.bytes !== total || page.revision !== first.revision)
        throw Error("文件已变化，请重新读取。");
      const chunk = decode(page);
      const end = Math.min(offset + pageSize, total);
      if (chunk.length !== end - offset || page.nextOffset !== (end === total ? null : end))
        throw incomplete();
      copy(chunk, offset);
      received += chunk.length;
      const now = performance.now();
      if (received === total || now - lastUpdate >= 100) {
        lastUpdate = now;
        onProgress({ received, total });
      }
    }
  }
  const workers = Math.min(parallelReads, Math.ceil((total - pageSize) / pageSize));
  try {
    await Promise.all(Array.from({ length: workers }, () => read()));
  } catch (error) {
    failed = true;
    throw error;
  }
  return data;
}
