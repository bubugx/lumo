import { call } from "./bridge";

type Image = { data: string; mime: string; width: number; height: number };
// Large images travel in bounded encrypted responses, never in live snapshots.
// Keep pending decodes until they finish and retain completed pages by bytes.
// Evicting an in-flight read made conversations with five images decode again
// for every page, amplifying the save/decode load on a busy host.
export class RemoteMedia {
  private images = new Map<
    string,
    { expires: number; value: Promise<Image>; bytes: number; revision: string; pending: boolean }
  >();
  private revision = 0;
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(
    private maxBytes = 32 * 1024 * 1024,
    private maxEntries = 32,
  ) {}
  reset() {
    this.images.clear();
  }
  private async read(load: () => Promise<Image>) {
    if (this.active >= 2) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      return await load();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
  async page(
    sessionId: string,
    messageId: string,
    reference: string,
    attachment: boolean,
    thumbnail: boolean,
    offset: number,
    save: () => Promise<unknown>,
    revision?: string,
  ) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 24 * 1024 * 1024)
      throw Error("图片范围无效");
    const key = JSON.stringify([sessionId, messageId, reference, attachment, thumbnail]);
    for (const [id, image] of this.images)
      if (!image.pending && image.expires < Date.now()) this.images.delete(id);
    let cached = this.images.get(key);
    if (revision && cached?.revision !== revision) throw Error("图片读取已过期，请重新加载");
    if (!cached) {
      if (this.images.size >= 64) throw Error("图片读取繁忙，请稍后重试");
      const value = this.read(async () => {
        await save();
        return call<Image>("read_message_image", {
          sessionId,
          messageId,
          reference,
          attachment,
          thumbnail,
        });
      });
      cached = {
        expires: Date.now() + 60000,
        value,
        bytes: 0,
        revision: String(++this.revision),
        pending: true,
      };
      this.images.set(key, cached);
      value.catch(() => {
        if (this.images.get(key)?.value === value) this.images.delete(key);
      });
    }
    const image = await cached.value;
    cached.pending = false;
    cached.bytes = 2 * image.data.length;
    cached.expires = Date.now() + 60000;
    if (this.images.get(key) === cached) {
      this.images.delete(key);
      this.images.set(key, cached);
      let bytes = [...this.images.values()].reduce((sum, entry) => sum + entry.bytes, 0);
      for (const [id, entry] of this.images) {
        if (bytes <= this.maxBytes && this.images.size <= this.maxEntries) break;
        // Keep the page being served even if its single decoded result exceeds
        // the retention budget; the native decoder has its own fixed limit.
        if (entry.pending || id === key) continue;
        bytes -= entry.bytes;
        this.images.delete(id);
      }
    }
    if (offset > image.data.length) throw Error("图片范围无效");
    const end = Math.min(image.data.length, offset + 196608);
    return {
      ...image,
      data: image.data.slice(offset, end),
      nextOffset: end < image.data.length ? end : null,
      revision: cached.revision,
    };
  }
}
