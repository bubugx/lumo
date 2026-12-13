import type { Attachment } from "./types";

const MAX_FILE = 20 * 1024 * 1024;
const MAX_TOTAL = 50 * 1024 * 1024;
type Upload = {
  name: string;
  size: number;
  received: number;
  parts: string[];
  expires: number;
  finishing?: boolean;
};

// References are scoped to one approved connection; mobile never supplies desktop paths.
export class RemoteUploads {
  private pending = new Map<string, Upload>();
  private ready = new Map<string, Attachment>();
  constructor(private save: (name: string, data: string) => Promise<Attachment>) {}
  reset() {
    this.pending.clear();
    this.ready.clear();
  }
  begin(name: unknown, size: unknown) {
    for (const [id, upload] of this.pending)
      if (upload.expires < Date.now()) this.pending.delete(id);
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 255 ||
      // eslint-disable-next-line no-control-regex -- Reject control characters at the input boundary.
      /[/\\\x00-\x1f]/.test(name) ||
      name === "." ||
      name === ".."
    )
      throw new Error("文件名无效");
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > MAX_FILE)
      throw new Error("单个附件不能超过 20 MB");
    if (this.pending.size >= 2 || this.ready.size + this.pending.size >= 12)
      throw new Error("每次最多选择 12 个附件");
    const total =
      [...this.pending.values()].reduce((n, file) => n + file.size, 0) +
      [...this.ready.values()].reduce((n, file) => n + file.size, 0);
    if (total + size > MAX_TOTAL) throw new Error("附件总大小不能超过 50 MB");
    const id = crypto.randomUUID();
    this.pending.set(id, {
      name,
      size,
      received: 0,
      parts: [],
      expires: Date.now() + 10 * 60 * 1000,
    });
    return { id };
  }
  chunk(id: string, offset: unknown, data: unknown) {
    const upload = this.pending.get(id);
    if (!upload || upload.finishing || upload.expires < Date.now())
      throw new Error("文件传输已失效，请重新选择");
    if (
      offset !== upload.received ||
      typeof data !== "string" ||
      data.length === 0 ||
      data.length > 262144 ||
      data.length % 4 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
    )
      throw new Error("文件分块顺序或内容无效");
    const size = atob(data).length;
    if (
      upload.received + size > upload.size ||
      (upload.received + size < upload.size && size % 3 !== 0)
    )
      throw new Error("文件大小与声明不一致");
    upload.parts.push(data);
    upload.received += size;
    return { received: upload.received };
  }
  async finish(id: string) {
    const upload = this.pending.get(id);
    if (
      !upload ||
      upload.finishing ||
      upload.received !== upload.size ||
      upload.expires < Date.now()
    )
      throw new Error("文件尚未完整传输");
    upload.finishing = true;
    try {
      const file = await this.save(upload.name, upload.parts.join(""));
      if (this.pending.get(id) !== upload) throw new Error("连接已重置，请重新选择文件");
      this.ready.set(id, file);
      return { id, name: file.name, size: file.size, mime: file.mime };
    } finally {
      this.pending.delete(id);
    }
  }
  remove(id: string) {
    this.pending.delete(id);
    this.ready.delete(id);
    return { ok: true };
  }
  files(ids: unknown) {
    if (
      !Array.isArray(ids) ||
      ids.length > 12 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || !this.ready.has(id))
    )
      throw new Error("附件已失效，请重新选择文件");
    return ids.map((id) => this.ready.get(id)!);
  }
}
