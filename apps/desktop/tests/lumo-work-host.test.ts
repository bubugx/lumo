import { afterEach, expect, it, vi } from "vitest";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ desktop: true, call }));
import { useLumoReceipts, watchLumoWork } from "../src/lib/lumo-work-host";

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  useLumoReceipts.setState({ byParent: {} });
});

it("gives slow polls a full interval between reads and pauses while hidden", async () => {
  vi.useFakeTimers();
  const document = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", document);
  const pending = Promise.withResolvers<{ items: [] }>();
  call.mockImplementationOnce(() => pending.promise).mockResolvedValue({ items: [] });
  const stop = watchLumoWork("visible")!;
  try {
    await vi.advanceTimersByTimeAsync(3500);
    expect(call).toHaveBeenCalledTimes(1);
    pending.resolve({ items: [] });
    await vi.advanceTimersByTimeAsync(1999);
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(2);
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(call).toHaveBeenCalledTimes(2);
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(call).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(0);
  } finally {
    stop();
  }
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(call).toHaveBeenCalledTimes(3);
});

it("shares polling between sidebar and conversation and keeps updating after navigating away", async () => {
  vi.useFakeTimers();
  call.mockResolvedValue({ items: [{ id: "task", kind: "task", status: "running" }] });
  const sidebar = watchLumoWork("manager")!;
  const conversation = watchLumoWork("manager")!;
  await vi.advanceTimersByTimeAsync(0);
  expect(call).toHaveBeenCalledTimes(1);
  expect(useLumoReceipts.getState().byParent.manager[0]).toMatchObject({
    taskId: "task",
    status: "running",
  });
  conversation();
  conversation();
  call.mockResolvedValue({ items: [{ id: "task", kind: "task", status: "completed" }] });
  await vi.advanceTimersByTimeAsync(2000);
  expect(call).toHaveBeenCalledTimes(2);
  expect(useLumoReceipts.getState().byParent.manager[0].status).toBe("completed");
  sidebar();
  await vi.advanceTimersByTimeAsync(4000);
  expect(call).toHaveBeenCalledTimes(2);
});

it("ignores an in-flight response after the last subscriber leaves and can reconnect", async () => {
  vi.useFakeTimers();
  let finish!: (page: { items: unknown[] }) => void;
  call.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const stop = watchLumoWork("reconnecting")!;
  stop();
  finish({ items: [{ id: "old", kind: "task", status: "running" }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(useLumoReceipts.getState().byParent.reconnecting).toBeUndefined();
  call.mockResolvedValue({ items: [{ id: "new", kind: "session", status: "completed" }] });
  const reconnect = watchLumoWork("reconnecting")!;
  await vi.advanceTimersByTimeAsync(0);
  expect(useLumoReceipts.getState().byParent.reconnecting[0].id).toBe("new");
  reconnect();
});
