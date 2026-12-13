import { call } from "./bridge";

type Image = { data: string; mime: string; width: number; height: number };
// Large images travel in bounded encrypted responses, never in live snapshots.
// Retain only four short-lived results so chunk requests do not decode repeatedly.
export class RemoteMedia {
  private images = new Map<string, { expires: number; value: Promise<Image> }>();
  reset() {
    this.images.clear();
  }
  async page(
    sessionId: string,
    messageId: string,
    reference: string,
    attachment: boolean,
    thumbnail: boolean,
    offset: number,
    save: () => Promise<unknown>,
  ) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 24 * 1024 * 1024)
      throw Error("图片范围无效");
    const key = JSON.stringify([sessionId, messageId, reference, attachment, thumbnail]);
    for (const [id, image] of this.images) if (image.expires < Date.now()) this.images.delete(id);
    let cached = this.images.get(key);
    if (!cached) {
      if (this.images.size >= 4) this.images.delete(this.images.keys().next().value!);
      const value = save().then(() =>
        call<Image>("read_message_image", {
          sessionId,
          messageId,
          reference,
          attachment,
          thumbnail,
        }),
      );
      cached = { expires: Date.now() + 60000, value };
      this.images.set(key, cached);
      value.catch(() => {
        if (this.images.get(key)?.value === value) this.images.delete(key);
      });
    }
    const image = await cached.value;
    if (offset > image.data.length) throw Error("图片范围无效");
    const end = Math.min(image.data.length, offset + 196608);
    return {
      ...image,
      data: image.data.slice(offset, end),
      nextOffset: end < image.data.length ? end : null,
    };
  }
}
