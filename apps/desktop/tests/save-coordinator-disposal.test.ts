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
