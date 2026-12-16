import { afterEach, expect, test, vi } from "vitest";
import { UsageReporter, usageMetricsEnabled } from "../src/lib/usage";
import { featureMetrics, type UsageQueue } from "@lumo/usage";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
test("feature counters respect opt-out, batch limits, and reject unrecognized names", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {}),
    reporter = new UsageReporter(send);
  reporter.recordFeature("feature_task");
  reporter.setEnabled(true);
  await Promise.resolve();
  for (const metric of featureMetrics) reporter.recordFeature(metric);
  for (let i = 0; i < 104; i++) reporter.recordFeature("feature_knowledge");
  reporter.recordFeature("private_query" as "feature_task");
  await reporter.flush();
  expect(send).toHaveBeenLastCalledWith(
    {
      launch: 0,
      task_completed: 0,
      task_failed: 0,
      feature_task: 1,
      feature_team: 1,
      feature_schedule: 1,
      feature_plugin: 1,
      feature_knowledge: 100,
    },
    expect.any(String),
  );
  await reporter.flush();
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ feature_knowledge: 5 });
  reporter.setEnabled(false);
  reporter.recordFeature("feature_plugin");
  await vi.advanceTimersByTimeAsync(3000);
  expect(send).toHaveBeenCalledTimes(3);
});
test("new installations opt in by default and an explicit opt-out survives upgrades", () => {
  let value: string | null = null;
  vi.stubGlobal("localStorage", { getItem: () => value });
  expect(usageMetricsEnabled()).toBe(true);
  value = "false";
  expect(usageMetricsEnabled()).toBe(false);
  value = "true";
  expect(usageMetricsEnabled()).toBe(true);
});
test("disabled reporter never sends or accumulates tasks", async () => {
  const send = vi.fn(async () => {}),
    reporter = new UsageReporter(send);
  reporter.record("completed");
  await reporter.flush();
  expect(send).not.toHaveBeenCalled();
  reporter.setEnabled(true);
  expect(send).toHaveBeenCalledWith(
    { launch: 1, task_completed: 0, task_failed: 0 },
    expect.any(String),
  );
  reporter.setEnabled(false);
});
test("task outcomes coalesce promptly and exclude approvals and cancellation", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {}),
    r = new UsageReporter(send);
  r.setEnabled(true);
  await Promise.resolve();
  ["completed", "error", "completed", "cancelled", "approval", "thinking"].forEach((s) =>
    r.record(s),
  );
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).toHaveBeenLastCalledWith(
    { launch: 0, task_completed: 2, task_failed: 1 },
    expect.any(String),
  );
  r.setEnabled(false);
});
test("failed batches retry with the same id and do not consume new pending outcomes", async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error("connection dropped"))
    .mockResolvedValue(undefined);
  const statuses: any[] = [];
  const r = new UsageReporter(send, 600000, { status: (s) => statuses.push(s) });
  r.setEnabled(true);
  await Promise.resolve();
  r.record("completed");
  await r.flush();
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  await r.flush();
  expect(send).toHaveBeenLastCalledWith(
    { launch: 0, task_completed: 1, task_failed: 0 },
    expect.any(String),
  );
  expect(statuses.some((s) => s.phase === "error")).toBe(true);
  expect(statuses.at(-1).phase).toBe("sent");
  r.setEnabled(false);
});
test("aggregate queue survives restart and an ambiguous request retains its batch identity", async () => {
  let queue: UsageQueue | null = null;
  const send = vi.fn(async () => {
    throw new Error("offline");
  });
  const first = new UsageReporter(send, 600000, {
    persist: (q) => {
      queue = q;
    },
  });
  first.setEnabled(true);
  await Promise.resolve();
  first.record("error");
  const saved = structuredClone(queue!);
  first.setEnabled(false);
  const retry = vi.fn(async () => {});
  const next = new UsageReporter(retry, 600000, { initial: saved });
  next.setEnabled(true);
  expect(retry.mock.calls[0]).toEqual(send.mock.calls[0]);
  await Promise.resolve();
  await next.flush();
  expect(retry).toHaveBeenLastCalledWith(
    { launch: 1, task_completed: 0, task_failed: 1 },
    expect.any(String),
  );
  next.setEnabled(false);
});
test("opt-out clears persisted counts and an old in-flight success cannot restore them", async () => {
  let finish = () => {};
  const persist = vi.fn();
  const r = new UsageReporter(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    600000,
    { persist },
  );
  r.setEnabled(true);
  r.record("completed");
  r.setEnabled(false);
  finish();
  await Promise.resolve();
  expect(persist).toHaveBeenLastCalledWith(null);
  expect(r.enabled).toBe(false);
});
test("large batches are split at API limits while preserving remaining counts", async () => {
  const send = vi.fn(async () => {}),
    r = new UsageReporter(send);
  r.setEnabled(true);
  await Promise.resolve();
  for (let i = 0; i < 105; i++) r.record("completed");
  await r.flush();
  expect(send).toHaveBeenLastCalledWith(
    { launch: 0, task_completed: 100, task_failed: 0 },
    expect.any(String),
  );
  await r.flush();
  expect(send).toHaveBeenLastCalledWith(
    { launch: 0, task_completed: 5, task_failed: 0 },
    expect.any(String),
  );
  r.setEnabled(false);
});

