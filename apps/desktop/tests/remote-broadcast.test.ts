import { expect, test, vi } from "vitest";
import { coalesceBroadcast } from "../src/lib/remote-broadcast";

test("the first workspace snapshot bypasses the update delay and stays coalesced", async () => {
  vi.useFakeTimers();
  const send = vi.fn().mockResolvedValue(undefined);
  const broadcast = coalesceBroadcast(send);
  try {
    broadcast.schedule();
    broadcast.schedule(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(750);
    expect(send).toHaveBeenCalledOnce();
  } finally {
    broadcast.cancel();
    vi.useRealTimers();
  }
});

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

test("a blocked send from a disconnected peer cannot delay the next peer's first snapshot", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const send = vi.fn().mockImplementationOnce(() => new Promise<void>((done) => (finish = done)));
  const broadcast = coalesceBroadcast(send, 10);
  try {
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(10);
    broadcast.cancel();
    broadcast.negotiate(true);
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(10);
    expect(send.mock.calls).toEqual([[undefined], ["1"]]);
    finish();
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(10);
    expect(send).toHaveBeenCalledTimes(2);
    broadcast.confirm("1");
    await vi.advanceTimersByTimeAsync(10);
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    finish();
    broadcast.cancel();
    vi.useRealTimers();
  }
});

test("fast local enqueue cannot outrun a slow receiver and only the latest successor is sent", async () => {
  vi.useFakeTimers();
  let revision = 0;
  const sent: { revision: number; id?: string }[] = [];
  const broadcast = coalesceBroadcast(async (id) => {
    sent.push({ revision, id });
  });
  try {
    broadcast.negotiate(true);
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(750);
    for (revision = 1; revision <= 100; revision++) {
      broadcast.schedule();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(sent).toHaveLength(1);
    broadcast.confirm("unrelated receipt");
    await vi.advanceTimersByTimeAsync(750);
    expect(sent).toHaveLength(1);
    broadcast.confirm(sent[0].id!);
    await vi.advanceTimersByTimeAsync(750);
    expect(sent).toEqual([
      { revision: 0, id: "1" },
      { revision: 101, id: "2" },
    ]);
  } finally {
    broadcast.cancel();
    vi.useRealTimers();
  }
});

test("a receiver may acknowledge before the local enqueue promise completes", async () => {
  vi.useFakeTimers();
  const sent: string[] = [];
  const broadcast = coalesceBroadcast(async (id) => {
    sent.push(id!);
    broadcast.confirm(id!);
  });
  try {
    broadcast.negotiate(true);
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(750);
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(750);
    expect(sent).toEqual(["1", "2"]);
  } finally {
    broadcast.cancel();
    vi.useRealTimers();
  }
});

test("a missing acknowledgement retries the latest state and old receipts cannot release its successor", async () => {
  vi.useFakeTimers();
  const sent: string[] = [];
  const broadcast = coalesceBroadcast(
    async (id) => {
      sent.push(id!);
    },
    10,
    1000,
  );
  try {
    broadcast.negotiate(true);
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(1010);
    expect(sent).toEqual(["1", "2"]);
    broadcast.schedule();
    broadcast.confirm("1");
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toHaveLength(2);
    broadcast.confirm("2");
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toEqual(["1", "2", "3"]);
  } finally {
    broadcast.cancel();
    vi.useRealTimers();
  }
});

test("disconnect invalidates old confirmations and negotiates compatibility for the new peer", async () => {
  vi.useFakeTimers();
  const sent: (string | undefined)[] = [];
  const broadcast = coalesceBroadcast(async (id) => {
    sent.push(id);
  }, 10);
  try {
    broadcast.negotiate(true);
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(10);
    broadcast.cancel();
    broadcast.negotiate(false);
    broadcast.schedule();
    broadcast.confirm("1");
    await vi.advanceTimersByTimeAsync(10);
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toEqual(["1", undefined, undefined]);
  } finally {
    broadcast.cancel();
    vi.useRealTimers();
  }
});

test("a failed local enqueue keeps the latest snapshot pending and releases its obsolete receipt", async () => {
  vi.useFakeTimers();
  const send = vi
    .fn()
    .mockRejectedValueOnce(Error("temporary queue failure"))
    .mockResolvedValue(undefined);
  const broadcast = coalesceBroadcast(send, 10, 1000);
  try {
    broadcast.negotiate(true);
    broadcast.schedule();
    await vi.advanceTimersByTimeAsync(20);
    expect(send.mock.calls).toEqual([["1"], ["2"]]);
    broadcast.confirm("1");
    await vi.advanceTimersByTimeAsync(10);
    expect(send).toHaveBeenCalledTimes(2);
    broadcast.confirm("2");
  } finally {
    broadcast.cancel();
    vi.useRealTimers();
  }
});
