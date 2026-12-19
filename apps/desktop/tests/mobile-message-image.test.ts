import { expect, test, vi } from "vitest";
import { RemoteConnectionError } from "@lumo/protocol/device-channel";
import { createMessageImageCache, type MessageImageScope } from "../../mobile/message-image-cache";

const scope: MessageImageScope = {
  deviceId: "computer",
  sessionId: "chat",
  messageId: "message",
  reference: "picture",
  attachment: false,
  thumbnail: true,
  version: "v1",
};
const page = { data: "aGVsbG8=", mime: "image/png", nextOffset: null, revision: "image:1" };

test("image mounts share reads and bound concurrent host work before request timers start", async () => {
  const cache = createMessageImageCache();
  const releases: (() => void)[] = [];
  let active = 0,
    maximum = 0;
  const read = vi.fn(async () => {
    active++;
    maximum = Math.max(maximum, active);
    await new Promise<void>((resolve) => releases.push(resolve));
    active--;
    return page;
  });
  const first = cache.load(scope, read);
  expect(cache.load(scope, read)).toBe(first);
  const loads = [first];
  for (let index = 1; index < 8; index++)
    loads.push(cache.load({ ...scope, reference: `picture-${index}` }, read));
  expect(read).toHaveBeenCalledTimes(2);
  for (let index = 0; index < 8; index++) {
    await vi.waitFor(() => expect(releases.length).toBeGreaterThan(index));
    releases[index]();
  }
  expect(await Promise.all(loads)).toEqual(Array(8).fill(`data:image/png;base64,${page.data}`));
  expect(maximum).toBe(2);
  expect(await cache.load(scope, read)).toBe(`data:image/png;base64,${page.data}`);
  expect(read).toHaveBeenCalledTimes(8);
});

test("paged image reads pin their device and retry only the interrupted page", async () => {
  const cache = createMessageImageCache();
  const data = Buffer.alloc(300_000, 42).toString("base64");
  let interrupted = false;
  const read = vi.fn(async (deviceId: string, args: Record<string, unknown>) => {
    expect(deviceId).toBe("computer");
    const offset = Number(args.offset);
    if (offset === 196608 && !interrupted) {
      interrupted = true;
      throw new RemoteConnectionError("timeout", "电脑响应超时，请重试");
    }
    if (offset) expect(args.revision).toBe("image:1");
    const end = Math.min(data.length, offset + 196608);
    return { ...page, data: data.slice(offset, end), nextOffset: end < data.length ? end : null };
  });
  const url = await cache.load(scope, read);
  expect(url).toBe(`data:image/png;base64,${data}`);
  expect(Buffer.from(url.split(",")[1], "base64")).toEqual(Buffer.alloc(300_000, 42));
  expect(read.mock.calls.map(([, args]) => args.offset)).toEqual([0, 196608, 196608, 393216]);
});

test("changed revisions and malformed offsets fail without caching partial images", async () => {
  const cache = createMessageImageCache();
  let reads = 0;
  await expect(
    cache.load(scope, async () => {
      reads++;
      return reads === 1
        ? { ...page, data: "AAAA", nextOffset: 4 }
        : { ...page, revision: "image:2" };
    }),
  ).rejects.toThrow("图片已更新");
  await expect(cache.load(scope, async () => ({ ...page, nextOffset: 1 }))).rejects.toThrow(
    "图片读取中断",
  );
  expect(await cache.load(scope, async () => page)).toBe(`data:image/png;base64,${page.data}`);
});

