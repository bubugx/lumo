import { expect, test, vi } from "vitest";
import { coalesceBroadcast } from "../src/lib/remote-broadcast";

test("bursts send the latest snapshot with one in flight and one coalesced successor", async () => {
  vi.useFakeTimers();
  let revision = 0;
  let finish!: () => void;
  const sent: number[] = [];
  const broadcast = coalesceBroadcast(async () => {
    sent.push(revision);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  try {
    for (revision = 0; revision < 100; revision++) broadcast.schedule();
    await vi.advanceTimersByTimeAsync(750);
    expect(sent).toEqual([100]);
    for (revision = 100; revision < 1000; revision++) broadcast.schedule();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toEqual([100]);
    finish();
    await vi.advanceTimersByTimeAsync(750);
    expect(sent).toEqual([100, 1000]);
    finish();
    await vi.advanceTimersByTimeAsync(750);
    expect(sent).toEqual([100, 1000]);
  } finally {
    broadcast.cancel();
    vi.useRealTimers();
  }
});

test("disconnect cancels a scheduled snapshot and pending changes behind a blocked send", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const send = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const broadcast = coalesceBroadcast(send);
  try {
    broadcast.schedule();
    broadcast.cancel();
    await vi.advanceTimersByTimeAsync(750);
    expect(send).not.toHaveBeenCalled();
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(750);
    broadcast.schedule();
    broadcast.cancel();
    finish();
    await vi.advanceTimersByTimeAsync(750);
    expect(send).toHaveBeenCalledOnce();
  } finally {
    broadcast.cancel();
    vi.useRealTimers();
  }
});
