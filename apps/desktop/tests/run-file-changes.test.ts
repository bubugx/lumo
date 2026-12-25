import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runFileChanges, watchGitChanges } from "../src/lib/run-file-changes";

const { call, listen, listeners } = vi.hoisted(() => {
  const listeners = new Set<(event: { payload: { cwd: string } }) => Promise<void>>();
  return {
    call: vi.fn(),
    listeners,
    listen: vi.fn(
      async (_event: string, listener: typeof listeners extends Set<infer T> ? T : never) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    ),
  };
});
vi.mock("../src/lib/bridge", () => ({ call, desktop: true }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

beforeEach(() => {
  vi.useFakeTimers();
  call.mockReset();
  listen.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

const snapshot = (stamp: string) => ({
  branch: "main",
  files: [{ path: "dirty.ts", stamp, fingerprint: "hash", status: "M" }],
});
const observed = (cwd: string) =>
  Promise.all([...listeners].map((notify) => notify({ payload: { cwd } })));

it("reads once per changed workspace and compares each run's own baseline", async () => {
  call.mockResolvedValueOnce(snapshot("old")).mockResolvedValue(snapshot("new"));
  const a = vi.fn(),
    b = vi.fn(),
    other = vi.fn(),
    panel = vi.fn();
  const offA = await (await runFileChanges("/repo")).watch(a);
  const offB = await (await runFileChanges("/repo")).watch(b);
  const offPanel = await watchGitChanges("/repo", panel);
  const offOther = await (await runFileChanges("/other")).watch(other);
  try {
    expect(listen).toHaveBeenCalledTimes(2);
    expect(listen).toHaveBeenCalledWith("git-changes-observed", expect.any(Function));
    call.mockClear();
    await vi.advanceTimersByTimeAsync(60000);
    expect(call).not.toHaveBeenCalled();

    await observed("/repo");
    expect(call).toHaveBeenCalledExactlyOnceWith("git_changes", { cwd: "/repo", cachedOnly: true });
    expect(a).toHaveBeenCalledWith([{ path: "dirty.ts", status: "M" }]);
    expect(b).toHaveBeenCalledWith([]);
    expect(panel).toHaveBeenCalledWith(snapshot("new"));
    expect(other).not.toHaveBeenCalled();
  } finally {
    offA?.();
    offB?.();
    offPanel?.();
    offOther?.();
  }
  expect(listeners.size).toBe(0);
});

it("captures a fresh final result after a failed baseline without starting a watcher", async () => {
  call.mockRejectedValueOnce(Error("no baseline")).mockResolvedValue(snapshot("final"));
  const run = await runFileChanges("/repo");
  expect(run.watch(vi.fn())).toBeUndefined();
  expect(listen).not.toHaveBeenCalled();
  expect(await run.finish()).toEqual([{ path: "dirty.ts", status: "M" }]);
  expect(call).toHaveBeenLastCalledWith("git_changes", { cwd: "/repo", fresh: true });
});

it("drops a preview in flight for a completed run and follows a newer observed change", async () => {
  call.mockResolvedValue(snapshot("a"));
  const run = await runFileChanges("/repo");
  const a = vi.fn(),
    b = vi.fn();
  const offA = await run.watch(a);
  let release!: (value: ReturnType<typeof snapshot>) => void;
  call.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const first = observed("/repo");
  const second = await runFileChanges("/repo");
  const offB = await second.watch(b);
  offA?.();
  try {
    call.mockResolvedValueOnce(snapshot("final"));
    expect(await run.finish()).toEqual([{ path: "dirty.ts", status: "M" }]);
    expect(call).toHaveBeenLastCalledWith("git_changes", { cwd: "/repo", fresh: true });

    call.mockResolvedValueOnce(snapshot("next"));
    await observed("/repo");
    release(snapshot("stale"));
    await first;
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledExactlyOnceWith([{ path: "dirty.ts", status: "M" }]);
  } finally {
    offB?.();
  }
});

it("keeps the final capture when the native change subscription is unavailable", async () => {
  listen.mockRejectedValueOnce(Error("event pipe failed"));
  call.mockResolvedValueOnce(snapshot("old")).mockResolvedValue(snapshot("new"));
  const run = await runFileChanges("/repo");
  expect(await run.watch(vi.fn())).toBeUndefined();
  expect(await run.finish()).toEqual([{ path: "dirty.ts", status: "M" }]);

  const off = await watchGitChanges("/repo", vi.fn());
  expect(off).toBeTypeOf("function");
  off?.();
});

it("does not scan for a delayed observation whose cached result was evicted", async () => {
  call.mockResolvedValue(null);
  const update = vi.fn();
  const off = await watchGitChanges("/repo", update);
  try {
    await observed("/repo");
    expect(call).toHaveBeenCalledExactlyOnceWith("git_changes", { cwd: "/repo", cachedOnly: true });
    expect(update).not.toHaveBeenCalled();
  } finally {
    off?.();
  }
});
