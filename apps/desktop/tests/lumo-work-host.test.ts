import { afterEach, expect, it, vi } from "vitest";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ desktop: true, call }));
import { useLumoReceipts, watchLumoWork } from "../src/lib/lumo-work-host";

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  useLumoReceipts.setState({ byParent: {} });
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
