import { call, desktop } from "./bridge";
import { imageBlobData } from "./visual-annotation";
import { imageEditsPng } from "./image-edits";

export async function copyImage(readPng: () => Promise<Blob>) {
  if (desktop) {
    await call("copy_image_to_clipboard", { data: await imageBlobData(await readPng()) });
    return;
  }
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined")
    throw Error("当前浏览器不支持复制图片");
  // WebKit requires the clipboard call to start during the click. Resolve the pixels afterward.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": readPng() })]);
}

export async function readImagePng(image: HTMLImageElement): Promise<Blob> {
  if (!image.complete) await image.decode();
  if (!image.naturalWidth) throw Error("图片尚未加载");
  return imageEditsPng(image, []);
}

export async function readImageUrlPng(url: string): Promise<Blob> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = url;
  return readImagePng(image);
}

export function externalImageLink(value?: string) {
  if (!value || !/^(?:https?:)?\/\//i.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value, globalThis.document?.baseURI);
  } catch {
    return undefined;
  }
  if (/^(?:localhost|.+\.localhost|127\..*|\[::1\])\.?$/i.test(url.hostname)) return undefined;
  return url.href;
}
