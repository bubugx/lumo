import { expect, it, vi } from "vitest";
import { listenForSearchShortcut } from "../src/lib/search-shortcut";

function harness(includeChord = true) {
  const target = new EventTarget(),
    open = vi.fn();
  const off = listenForSearchShortcut(target as Window, open, includeChord);
  let time = 0;
  const key = (type: string, key = "Shift", data: object = {}, delay = 30) => {
    time += delay;
    const event = new Event(type, { cancelable: true });
    Object.assign(event, { key, ...data });
    Object.defineProperty(event, "timeStamp", { value: time });
    target.dispatchEvent(event);
    return event;
  };
  const tap = () => {
    key("keydown");
    key("keyup");
  };
  return { target, open, off, key, tap };
}
it("opens after two quick clean taps and supports Cmd/Ctrl+K", () => {
  const h = harness();
  h.tap();
  expect(h.open).not.toHaveBeenCalled();
  h.tap();
  expect(h.open).toHaveBeenCalledOnce();
  h.key("keydown", "k", { metaKey: true });
  h.key("keydown", "k", { ctrlKey: true });
  expect(h.open).toHaveBeenCalledTimes(3);
  h.off();
  h.tap();
  h.tap();
  expect(h.open).toHaveBeenCalledTimes(3);
});
it("keeps double Shift available when the app manages the search chord", () => {
  const h = harness(false);
  expect(h.key("keydown", "k", { metaKey: true }).defaultPrevented).toBe(false);
  expect(h.key("keydown", "k", { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(h.open).not.toHaveBeenCalled();
  h.tap();
  h.tap();
  expect(h.open).toHaveBeenCalledOnce();
  h.off();
});
it("never treats typing, modifiers, composition, long holds, slow taps, repeat or focus loss as double Shift", () => {
  for (const interruption of [
    (h: ReturnType<typeof harness>) => {
      h.key("keydown", "A");
      h.key("keyup", "A");
    },
    (h: ReturnType<typeof harness>) => {
      h.key("keydown", "Shift", { ctrlKey: true });
      h.key("keyup");
    },
    (h: ReturnType<typeof harness>) => {
      h.key("keydown", "Shift", { isComposing: true });
      h.key("keyup");
    },
    (h: ReturnType<typeof harness>) => {
      h.key("keydown");
      h.key("keyup", "Shift", {}, 350);
    },
    (h: ReturnType<typeof harness>) => {
      h.key("keydown");
      h.key("keyup", "Shift", {}, 600);
    },
    (h: ReturnType<typeof harness>) => {
      h.key("keydown");
      h.key("keydown", "Shift", { repeat: true });
      h.key("keyup");
    },
    (h: ReturnType<typeof harness>) => {
      h.target.dispatchEvent(new Event("blur"));
    },
    (h: ReturnType<typeof harness>) => {
      h.target.dispatchEvent(new Event("pointerdown"));
    },
  ]) {
    const h = harness();
    h.tap();
    interruption(h);
    h.tap();
    expect(h.open).not.toHaveBeenCalled();
    h.off();
  }
});
