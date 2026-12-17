import { afterEach, expect, it, vi } from "vitest";
import { monitorEventLoop } from "../src/lib/event-loop-monitor";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reports visible stalls without logging every delayed heartbeat", () => {
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, "now");
  clock.mockReturnValue(0);
  const visibility = new EventTarget();
  vi.stubGlobal("document", Object.assign(visibility, { visibilityState: "visible" }));
  const report = vi.fn();
  const stop = monitorEventLoop(report);
  clock.mockReturnValue(1800);
  vi.advanceTimersByTime(1000);
  expect(report).toHaveBeenLastCalledWith(800);
  clock.mockReturnValue(4000);
  vi.advanceTimersByTime(1000);
  expect(report).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(35_000);
  vi.advanceTimersByTime(1000);
  expect(report).toHaveBeenLastCalledWith(30_000);
  expect(report).toHaveBeenCalledTimes(2);
  stop();
  expect(vi.getTimerCount()).toBe(0);
  clock.mockRestore();
});

it("excludes hidden time, resumes cleanly and removes its visibility listener", () => {
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const visibility = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  vi.stubGlobal("document", visibility);
  const report = vi.fn();
  const stop = monitorEventLoop(report);
  expect(vi.getTimerCount()).toBe(0);
  clock.mockReturnValue(60_000);
  visibility.visibilityState = "visible";
  visibility.dispatchEvent(new Event("visibilitychange"));
  clock.mockReturnValue(61_000);
  vi.advanceTimersByTime(1000);
  expect(report).not.toHaveBeenCalled();
  visibility.visibilityState = "hidden";
  visibility.dispatchEvent(new Event("visibilitychange"));
  expect(vi.getTimerCount()).toBe(0);
  stop();
  visibility.visibilityState = "visible";
  visibility.dispatchEvent(new Event("visibilitychange"));
  expect(vi.getTimerCount()).toBe(0);
  clock.mockRestore();
});
