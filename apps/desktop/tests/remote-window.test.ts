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
let render: (active: boolean, online?: boolean, positionedScroll?: boolean) => Promise<void>;
const poll = () => act(async () => vi.advanceTimersByTimeAsync(220));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.mockReset().mockResolvedValue(null);
  function Window({
    active,
    online,
    positionedScroll,
  }: {
    active: boolean;
    online: boolean;
    positionedScroll: boolean;
  }) {
    viewer = useRemoteWindow(active ? "phone" : undefined, request, { online, positionedScroll });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  render = async (active, online = true, positionedScroll = true) => {
    await act(async () => root.render(createElement(Window, { active, online, positionedScroll })));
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
    const next = viewer.input(action);
    await vi.advanceTimersByTimeAsync(32);
    expect(await next).toBe(true);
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
  expect(request).toHaveBeenCalledExactlyOnceWith("remote_screen_open", {
    viewer: expect.any(String),
  });
});

test("a stalled frame keeps the desktop visible and suspends input until a fresh response", async () => {
  const stalled = Promise.withResolvers<typeof frame>();
  request.mockResolvedValueOnce(frame).mockReturnValueOnce(stalled.promise);
  await render(true);
  await poll();
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(viewer.frame).toEqual(frame);
  expect(viewer.stale).toBe(true);
  expect(await viewer.input(action)).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => stalled.resolve({ ...frame, revision: "late" }));
  expect(viewer.frame?.revision).toBe("late");
  expect(viewer.stale).toBe(false);
  await act(async () => expect(await viewer.input(action)).toBe(true));
  expect(request).toHaveBeenLastCalledWith("remote_screen_input", {
    id: frame.id,
    revision: "late",
    action,
  });
});

test("a different screen ID clears the image and closes only the original desktop", async () => {
  request.mockResolvedValueOnce(frame).mockResolvedValueOnce({ ...frame, id: "other" });
  await render(true);
  await poll();
  expect(viewer.frame).toBeUndefined();
  expect(viewer.error).toBe("远程画面已切换，请重新打开");
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
});

test("only a decode failure of the current frame stops the desktop and allows reopening", async () => {
  const next = { ...frame, revision: "second" };
  request.mockResolvedValueOnce(frame).mockResolvedValueOnce(next);
  await render(true);
  const delayedError = viewer.onFrameError;
  await poll();
  await act(async () => delayedError(frame));
  expect(viewer.frame).toEqual(next);
  expect(viewer.error).toBeUndefined();
  await act(async () => viewer.onFrameError(next));
  expect(viewer.frame).toBeUndefined();
  expect(viewer.error).toBe("无法显示电脑桌面画面，请重新打开");
  expect(await viewer.input(action, next)).toBe(false);
  await poll();
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
  await render(false);
  request.mockResolvedValueOnce({ ...frame, id: "new" });
  await render(true);
  await act(async () => delayedError(next));
  expect(viewer.frame?.id).toBe("new");
  expect(viewer.error).toBeUndefined();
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
  await act(async () => vi.advanceTimersByTimeAsync(440));
  expect(viewer.error).toBe("电脑已锁定");
  expect(viewer.frame).toBeUndefined();
  await poll();
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
});

const scroll = { kind: "scroll", x: 0.4, y: 0.7, delta: -2 } as const;
const sentInputs = () =>
  request.mock.calls
    .filter(([method]) => method === "remote_screen_input")
    .map(([, args]) => args.action);

test("scroll coalesces at most one pending batch and replaces it on reversal", async () => {
  const first = Promise.withResolvers<void>();
  request.mockResolvedValueOnce(frame).mockReturnValueOnce(first.promise);
  await render(true);
  await act(async () => {
    await viewer.input(scroll);
    for (let i = 0; i < 12; i++) await viewer.input(scroll);
  });
  expect(sentInputs()).toEqual([scroll]);
  await act(async () => {
    first.resolve();
    await vi.advanceTimersByTimeAsync(32);
  });
  expect(sentInputs()).toEqual([scroll, { ...scroll, delta: -10 }]);
  const second = Promise.withResolvers<void>();
  request.mockReturnValueOnce(second.promise);
  await act(async () => {
    await viewer.input(scroll);
    await vi.advanceTimersByTimeAsync(32);
    await viewer.input(scroll);
    await viewer.input({ ...scroll, delta: 3 });
    second.resolve();
    await vi.advanceTimersByTimeAsync(32);
  });
  expect(sentInputs()).toEqual([
    scroll,
    { ...scroll, delta: -10 },
    scroll,
    { ...scroll, delta: 3 },
  ]);
});

