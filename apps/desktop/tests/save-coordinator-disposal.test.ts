import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSaveCoordinator, createScheduledSave } from "../src/lib/save-coordinator";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("cancels a snapshot before its queued write starts and rejects later saves", async () => {
  const write = vi.fn(async () => {});
  const flush = createSaveCoordinator(write);
  expect(flush.dispose).toBeTypeOf("function");

  const saving = flush();
  const cancelled = expect(saving).rejects.toThrow();
  await flush.dispose();
  await cancelled;
  await expect(flush()).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(0);

  expect(write).not.toHaveBeenCalled();
});

it("cancels edit and output deadlines and ignores scheduling after disposal", async () => {
  const write = vi.fn(async () => {});
  const onError = vi.fn();
  const save = createScheduledSave(write, onError);
  expect(save.dispose).toBeTypeOf("function");

  save.schedule(true);
  save.schedule(false);
  await save.dispose();
  await vi.advanceTimersByTimeAsync(25_000);
  save.schedule(false);
  save.schedule(true);
  await vi.advanceTimersByTimeAsync(25_000);
  await expect(save.flush()).rejects.toThrow();

  expect(write).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

it("rejects all obsolete callers while waiting for the active native write to finish", async () => {
  let release!: () => void;
  let state = { revision: 1 };
  const write = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
  const flush = createSaveCoordinator(write, () => state);
  expect(flush.dispose).toBeTypeOf("function");

  const first = flush();
  await Promise.resolve();
  const shared = flush();
  state = { revision: 2 };
  const queued = flush();
  const callers = Promise.allSettled([first, shared, queued]);
  let finished = false;
  const shutdown = flush.dispose().then(() => {
    finished = true;
  });

  const outcomes = await callers;
  expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "rejected", "rejected"]);
  expect(finished).toBe(false);
  expect(write).toHaveBeenCalledTimes(1);

  release();
  await shutdown;
  await vi.advanceTimersByTimeAsync(0);
  expect(finished).toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
});

it("waits for an active native write when no current-state reader was supplied", async () => {
  let release!: () => void;
  const write = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
  const flush = createSaveCoordinator(write);
  const saving = flush();
  await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
  const cancelled = expect(saving).rejects.toThrow();
  let finished = false;
  const shutdown = flush.dispose().then(() => {
    finished = true;
  });

  await cancelled;
  expect(finished).toBe(false);
  release();
  await shutdown;

  expect(finished).toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
});

it("keeps an obsolete automatic save failure out of the current error feedback", async () => {
  let fail!: (error: Error) => void;
  const write = vi.fn(() => new Promise<void>((_resolve, reject) => (fail = reject)));
  const onError = vi.fn();
  const save = createScheduledSave(write, onError);
  expect(save.dispose).toBeTypeOf("function");

  save.schedule(false);
  await vi.advanceTimersByTimeAsync(400);
  expect(write).toHaveBeenCalledTimes(1);
  const shutdown = save.dispose();
  fail(new Error("The obsolete native write failed"));
  await shutdown.catch(() => {});
  await Promise.resolve();

  expect(onError).not.toHaveBeenCalled();
});

it("coalesces automatic retries after a conflict while allowing an immediate explicit save", async () => {
  let conflict = true;
  const write = vi.fn(async () => {
    if (!conflict) return;
    save.deferAutomatic();
    throw new Error("Save conflict");
  });
  const onError = vi.fn();
  const save = createScheduledSave(write, onError);

  save.schedule(false);
  await vi.advanceTimersByTimeAsync(400);
  expect(onError).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 7; i++) {
    save.schedule(false);
    save.schedule(true);
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(write).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(write).toHaveBeenCalledTimes(2);

  conflict = false;
  await save.flush();
  expect(write).toHaveBeenCalledTimes(3);
  save.schedule(false);
  await vi.advanceTimersByTimeAsync(400);
  expect(write).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(write).toHaveBeenCalledTimes(4);
});

it("persists edits made while an explicit save is resolving a deferred conflict", async () => {
  let revision = 1;
  let release!: () => void;
  const snapshots: number[] = [];
  const save = createScheduledSave(async () => {
    snapshots.push(revision);
    if (revision === 1) await new Promise<void>((resolve) => (release = resolve));
  }, vi.fn());

  save.deferAutomatic();
  const saving = save.flush();
  await Promise.resolve();
  revision = 2;
  save.schedule(false);
  save.schedule(true);
  release();
  await saving;
  await vi.advanceTimersByTimeAsync(400);
  expect(snapshots).toEqual([1, 2]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(snapshots).toEqual([1, 2]);
});

it("does not publish the same deferred edit again after a second explicit save", async () => {
  let release!: () => void;
  const write = vi
    .fn(async () => {})
    .mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
  const save = createScheduledSave(write, vi.fn());
  save.deferAutomatic();
  const first = save.flush();
  await Promise.resolve();
  save.schedule(false);
  const second = save.flush();
  release();
  await vi.advanceTimersByTimeAsync(500);
  await Promise.all([first, second]);
  expect(write).toHaveBeenCalledTimes(2);
});