test("authorization changes cancel queued image reads and reject late private cache writes", async () => {
  const cache = createMessageImageCache(1024, 1);
  let release!: () => void;
  const first = cache.load(
    scope,
    () =>
      new Promise<typeof page>((resolve) => {
        release = () => resolve(page);
      }),
  );
  const read = vi.fn(async () => page);
  const queued = cache.load({ ...scope, reference: "queued" }, read);
  const results = Promise.allSettled([first, queued]);
  cache.reconcile({
    status: "offline",
    authorization: "revoked",
    activeDeviceId: "computer",
    devices: [{ id: "computer", name: "电脑", authorized: false, status: "offline" }],
    error: "",
    snapshot: { sessions: [], agents: [], workspaces: [], updated: 0 },
  });
  release();
  for (const result of await results) {
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") expect(result.reason.message).toContain("授权已变化");
  }
  expect(read).not.toHaveBeenCalled();
  expect(await cache.load(scope, read)).toBe(`data:image/png;base64,${page.data}`);
  expect(read).toHaveBeenCalledOnce();
});

test("image cache separates source versions, devices and preview sizes, and expires bounded entries", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  try {
    const cache = createMessageImageCache(1000, 2, 100);
    const read = vi.fn(async () => ({ ...page, data: "AAAA".repeat(50) }));
    await cache.load(scope, read);
    await cache.load(scope, read);
    expect(read).toHaveBeenCalledOnce();
    for (const change of [
      { version: "v2" },
      { deviceId: "other" },
      { thumbnail: false },
      { reference: "other" },
    ])
      await cache.load({ ...scope, ...change }, read);
    expect(read).toHaveBeenCalledTimes(5);
    await cache.load(scope, read);
    expect(read).toHaveBeenCalledTimes(6);
    now.mockReturnValue(1101);
    await cache.load(scope, read);
    expect(read).toHaveBeenCalledTimes(7);
    cache.invalidate(scope);
    await cache.load(scope, read);
    expect(read).toHaveBeenCalledTimes(8);
  } finally {
    now.mockRestore();
  }
});

test("permanent image failures remain retryable by the user without an automatic retry loop", async () => {
  const cache = createMessageImageCache();
  const read = vi.fn(async () => {
    throw new RemoteConnectionError("authorization", "电脑授权已失效");
  });
  await expect(cache.load(scope, read)).rejects.toThrow("授权已失效");
  expect(read).toHaveBeenCalledOnce();
  expect(await cache.load(scope, async () => page)).toContain(page.data);
});

test("leaving a conversation cancels its queued images while shared consumers keep their read", async () => {
  const cache = createMessageImageCache(1024, 1);
  let release!: () => void;
  const first = new AbortController();
  const second = new AbortController();
  const read = vi.fn(
    () =>
      new Promise<typeof page>((resolve) => {
        release = () => resolve(page);
      }),
  );
  const sharedA = cache.load(scope, read, first.signal);
  const sharedB = cache.load(scope, read, second.signal);
  const cancelledReads: Promise<string>[] = [];
  const cancelQueued = new AbortController();
  const queuedRead = vi.fn(async () => page);
  for (let index = 0; index < 50; index++)
    cancelledReads.push(
      cache.load({ ...scope, reference: `old-${index}` }, queuedRead, cancelQueued.signal),
    );
  const cancelledResults = Promise.allSettled([sharedA, ...cancelledReads]);
  first.abort();
  cancelQueued.abort();
  const current = cache.load({ ...scope, reference: "current" }, queuedRead);
  release();
  expect(await sharedB).toContain(page.data);
  expect(await current).toContain(page.data);
  for (const result of await cancelledResults) {
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") expect(result.reason.name).toBe("AbortError");
  }
  expect(read).toHaveBeenCalledOnce();
  expect(queuedRead).toHaveBeenCalledOnce();
});

test("cancelled images stop before the next page and cannot revive a late cache entry", async () => {
  const cache = createMessageImageCache();
  const controller = new AbortController();
  let release!: () => void;
  const read = vi.fn(
    () =>
      new Promise<typeof page>((resolve) => {
        release = () => resolve({ ...page, nextOffset: page.data.length });
      }),
  );
  const result = cache.load(scope, read, controller.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  release();
  await rejected;
  expect(read).toHaveBeenCalledOnce();
  const freshRead = vi.fn(async () => page);
  expect(await cache.load(scope, freshRead)).toContain(page.data);
  expect(freshRead).toHaveBeenCalledOnce();
});
