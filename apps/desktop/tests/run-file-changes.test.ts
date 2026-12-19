import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runFileChanges } from "../src/lib/run-file-changes";

const call = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/bridge", () => ({ call }));

beforeEach(() => {
  vi.useFakeTimers();
  call.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

const snapshot = (stamp: string) => ({
  files: [{ path: "dirty.ts", stamp, fingerprint: "hash", status: "M" }],
});

it("shares one scan per directory but compares each run's own dirty files", async () => {
  call.mockResolvedValueOnce(snapshot("old")).mockResolvedValue(snapshot("new"));
  const a = vi.fn(),
    b = vi.fn(),
    other = vi.fn();
  const offA = (await runFileChanges("/repo")).watch(a);
  await vi.advanceTimersByTimeAsync(1500);
  const offB = (await runFileChanges("/repo")).watch(b);
  const others = await Promise.all(Array.from({ length: 3 }, () => runFileChanges("/repo")));
  const stopOthers = others.map((run) => run.watch(vi.fn()));
  const offOther = (await runFileChanges("/other")).watch(other);
  call.mockClear();
  await vi.advanceTimersByTimeAsync(60000);
  expect(call.mock.calls.filter(([, args]) => args.cwd === "/repo")).toHaveLength(15);
  expect(call.mock.calls.filter(([, args]) => args.cwd === "/other")).toHaveLength(15);
  expect(a).toHaveBeenCalledWith([{ path: "dirty.ts", status: "M" }]);
  expect(b).toHaveBeenCalledWith([]);
  expect(other).toHaveBeenCalledWith([]);
  offA!();
  offB!();
  for (const stop of stopOthers) stop!();
  offOther!();
  expect(vi.getTimerCount()).toBe(0);
});

it("falls back to a final capture after a failed baseline without starting a poll", async () => {
  call.mockRejectedValueOnce(Error("no baseline")).mockResolvedValue(snapshot("final"));
  const run = await runFileChanges("/repo");
  expect(run.watch(vi.fn())).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
  expect(await run.finish()).toEqual([{ path: "dirty.ts", status: "M" }]);
});

it("a slow poll cannot overwrite a final read or publish to a run that joined later", async () => {
  call.mockResolvedValue(snapshot("a"));
  const run = await runFileChanges("/repo");
  const a = vi.fn(),
    b = vi.fn();
  const offA = run.watch(a);
  let release!: (value: ReturnType<typeof snapshot>) => void;
  call.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  await vi.advanceTimersByTimeAsync(12000);
  expect(call).toHaveBeenCalledTimes(2);
  const second = await runFileChanges("/repo");
  const offB = second.watch(b);
  offA!();
  call.mockResolvedValueOnce(snapshot("final"));
  expect(await run.finish()).toEqual([{ path: "dirty.ts", status: "M" }]);
  release(snapshot("stale"));
  await vi.advanceTimersByTimeAsync(1);
  expect(a).not.toHaveBeenCalled();
  expect(b).not.toHaveBeenCalled();
  call.mockRejectedValueOnce(Error("busy"));
  await vi.advanceTimersByTimeAsync(8000);
  expect(b).toHaveBeenCalledTimes(1);
  expect(b).toHaveBeenCalledWith([]);
  offB!();
  expect(vi.getTimerCount()).toBe(0);
});
