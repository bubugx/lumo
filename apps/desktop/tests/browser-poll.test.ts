import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pollBrowser } from "../src/lib/browser-poll";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("does not pile up native syncs while WebKit is busy, including on focus", async () => {
  const pending = Promise.withResolvers<void>();
  const poll = vi.fn(async () => {});
  poll.mockReturnValueOnce(pending.promise);
  const polling = pollBrowser(poll, 500, () => true);
  await vi.advanceTimersByTimeAsync(2000);
  polling.wake();
  expect(poll).toHaveBeenCalledTimes(1);

  pending.resolve();
  await vi.advanceTimersByTimeAsync(500);
  expect(poll).toHaveBeenCalledTimes(2);
  polling.stop();
  await vi.advanceTimersByTimeAsync(2000);
  expect(poll).toHaveBeenCalledTimes(2);
});

it("backs off failed frames and refreshes immediately on return to a visible tab", async () => {
  let visible = true;
  const poll = vi.fn(async () => {});
  poll.mockRejectedValueOnce(Error("timeout")).mockRejectedValueOnce(Error("timeout"));
  const polling = pollBrowser(poll, 1000, () => visible);
  await vi.advanceTimersByTimeAsync(1999);
  expect(poll).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(poll).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3999);
  expect(poll).toHaveBeenCalledTimes(2);

  visible = false;
  polling.wake();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(poll).toHaveBeenCalledTimes(2);
  visible = true;
  polling.wake();
  expect(poll).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1000);
  expect(poll).toHaveBeenCalledTimes(4);
  polling.stop();
});
