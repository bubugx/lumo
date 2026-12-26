import { localize } from "./mobile-copy";
import { RemoteConnectionError } from "@lumo/protocol/device-channel";
import type { ConnectionState } from "@lumo/protocol/remote-types";

export type MessageImageScope = {
  deviceId: string;
  sessionId: string;
  messageId: string;
  reference: string;
  attachment: boolean;
  thumbnail: boolean;
  version?: string;
};
type ImagePage = {
  data: string;
  mime: string;
  nextOffset: number | null;
  revision?: string;
};
type ReadImage = (deviceId: string, args: Record<string, unknown>) => Promise<ImagePage>;
type PendingImage = {
  scope: MessageImageScope;
  promise: Promise<string>;
  consumers: number;
  keep: boolean;
  started: boolean;
  cancelled: boolean;
  done: boolean;
  run: () => Promise<void>;
  cancel: () => void;
};
const cancelled = () => {
  const error = Error(localize("图片读取已取消", "Image load canceled"));
  error.name = "AbortError";
  return error;
};

/** Keep image reads private and bounded, including requests waiting for a slot.
 * A conversation can mount many images at once after opening or reconnecting. */
export function createMessageImageCache(
  maxBytes = 16 * 1024 * 1024,
  concurrency = 2,
  ttl = 60_000,
) {
  const images = new Map<
    string,
    { scope: MessageImageScope; url: string; bytes: number; expires: number }
  >();
  const pending = new Map<string, PendingImage>();
  const generations = new Map<string, number>();
  const queue: PendingImage[] = [];
  let bytes = 0,
    active = 0;
  const key = (scope: MessageImageScope) =>
    JSON.stringify([
      scope.deviceId,
      scope.sessionId,
      scope.messageId,
      scope.reference,
      scope.attachment,
      scope.thumbnail,
      scope.version,
    ]);
  const drop = (id: string) => {
    const image = images.get(id);
    if (image) bytes -= image.bytes;
    images.delete(id);
  };
  const drain = () => {
    while (active < concurrency && queue.length) {
      const image = queue.shift()!;
      image.started = true;
      active++;
      void image.run().finally(() => {
        active--;
        drain();
      });
    }
  };
  const clearDevice = (deviceId: string) => {
    generations.set(deviceId, (generations.get(deviceId) || 0) + 1);
    for (const [id, image] of images) if (image.scope.deviceId === deviceId) drop(id);
    for (const image of pending.values()) if (image.scope.deviceId === deviceId) image.cancel();
  };
  const consume = (image: PendingImage, signal?: AbortSignal) => {
    if (!signal) {
      image.keep = true;
      return image.promise;
    }
    if (signal.aborted) {
      if (!image.keep && !image.consumers) image.cancel();
      return Promise.reject<string>(cancelled());
    }
    image.consumers++;
    return new Promise<string>((resolve, reject) => {
      let finished = false;
      const finish = (error?: unknown, value?: string) => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", abort);
        image.consumers--;
        if (error) reject(error);
        else resolve(value!);
        if (!image.keep && !image.consumers) image.cancel();
      };
      const abort = () => finish(cancelled());
      signal.addEventListener("abort", abort);
      image.promise.then(
        (value) => finish(undefined, value),
        (error) => finish(error),
      );
    });
  };
  return {
    invalidate(scope: MessageImageScope) {
      drop(key(scope));
    },
    load(scope: MessageImageScope, read: ReadImage, signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject<string>(cancelled());
      const id = key(scope);
      for (const [cachedId, image] of images) if (image.expires <= Date.now()) drop(cachedId);
      const cached = images.get(id);
      if (cached) {
        images.delete(id);
        images.set(id, cached);
        return Promise.resolve(cached.url);
      }
      const existing = pending.get(id);
      if (existing) return consume(existing, signal);
      if (pending.size >= 128)
        return Promise.reject<string>(
          Error(localize("图片读取繁忙，请稍后重试", "Image loading is busy. Try again shortly.")),
        );
      const generation = generations.get(scope.deviceId) || 0;
      const check = () => {
        if ((generations.get(scope.deviceId) || 0) !== generation)
          throw Error(
            localize(
              "电脑授权已变化，请重新读取图片",
              "Computer authorization changed. Reload the image.",
            ),
          );
        if (image.cancelled) throw cancelled();
      };
      let resolve!: (value: string) => void, reject!: (error: unknown) => void;
      const promise = new Promise<string>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      const image: PendingImage = {
        scope,
        promise,
        consumers: 0,
        keep: false,
        started: false,
        cancelled: false,
        done: false,
        run: async () => {
          try {
            let data = "",
              offset = 0,
              revision: string | undefined;
            for (let page = 0; page < 128; page++) {
              check();
              const args = {
                sessionId: scope.sessionId,
                messageId: scope.messageId,
                reference: scope.reference,
                attachment: scope.attachment,
                thumbnail: scope.thumbnail,
                offset,
                ...(revision ? { revision } : {}),
              };
              let result: ImagePage;
              try {
                result = await read(scope.deviceId, args);
              } catch (error) {
                // Reads are idempotent. Retry one interrupted page without
                // refetching or concatenating the pages already received.
                if (
                  !(error instanceof RemoteConnectionError) ||
                  !["disconnected", "timeout"].includes(error.code)
                )
                  throw error;
                check();
                result = await read(scope.deviceId, args);
              }
              check();
              if (
                result.mime !== "image/png" ||
                typeof result.data !== "string" ||
                !result.data.length ||
                result.data.length > 196608 ||
                !/^[A-Za-z0-9+/]*={0,2}$/.test(result.data)
              )
                throw Error(
                  localize("图片数据无效，请重新加载", "Invalid image data. Reload the image."),
                );
              if (page && result.revision !== revision)
                throw Error(localize("图片已更新，请重新加载", "The image changed. Reload it."));
              revision = result.revision;
              data += result.data;
              if (data.length > 24 * 1024 * 1024)
                throw Error(localize("图片过大，无法预览", "This image is too large to preview"));
              if (result.nextOffset === null) {
                const url = `data:image/png;base64,${data}`;
                const size = 2 * (id.length + url.length);
                if (size <= maxBytes) {
                  while (images.size && (bytes + size > maxBytes || images.size >= 64))
                    drop(images.keys().next().value!);
                  images.set(id, { scope, url, bytes: size, expires: Date.now() + ttl });
                  bytes += size;
                }
                resolve(url);
                return;
              }
              if (
                !Number.isSafeInteger(result.nextOffset) ||
                result.nextOffset !== offset + result.data.length
              )
                throw Error(
                  localize("图片读取中断，请重新加载", "Image loading was interrupted. Reload it."),
                );
              offset = result.nextOffset;
            }
            throw Error(localize("图片过大，无法预览", "This image is too large to preview"));
          } catch (error) {
            reject(error);
          } finally {
            image.done = true;
            if (pending.get(id)?.promise === promise) pending.delete(id);
          }
        },
        cancel: () => {
          if (image.done) return;
          image.cancelled = true;
          if (pending.get(id) === image) pending.delete(id);
          if (!image.started) {
            const index = queue.indexOf(image);
            if (index >= 0) queue.splice(index, 1);
            image.done = true;
            reject(
              (generations.get(scope.deviceId) || 0) !== generation
                ? Error(
                    localize(
                      "电脑授权已变化，请重新读取图片",
                      "Computer authorization changed. Reload the image.",
                    ),
                  )
                : cancelled(),
            );
          }
        },
      };
      pending.set(id, image);
      const result = consume(image, signal);
      queue.push(image);
      drain();
      return result;
    },
    reconcile(state: ConnectionState) {
      const devices = new Set([
        ...[...images.values()].map((image) => image.scope.deviceId),
        ...[...pending.values()].map((image) => image.scope.deviceId),
      ]);
      for (const id of devices) {
        const device = state.devices?.find((device) => device.id === id);
        if (
          !device ||
          device.authorized === false ||
          (state.activeDeviceId === id && state.authorization === "revoked")
        )
          clearDevice(id);
      }
    },
    clearDevice,
  };
}

export const messageImageCache = createMessageImageCache();