test("a slow input receipt preserves fresh scroll distance without replaying expired motion", async () => {
  const pending = Promise.withResolvers<void>();
  request.mockResolvedValueOnce(frame).mockReturnValueOnce(pending.promise);
  await render(true);
  await act(async () => {
    await viewer.input(scroll);
    await viewer.input(scroll);
    await vi.advanceTimersByTimeAsync(650);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(32);
  });
  expect(sentInputs()).toEqual([scroll, scroll]);

  const delayed = Promise.withResolvers<void>();
  request.mockImplementation((method) =>
    method === "remote_screen_input" ? delayed.promise : Promise.resolve(null),
  );
  await act(async () => {
    await viewer.input(scroll);
    await vi.advanceTimersByTimeAsync(32);
    await viewer.input(scroll);
    await vi.advanceTimersByTimeAsync(850);
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(32);
  });
  expect(sentInputs()).toEqual([scroll, scroll, scroll]);
});

test("an older computer still receives a targeted move followed by a legacy scroll", async () => {
  request.mockResolvedValueOnce(frame);
  await render(true, true, false);
  await act(async () => {
    await viewer.input(scroll);
  });
  expect(sentInputs()).toEqual([
    { kind: "move", x: 0.4, y: 0.7 },
    { kind: "scroll", delta: -2 },
  ]);
});

test("a click waiting behind a slow scroll expires before the scroll receipt arrives", async () => {
  const pending = Promise.withResolvers<void>();
  request.mockResolvedValueOnce(frame).mockReturnValueOnce(pending.promise);
  await render(true);
  let click!: Promise<boolean>;
  await act(async () => {
    await viewer.input(scroll);
    click = viewer.input(action);
  });
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(await click).toBe(false);
  await act(async () => pending.resolve());
  expect(sentInputs()).toEqual([scroll]);
  expect(viewer.busy).toBe(false);
});

test.each([move, action])(
  "a $kind right after a completed scroll respects the host input interval",
  async (next) => {
    request.mockResolvedValueOnce(frame);
    await render(true);
    await act(async () => {
      await viewer.input(scroll);
    });
    await act(async () => {
      const sent = viewer.input(next);
      await vi.advanceTimersByTimeAsync(24);
      expect(sentInputs()).toEqual([scroll]);
      await vi.advanceTimersByTimeAsync(8);
      expect(await sent).toBe(true);
    });
    expect(sentInputs()).toEqual([scroll, next]);
  },
);

test("idle polling backs off and input wakes the next frame", async () => {
  request.mockResolvedValueOnce(frame);
  await render(true);
  await act(async () => vi.advanceTimersByTimeAsync(1600));
  const polls = () =>
    request.mock.calls.filter(([method]) => method === "remote_screen_frame").length;
  expect(polls()).toBe(3);
  await act(async () => {
    await viewer.input(scroll);
  });
  await poll();
  expect(polls()).toBe(4);
});

test("an offline viewer retains its picture and discards queued scrolls across reconnect", async () => {
  const pending = Promise.withResolvers<void>();
  request.mockResolvedValueOnce(frame).mockReturnValueOnce(pending.promise);
  await render(true);
  await act(async () => {
    await viewer.input(scroll);
    await viewer.input({ ...scroll, delta: 8 });
  });
  await render(true, false);
  expect(viewer.frame).toEqual(frame);
  expect(viewer.stale).toBe(true);
  expect(await viewer.input(scroll)).toBe(false);
  request.mockResolvedValueOnce({ ...frame, id: "new" });
  await render(true);
  await act(async () => pending.resolve());
  expect(viewer.frame?.id).toBe("new");
  expect(viewer.stale).toBe(false);
  expect(sentInputs()).toEqual([scroll]);
  await act(async () => expect(await viewer.input(action)).toBe(true));
  expect(request).toHaveBeenLastCalledWith("remote_screen_input", {
    id: "new",
    revision: frame.revision,
    action,
  });
});

test("a late scroll receipt cannot restart frame polling after exit", async () => {
  const pending = Promise.withResolvers<void>();
  request.mockResolvedValueOnce(frame).mockReturnValueOnce(pending.promise);
  await render(true);
  await act(async () => {
    await viewer.input(scroll);
  });
  await poll();
  await render(false);
  await act(async () => {
    pending.resolve();
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "remote_screen_open",
    "remote_screen_input",
    "remote_screen_frame",
    "remote_screen_close",
  ]);
});

