// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import { useRemoteWindow } from "@lumo/ui/remote-window";

const frame = {
  id: "screen",
  revision: "first",
  image: "data:image/jpeg;base64,AA==",
  width: 960,
  height: 540,
};
const request = vi.fn();
let viewer: ReturnType<typeof useRemoteWindow>;
let render: (active: boolean) => Promise<void>;
const poll = () => act(async () => vi.advanceTimersByTimeAsync(220));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.mockReset().mockResolvedValue(null);
  function Window({ active }: { active: boolean }) {
    viewer = useRemoteWindow(active ? "phone" : undefined, request);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  render = async (active) => {
    await act(async () => root.render(createElement(Window, { active })));
  };
  return async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  };
});

const action = { kind: "click", x: 0.25, y: 0.85 } as const;
const move = { ...action, kind: "move" } as const;

test.each(["click", "double", "right"] as const)(
  "one %s follows a pending pointer move",
  async (kind) => {
    const pending = Promise.withResolvers<void>();
    const click = { ...action, kind };
    request.mockResolvedValueOnce(frame).mockReturnValueOnce(pending.promise);
    await render(true);
    let result!: Promise<boolean>;
    await act(async () => {
      void viewer.input(move);
      expect(await viewer.input(move)).toBe(false);
      result = viewer.input(click);
      expect(await viewer.input(click)).toBe(false);
    });
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending.resolve();
      expect(await result).toBe(true);
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenLastCalledWith("remote_screen_input", {
      id: frame.id,
      revision: frame.revision,
      action: click,
    });
    expect(viewer.busy).toBe(false);
  },
);

test.each(["close", "timeout", "failure"])(
  "a move interrupted by %s cannot replay a delayed click",
  async (reason) => {
    const pending = Promise.withResolvers<void>();
    request.mockResolvedValueOnce(frame).mockReturnValueOnce(pending.promise);
    await render(true);
    let result!: Promise<boolean>;
    await act(() => {
      void viewer.input(move);
      result = viewer.input(action);
    });
    if (reason === "close") await render(false);
    if (reason === "timeout") await act(async () => vi.advanceTimersByTimeAsync(1000));
    await act(async () => {
      if (reason === "failure") pending.reject(Error("连接中断"));
      else pending.resolve();
      expect(await result).toBe(false);
    });
    expect(request.mock.calls.filter(([method]) => method === "remote_screen_input")).toHaveLength(
      1,
    );
    expect(viewer.busy).toBe(false);
    if (reason === "timeout") expect(viewer.error).toContain("超时");
  },
);

test("a new frame does not unlock input while a desktop action is pending", async () => {
  const click = Promise.withResolvers<void>();
  request
    .mockResolvedValueOnce(frame)
    .mockReturnValueOnce(click.promise)
    .mockResolvedValueOnce({ ...frame, revision: "second" });
  await render(true);
  await act(async () => {
    void viewer.input(action);
    expect(await viewer.input(action)).toBe(false);
  });
  expect(request).toHaveBeenLastCalledWith("remote_screen_input", {
    id: frame.id,
    revision: "first",
    action,
  });
  await poll();
  expect(viewer.frame?.revision).toBe("second");
  expect(viewer.busy).toBe(true);
  expect(await viewer.input(action)).toBe(false);
  expect(request).toHaveBeenCalledTimes(3);
  await act(async () => click.resolve());
  expect(viewer.busy).toBe(false);
  await act(async () => {
    expect(await viewer.input(action)).toBe(true);
  });
  expect(request).toHaveBeenLastCalledWith("remote_screen_input", {
    id: frame.id,
    revision: "second",
    action,
  });
});

test("closing the desktop discards late responses and input from the previous connection", async () => {
  const pending = Promise.withResolvers<void>();
  request.mockResolvedValueOnce(frame).mockReturnValueOnce(pending.promise);
  await render(true);
  const oldInput = viewer.input;
  await act(() => {
    void oldInput(action);
  });
  await render(false);
  request.mockResolvedValueOnce({ ...frame, id: "new" });
  await render(true);
  await act(async () => pending.reject(Error("旧连接已关闭")));
  expect(viewer.frame?.id).toBe("new");
  expect(viewer.busy).toBe(false);
  expect(viewer.error).toBeUndefined();
  expect(await oldInput(action)).toBe(false);
  expect(request).toHaveBeenCalledTimes(4);
});

test.each(["open", "frame"])("pausing during %s closes the viewer exactly once", async (stage) => {
  const pending = Promise.withResolvers<typeof frame>();
  if (stage === "frame") request.mockResolvedValueOnce(frame);
  request.mockReturnValueOnce(pending.promise);
  await render(true);
  if (stage === "frame") await poll();
  await render(false);
  await act(async () => pending.resolve(frame));
  await poll();
  expect(viewer.frame).toBeUndefined();
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "remote_screen_open",
    ...(stage === "frame" ? ["remote_screen_frame"] : []),
    "remote_screen_close",
  ]);
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
});

test.each([
  null,
  { ...frame, id: "" },
  { ...frame, revision: "   " },
  { ...frame, width: 1441 },
  { ...frame, height: 1001 },
  { ...frame, image: "data:image/jpeg;base64," },
  { ...frame, image: "data:image/jpeg;base64," + "A".repeat(320004) },
])("an invalid opening frame stops polling (case %#)", async (invalid) => {
  request.mockResolvedValueOnce(invalid);
  await render(true);
  await poll();
  expect(viewer.error).toBe("电脑返回的桌面画面不完整");
  expect(viewer.frame).toBeUndefined();
  expect(await viewer.input(action)).toBe(false);
  expect(request).toHaveBeenCalledExactlyOnceWith("remote_screen_open");
});

test("a stalled frame clears the last desktop and late data cannot restore it", async () => {
  const stalled = Promise.withResolvers<typeof frame>();
  request.mockResolvedValueOnce(frame).mockReturnValueOnce(stalled.promise);
  await render(true);
  await poll();
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(viewer.frame).toBeUndefined();
  expect(viewer.error).toContain("超时");
  expect(await viewer.input(action)).toBe(false);
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
  await act(async () => stalled.resolve({ ...frame, revision: "late" }));
  await poll();
  expect(viewer.frame).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(3);
});

test("a different screen ID clears the image and closes only the original desktop", async () => {
  request.mockResolvedValueOnce(frame).mockResolvedValueOnce({ ...frame, id: "other" });
  await render(true);
  await poll();
  expect(viewer.frame).toBeUndefined();
  expect(viewer.error).toBe("远程画面已切换，请重新打开");
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
});

test("unchanged frames retain input feedback and a locked host clears the screen", async () => {
  request
    .mockResolvedValueOnce(frame)
    .mockRejectedValueOnce(Error("正在处理"))
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Error("电脑已锁定"));
  await render(true);
  await act(async () => {
    expect(await viewer.input(action)).toBe(false);
  });
  await poll();
  expect(viewer.error).toBe("正在处理");
  expect(viewer.frame?.revision).toBe("first");
  await poll();
  expect(viewer.error).toBe("电脑已锁定");
  expect(viewer.frame).toBeUndefined();
  await poll();
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
});
