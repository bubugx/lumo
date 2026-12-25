// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import { DesktopScreen } from "../src/components/DesktopScreen";

const input = vi.fn();
const onFrameError = vi.fn();
let image: HTMLImageElement;
let render: (
  id: string,
  submit?: typeof input,
  width?: number,
  live?: boolean,
  loaded?: boolean,
) => Promise<void>;
const key = (key: string, options: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, ...options, bubbles: true, cancelable: true });
  act(() => {
    image.dispatchEvent(event);
  });
  return event.defaultPrevented;
};
const drain = () => act(async () => vi.advanceTimersByTimeAsync(500));
function pointer(type: "pointerdown" | "pointerup", clientX = 240) {
  const event = new MouseEvent(type, { bubbles: true, clientX, clientY: 270 });
  Object.assign(event, { pointerId: 1, isPrimary: true });
  act(() => {
    image.dispatchEvent(event);
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  input.mockReset().mockResolvedValue(true);
  onFrameError.mockReset();
  const div = document.body.appendChild(document.createElement("div"));
  const root = createRoot(div);
  render = async (id, submit = input, width = 960, live = true, loaded = true) => {
    const frame = { id, revision: id, image: "test.jpeg", width, height: 540 };
    await act(async () =>
      root.render(
        createElement(DesktopScreen, {
          key: id,
          frame,
          input: submit,
          width: "100%",
          live,
          onFrameError,
        }),
      ),
    );
    image = div.querySelector("img")!;
    image.setPointerCapture = vi.fn();
    image.getBoundingClientRect = () => new DOMRect(0, 0, width, 540);
    if (loaded) act(() => image.dispatchEvent(new Event("load")));
  };
  await render("A");
  return async () => {
    await act(async () => root.unmount());
    div.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  };
});

test("image errors are reported only after the current source finishes loading without pixels", () => {
  Object.defineProperty(image, "complete", { value: false, configurable: true });
  image.dispatchEvent(new Event("error"));
  expect(onFrameError).not.toHaveBeenCalled();
  Object.defineProperty(image, "complete", { value: true });
  image.dispatchEvent(new Event("error"));
  expect(onFrameError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "A" }));
});

test("a newly selected display accepts input only after its image loads", async () => {
  await render("display-2", input, 960, true, false);
  pointer("pointerdown");
  pointer("pointerup");
  await drain();
  expect(input).not.toHaveBeenCalled();
  act(() => image.dispatchEvent(new Event("load")));
  pointer("pointerdown");
  pointer("pointerup");
  await drain();
  expect(input).toHaveBeenCalledExactlyOnceWith({ kind: "click", x: 0.25, y: 0.5 });
});

test("only the focused image takes plain keys and Escape releases it", async () => {
  expect(key("a")).toBe(false);
  image.focus();
  for (const options of [
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { isComposing: true },
  ])
    expect(key("v", options)).toBe(false);
  expect(key("Tab", { shiftKey: true })).toBe(false);
  expect(key("Escape")).toBe(true);
  expect(document.activeElement).not.toBe(image);
  expect(key("b")).toBe(false);
  await drain();
  expect(input).not.toHaveBeenCalled();
});

test("typing immediately after a click targets that click and stays ordered behind its acknowledgement", async () => {
  const click = Promise.withResolvers<boolean>();
  input.mockReturnValueOnce(click.promise);
  pointer("pointerdown");
  pointer("pointerup");
  expect(document.activeElement).toBe(image);
  for (const char of "A中文🙂") expect(key(char)).toBe(true);
  key("ArrowLeft");
  key("Backspace");
  key("Enter");
  await drain();
  expect(input).toHaveBeenCalledExactlyOnceWith({ kind: "click", x: 0.25, y: 0.5 });
  click.resolve(true);
  await drain();
  expect(input.mock.calls.map(([action]) => action)).toEqual([
    { kind: "click", x: 0.25, y: 0.5 },
    { kind: "text", text: "A中文🙂" },
    { kind: "key", key: "ArrowLeft" },
    { kind: "key", key: "Backspace" },
    { kind: "key", key: "Enter" },
  ]);
});

test("delayed and queued clicks keep the original frame while busy trackpad events are skipped", async () => {
  const newer = vi.fn().mockResolvedValue(true);
  pointer("pointerdown");
  pointer("pointerup");
  await render("A", newer);
  await drain();
  expect(input).toHaveBeenCalledExactlyOnceWith({ kind: "click", x: 0.25, y: 0.5 });
  const pending = Promise.withResolvers<boolean>();
  newer.mockReturnValueOnce(pending.promise);
  key("a");
  for (let i = 0; i < 100; i++) image.dispatchEvent(new WheelEvent("wheel", { deltaY: 1 }));
  pointer("pointerdown");
  await render("A");
  pointer("pointerup", 480);
  pending.resolve(true);
  await drain();
  expect(newer.mock.calls.map(([action]) => action.kind)).toEqual(["text", "drag"]);
  expect(input).toHaveBeenCalledTimes(1);
});

test("resizing the screen during a drag cancels the gesture and releases keyboard focus", async () => {
  pointer("pointerdown");
  await render("A", input, 640);
  pointer("pointerup", 480);
  await drain();
  expect(input).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(image);
});

test("a stale frame cancels pending clicks and wheel motion before the image becomes live", async () => {
  const wheel = (deltaY: number) =>
    image.dispatchEvent(new WheelEvent("wheel", { deltaY, clientX: 240, clientY: 270 }));
  wheel(20);
  pointer("pointerdown");
  pointer("pointerup");
  await render("A", input, 960, false);
  expect(document.activeElement).not.toBe(image);
  expect(image.tabIndex).toBe(-1);
  image.focus();
  expect(document.activeElement).not.toBe(image);
  expect(key("a")).toBe(false);
  wheel(80);
  await render("A");
  wheel(20);
  await drain();
  expect(input).not.toHaveBeenCalled();
  wheel(-80);
  expect(input).toHaveBeenCalledExactlyOnceWith({ kind: "scroll", x: 0.25, y: 0.5, delta: 2 });
});

test.each(["blur", "window", "Escape", "device", "failed", "stale", "overflow"])(
  "%s cancels unsent input without replaying it on refocus",
  async (reason) => {
    const first = Promise.withResolvers<boolean>();
    input.mockReturnValueOnce(first.promise);
    image.focus();
    key("a");
    await act(async () => vi.advanceTimersByTimeAsync(50));
    key("b");
    key("Enter");
    if (reason === "blur") image.blur();
    if (reason === "window")
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
    if (reason === "Escape") key("Escape");
    if (reason === "device") await render("B");
    if (reason === "stale") await act(async () => vi.advanceTimersByTimeAsync(3000));
    if (reason === "overflow") for (let i = 0; i < 300; i++) key("x");
    first.resolve(reason !== "failed");
    await drain();
    expect(input).toHaveBeenCalledExactlyOnceWith({ kind: "text", text: "a" });
    expect(document.activeElement).not.toBe(image);
    image.focus();
    key("z");
    await drain();
    expect(input).toHaveBeenCalledTimes(2);
    expect(input).toHaveBeenLastCalledWith({ kind: "text", text: "z" });
  },
);