test("an expired view recovers on the same connection, with no replay of input", async () => {
  request
    .mockResolvedValueOnce(frame)
    .mockRejectedValueOnce(Error("远程桌面已关闭，请重新连接"))
    .mockResolvedValueOnce({ ...frame, id: "renewed" });
  await render(true);
  await poll();
  expect(viewer.frame).toEqual(frame);
  expect(viewer.stale).toBe(true);
  expect(await viewer.input(scroll)).toBe(false);
  await poll();
  expect(viewer.frame?.id).toBe("renewed");
  const opens = request.mock.calls.filter(([method]) => method === "remote_screen_open");
  expect(opens).toHaveLength(2);
  expect(opens[1]).toEqual(opens[0]);
});

test("a click behind a hover cannot follow it into a renewed desktop", async () => {
  const pending = Promise.withResolvers<void>();
  request
    .mockResolvedValueOnce(frame)
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(Error("远程桌面已关闭，请重新连接"))
    .mockResolvedValueOnce({ ...frame, id: "renewed" });
  await render(true);
  let click!: Promise<boolean>;
  await act(async () => {
    void viewer.input(move);
    click = viewer.input(action);
  });
  await poll();
  await poll();
  expect(viewer.frame?.id).toBe("renewed");
  await act(async () => {
    pending.resolve();
    expect(await click).toBe(false);
  });
  expect(sentInputs()).toEqual([move]);
  expect(viewer.busy).toBe(false);
});

test("an active Mac prompt clears the display, waits past the view lease and resumes without input replay", async () => {
  request
    .mockResolvedValueOnce(frame)
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已暂停"))
    .mockRejectedValueOnce(Error("远程桌面已关闭，请重新连接"))
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已暂停"))
    .mockResolvedValueOnce({ ...frame, id: "after-prompt" });
  await render(true);
  await poll();
  expect(viewer.secureInput).toBe(true);
  expect(viewer.frame).toBeUndefined();
  expect(viewer.stale).toBe(true);
  expect(await viewer.input(action, frame)).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(1220));
  expect(viewer.secureInput).toBe(true);
  expect(viewer.frame).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(viewer.secureInput).toBe(false);
  expect(viewer.frame?.id).toBe("after-prompt");
  expect(sentInputs()).toEqual([]);
  await act(async () => expect(await viewer.input(action)).toBe(true));
  expect(request).toHaveBeenLastCalledWith(
    "remote_screen_input",
    expect.objectContaining({ id: "after-prompt" }),
  );
});

test("a desktop opened during secure input waits without requiring a second click", async () => {
  const prompt = Error("Mac 正在接收安全输入，远程桌面已暂停");
  request.mockRejectedValueOnce(prompt).mockRejectedValueOnce(prompt).mockResolvedValueOnce(frame);
  await render(true);
  expect(viewer.secureInput).toBe(true);
  expect(viewer.frame).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(viewer.secureInput).toBe(false);
  expect(viewer.frame).toEqual(frame);
  expect(request.mock.calls).toHaveLength(3);
  expect(
    request.mock.calls.every(
      ([method, args]) =>
        method === "remote_screen_open" && args.viewer === request.mock.calls[0][1].viewer,
    ),
  ).toBe(true);
});

test("a protection error on input fences a concurrent frame and waits for a new image from a legacy host", async () => {
  const delayed = Promise.withResolvers<typeof frame>();
  request
    .mockResolvedValueOnce(frame)
    .mockReturnValueOnce(delayed.promise)
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已停止"))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...frame, revision: "safe" });
  await render(true);
  await poll();
  await act(async () => expect(await viewer.input(action)).toBe(false));
  expect(viewer.secureInput).toBe(true);
  expect(viewer.frame).toBeUndefined();
  await act(async () => delayed.resolve({ ...frame, revision: "in-flight" }));
  expect(viewer.frame).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(viewer.frame).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(viewer.frame?.revision).toBe("safe");
  expect(viewer.secureInput).toBe(false);
});