test("plugin counters split bounded batches, preserve offline identity and exclude opted-out activity", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {});
  const reporter = new UsageReporter(send);
  reporter.recordPlugin("lumo.git-workspace", "opens");
  reporter.setEnabled(true);
  await Promise.resolve();
  for (let i = 0; i < 105; i++) reporter.recordPlugin("lumo.git-workspace", "opens");
  reporter.recordPlugin("lumo.git-workspace", "tool_completed");
  reporter.recordPlugin("lumo.git-workspace", "tool_failed");
  reporter.recordPlugin("/private/path", "opens");
  await reporter.flush();
  expect(send.mock.calls.at(-1)?.[0].plugins).toEqual([
    { id: "lumo.git-workspace", opens: 100, tool_completed: 1, tool_failed: 1 },
  ]);
  await reporter.flush();
  expect(send.mock.calls.at(-1)?.[0].plugins).toEqual([
    { id: "lumo.git-workspace", opens: 5, tool_completed: 0, tool_failed: 0 },
  ]);
  send.mockRejectedValueOnce(new Error("lost acknowledgement"));
  reporter.recordPlugin("lumo.figma", "tool_failed");
  await reporter.flush();
  const failed = send.mock.calls.at(-1);
  reporter.recordPlugin("lumo.figma", "opens");
  await reporter.flush();
  expect(send.mock.calls.at(-1)).toEqual(failed);
  reporter.setEnabled(false);
  reporter.recordPlugin("lumo.figma", "opens");
  await vi.advanceTimersByTimeAsync(3000);
  expect(send.mock.calls.at(-1)).toEqual(failed);
});

test("native plugin source is acknowledged only after persistence and remains deduplicated after restart", async () => {
  vi.useFakeTimers();
  let saved: UsageQueue | null = null;
  const send = vi.fn(async () => {});
  const persist = (queue) => {
    saved = structuredClone(queue);
  };
  const reporter = new UsageReporter(send, 600000, { persist });
  reporter.setEnabled(true);
  await Promise.resolve();
  const source = {
    id: "native-plugin-batch-123456",
    plugins: [{ id: "lumo.figma", opens: 0, tool_completed: 2, tool_failed: 1 }],
  };
  reporter.acceptPluginBatch(source);
  reporter.acceptPluginBatch(source);
  expect(saved?.pending.plugins?.[0].tool_completed).toBe(2);
  const initial = structuredClone(saved!);
  reporter.setEnabled(false);
  const next = new UsageReporter(send, 600000, { initial, persist });
  next.setEnabled(true);
  await Promise.resolve();
  next.acceptPluginBatch(source);
  expect(next.pluginSourceBatch).toBe(source.id);
  expect(
    send.mock.calls.filter(([metrics]) => metrics.plugins?.[0]?.tool_completed === 2),
  ).toHaveLength(1);
  next.setEnabled(false);
  expect(saved).toBeNull();
  const unavailable = new UsageReporter(send, 600000, {
    persist: () => {
      throw Error("storage unavailable");
    },
  });
  unavailable.setEnabled(true);
  await Promise.resolve();
  unavailable.acceptPluginBatch(source);
  expect(unavailable.pluginSourceBatch).toBeUndefined();
  unavailable.setEnabled(false);
});

test("more than twenty plugins drain across separate API batches without losing a plugin", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {});
  const reporter = new UsageReporter(send);
  reporter.setEnabled(true);
  await Promise.resolve();
  for (let i = 0; i < 23; i++) reporter.recordPlugin(`sample.plugin-${i}`, "opens");
  await reporter.flush();
  await reporter.flush();
  const plugins = send.mock.calls.flatMap(([metrics]) => metrics.plugins || []);
  expect(plugins).toHaveLength(23);
  expect(new Set(plugins.map((row) => row.id)).size).toBe(23);
  expect(plugins.every((row) => row.opens === 1)).toBe(true);
  reporter.setEnabled(false);
});

test("starting with telemetry disabled discards a restored plugin queue before later opt-in", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {});
  const r = new UsageReporter(send, 600000, {
    initial: {
      pending: {
        launch: 0,
        task_completed: 0,
        task_failed: 0,
        plugins: [{ id: "lumo.figma", opens: 3, tool_completed: 4, tool_failed: 1 }],
      },
      pluginSourceBatch: "old-native-source-batch",
    },
  });
  r.setEnabled(false);
  r.setEnabled(true);
  await Promise.resolve();
  expect(send).toHaveBeenCalledWith(
    { launch: 1, task_completed: 0, task_failed: 0 },
    expect.any(String),
  );
  expect(r.pluginSourceBatch).toBeUndefined();
  r.setEnabled(false);
});

test("agent execution counters persist bounded canonical IDs and respect opt-out", async () => {
  const send = vi.fn(async () => {});
  const reporter = new UsageReporter(send);
  reporter.record("completed", "codex");
  reporter.setEnabled(true);
  await Promise.resolve();
  reporter.record("completed", "cursor");
  reporter.record("error", "codebuddy");
  reporter.record("completed", "private-custom-agent");
  await reporter.flush();
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({
    agent_cursor: 1,
    agent_codebuddy: 1,
    agent_other: 1,
  });
  expect(JSON.stringify(send.mock.calls)).not.toContain("private-custom-agent");
  reporter.setEnabled(false);
});
