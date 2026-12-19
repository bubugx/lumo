import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../src/lib/bridge", () => ({ call: vi.fn() }));
import { call } from "../src/lib/bridge";
import { RemoteMedia } from "../src/lib/remoteMedia";
const mockedCall = vi.mocked(call);
const image = { data: "AAAA".repeat(75_000), mime: "image/png", width: 320, height: 200 };
beforeEach(() => {
  mockedCall.mockReset();
});

test("eight concurrent images decode twice at most in parallel and reuse all pending reads for paging", async () => {
  const media = new RemoteMedia();
  const releases: (() => void)[] = [];
  let active = 0,
    maximum = 0;
  mockedCall.mockImplementation(async () => {
    active++;
    maximum = Math.max(maximum, active);
    await new Promise<void>((resolve) => releases.push(resolve));
    active--;
    return image;
  });
  const save = vi.fn(async () => {});
  const first = Array.from({ length: 8 }, (_, index) =>
    media.page("chat", "message", `image-${index}`, false, true, 0, save),
  );
  // A second consumer joins a pending image instead of starting another save/decode.
  const duplicate = media.page("chat", "message", "image-0", false, true, 0, save);
  for (let index = 0; index < 8; index++) {
    await vi.waitFor(() => expect(releases.length).toBeGreaterThan(index));
    releases[index]();
  }
  const pages = await Promise.all(first);
  expect(await duplicate).toEqual(pages[0]);
  expect(maximum).toBe(2);
  for (const [index, page] of pages.entries()) {
    const tail = await media.page(
      "chat",
      "message",
      `image-${index}`,
      false,
      true,
      page.nextOffset!,
      save,
      page.revision,
    );
    expect(page.data + tail.data).toBe(image.data);
    expect(tail.nextOffset).toBeNull();
  }
  expect(mockedCall).toHaveBeenCalledTimes(8);
  expect(save).toHaveBeenCalledTimes(8);
});

test("expired or evicted page revisions fail instead of assembling a different image", async () => {
  const media = new RemoteMedia(2 * 1024 * 1024, 2);
  mockedCall.mockResolvedValue(image);
  const save = vi.fn(async () => {});
  const first = await media.page("chat", "message", "first", false, false, 0, save);
  await media.page("chat", "message", "second", false, false, 0, save);
  await media.page("chat", "message", "third", false, false, 0, save);
  await expect(
    media.page("chat", "message", "first", false, false, first.nextOffset!, save, first.revision),
  ).rejects.toThrow("已过期");
  expect(mockedCall).toHaveBeenCalledTimes(3);
  const restarted = await media.page("chat", "message", "first", false, false, 0, save);
  expect(restarted.revision).not.toBe(first.revision);
  media.reset();
  await expect(
    media.page("chat", "message", "first", false, false, 196608, save, restarted.revision),
  ).rejects.toThrow("已过期");
});

test("a single result larger than the cache budget remains pageable without repeated decoding", async () => {
  const media = new RemoteMedia(100);
  mockedCall.mockResolvedValue(image);
  const save = vi.fn(async () => {});
  const first = await media.page("chat", "message", "image", false, false, 0, save);
  const tail = await media.page(
    "chat",
    "message",
    "image",
    false,
    false,
    first.nextOffset!,
    save,
    first.revision,
  );
  expect(first.data + tail.data).toBe(image.data);
  expect(mockedCall).toHaveBeenCalledOnce();
});