test("a lock reported by input clears the desktop immediately and discards any in-flight frame", async () => {
  const locked = "电脑已锁定或不在当前登录桌面";
  const delayed = Promise.withResolvers<typeof frame>();
  request
    .mockResolvedValueOnce(frame)
    .mockReturnValueOnce(delayed.promise)
    .mockRejectedValueOnce(Error(locked));
  await render(true);
  await poll();
  await act(async () => expect(await viewer.input(action)).toBe(false));
  expect(viewer.frame).toBeUndefined();
  expect(viewer.stale).toBe(true);
  expect(viewer.error).toBe(locked);
  await act(async () => {
    delayed.resolve({ ...frame, revision: "late" });
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(viewer.frame).toBeUndefined();
  expect(await viewer.input(action, frame)).toBe(false);
  expect(request).toHaveBeenCalledTimes(4);
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
});

test("a host lock reported by a pending input stops secure input recovery for that viewer", async () => {
  const locked = "电脑已锁定或不在当前登录桌面";
  const pending = Promise.withResolvers<void>();
  request
    .mockResolvedValueOnce(frame)
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已暂停"));
  await render(true);
  await act(async () => {
    void viewer.input(action);
  });
  await poll();
  expect(viewer.secureInput).toBe(true);
  await act(async () => pending.reject(Error(locked)));
  expect(viewer.error).toBe(locked);
  expect(viewer.secureInput).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
});

test("a permanent failure after secure input replaces the recovery notice and stops polling", async () => {
  const locked = "电脑已锁定或不在当前登录桌面";
  request
    .mockResolvedValueOnce(frame)
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已暂停"))
    .mockRejectedValueOnce(Error(locked));
  await render(true);
  await poll();
  expect(viewer.secureInput).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(viewer.error).toBe(locked);
  expect(viewer.secureInput).toBe(false);
  expect(viewer.frame).toBeUndefined();
  expect(request).toHaveBeenLastCalledWith("remote_screen_close", { id: frame.id });
});

test("a late decode error from the hidden image does not cancel secure input recovery", async () => {
  const next = { ...frame, revision: "resumed" };
  request
    .mockResolvedValueOnce(frame)
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已暂停"))
    .mockResolvedValueOnce(next);
  await render(true);
  const delayedError = viewer.onFrameError;
  await poll();
  await act(async () => delayedError(frame));
  expect(viewer.secureInput).toBe(true);
  expect(viewer.error).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(viewer.frame).toEqual(next);
  expect(viewer.stale).toBe(false);
});

test("going offline during secure input stops retries and discards a late recovery frame", async () => {
  const retry = Promise.withResolvers<typeof frame>();
  request
    .mockResolvedValueOnce(frame)
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已暂停"))
    .mockReturnValueOnce(retry.promise);
  await render(true);
  await poll();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await render(true, false);
  await act(async () => {
    retry.resolve({ ...frame, revision: "late" });
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(viewer.secureInput).toBe(false);
  expect(viewer.frame).toBeUndefined();
  expect(await viewer.input(action, frame)).toBe(false);
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "remote_screen_open",
    "remote_screen_frame",
    "remote_screen_frame",
    "remote_screen_close",
  ]);
  request.mockResolvedValueOnce({ ...frame, id: "reconnected" });
  await render(true);
  expect(viewer.frame?.id).toBe("reconnected");
  expect(viewer.stale).toBe(false);
});

test("a late scroll receipt cannot discard new scrolls after secure input", async () => {
  const oldScroll = Promise.withResolvers<void>();
  const newScroll = Promise.withResolvers<void>();
  const reverse = { ...scroll, delta: 4 };
  request
    .mockResolvedValueOnce(frame)
    .mockReturnValueOnce(oldScroll.promise)
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已暂停"))
    .mockResolvedValueOnce({ ...frame, revision: "resumed" })
    .mockReturnValueOnce(newScroll.promise);
  await render(true);
  await act(async () => {
    await viewer.input(scroll);
    await viewer.input(scroll);
  });
  await poll();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(viewer.frame?.revision).toBe("resumed");
  await act(async () => {
    await viewer.input(reverse);
    await viewer.input(reverse);
    oldScroll.resolve();
  });
  expect(sentInputs()).toEqual([scroll, reverse]);
  await act(async () => {
    newScroll.resolve();
    await vi.advanceTimersByTimeAsync(32);
  });
  expect(sentInputs()).toEqual([scroll, reverse, reverse]);
});

test("secure input triggered by scrolling stays hidden through a transient frame error", async () => {
  request
    .mockResolvedValueOnce(frame)
    .mockRejectedValueOnce(Error("Mac 正在接收安全输入，远程桌面已暂停"))
    .mockRejectedValueOnce(Error("桌面画面暂时无法更新"))
    .mockResolvedValueOnce({ ...frame, revision: "resumed" });
  await render(true);
  await act(async () => {
    await viewer.input(scroll);
  });
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(viewer.secureInput).toBe(true);
  expect(viewer.frame).toBeUndefined();
  expect(await viewer.input(action, frame)).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(viewer.frame?.revision).toBe("resumed");
  expect(viewer.secureInput).toBe(false);
  expect(sentInputs()).toEqual([scroll]);
});

const displays = [
  { id: "main", primary: true },
  { id: "external", primary: false },
];
const mainFrame = { ...frame, displayId: "main", displays };

test.each(["switch", "unplug"])(
  "a late scroll receipt cannot swallow new gestures after a display %s",
  async (change) => {
    const oldScroll = Promise.withResolvers<void>();
    const newScroll = Promise.withResolvers<void>();
    const reverse = { ...scroll, delta: 3 };
    request
      .mockResolvedValueOnce({ ...mainFrame, displayId: "external" })
      .mockReturnValueOnce(oldScroll.promise)
      .mockResolvedValueOnce({
        ...mainFrame,
        revision: "new-main",
        displays: change === "unplug" ? [displays[0]] : displays,
      })
      .mockReturnValueOnce(newScroll.promise);
    await render(true);
    await act(async () => {
      await viewer.input(scroll);
      await viewer.input(scroll);
      if (change === "switch") viewer.selectDisplay("main");
      await vi.advanceTimersByTimeAsync(25);
    });
    expect(viewer.frame?.displayId).toBe("main");
    await act(async () => {
      await viewer.input(reverse);
      await viewer.input(reverse);
      oldScroll.resolve();
      newScroll.resolve();
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(sentInputs()).toEqual([scroll, reverse, reverse]);
    expect(request).toHaveBeenLastCalledWith("remote_screen_input", {
      id: frame.id,
      revision: "new-main",
      action: reverse,
    });
  },
);

test("a display switch waits for the in-flight frame and fences the old input", async () => {
  const inFlight = Promise.withResolvers<typeof mainFrame>();
  const switching = Promise.withResolvers<typeof mainFrame>();
  request
    .mockResolvedValueOnce(mainFrame)
    .mockReturnValueOnce(inFlight.promise)
    .mockReturnValueOnce(switching.promise);
  await render(true);
  await act(async () => vi.advanceTimersByTimeAsync(100));
  const oldInput = viewer.input;
  await act(async () => viewer.selectDisplay("external"));
  expect(viewer.stale).toBe(true);
  expect(await oldInput(action)).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => {
    inFlight.resolve({ ...mainFrame, revision: "old-display-update" });
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(request).toHaveBeenLastCalledWith("remote_screen_frame", {
    id: frame.id,
    revision: frame.revision,
    displayId: "external",
  });
  expect(viewer.frame).toEqual(mainFrame);
  await act(async () =>
    switching.resolve({ ...mainFrame, displayId: "external", revision: "external-first" }),
  );
  expect(viewer.stale).toBe(false);
  expect(await oldInput(action)).toBe(false);
  await act(async () => expect(await viewer.input(action)).toBe(true));
  expect(request).toHaveBeenLastCalledWith("remote_screen_input", {
    id: frame.id,
    revision: "external-first",
    action,
  });
});

test("capture plus transport time is counted toward the active frame interval", async () => {
  request.mockImplementation(
    (method) =>
      new Promise((resolve) =>
        setTimeout(
          () => resolve({ ...mainFrame, revision: String(request.mock.calls.length) }),
          method === "remote_screen_open" ? 0 : 65,
        ),
      ),
  );
  await render(true);
  await act(async () => vi.advanceTimersByTimeAsync(495));
  expect(request.mock.calls.filter(([method]) => method === "remote_screen_frame")).toHaveLength(4);
  expect(viewer.stale).toBe(false);
});

test("opening retries transient capture errors without dropping the paired channel", async () => {
  request.mockImplementation(() => Promise.reject(Error("桌面画面暂时无法更新")));
  await render(true);
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(request.mock.calls.length).toBeGreaterThan(3);
  expect(viewer.error).toBeUndefined();
  request.mockResolvedValueOnce(mainFrame);
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(viewer.frame).toEqual(mainFrame);
  const viewerIds = request.mock.calls.flatMap(([, args]) => (args.viewer ? [args.viewer] : []));
  expect(new Set(viewerIds).size).toBe(1);
});
