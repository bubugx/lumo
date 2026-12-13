import { test } from "node:test";
import assert from "node:assert/strict";
import { bindCanvasGestures } from "../src/canvas-gestures.ts";

function fixture() {
  const element = Object.assign(new EventTarget(), {
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
  });
  let camera = { zoom: 0.5, pan: { x: 20, y: 30 } };
  const unbind = bindCanvasGestures(
    element,
    () => camera,
    (value) => {
      camera = value;
    },
  );
  const send = (type, properties) => {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      clientX: 300,
      clientY: 250,
      deltaMode: 0,
      deltaX: 0,
      deltaY: 0,
      ...properties,
    });
    element.dispatchEvent(event);
    return event;
  };
  return { send, unbind, camera: () => camera };
}
const close = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 0.000001, `${actual} != ${expected}`);

test("a burst of tiny trackpad deltas accumulates and keeps the zoom anchor fixed", () => {
  const view = fixture();
  for (let i = 0; i < 100; i++)
    assert.ok(view.send("wheel", { deltaY: -0.25, ctrlKey: true }).defaultPrevented);
  const { zoom, pan } = view.camera();
  close(zoom, 0.5 * Math.exp(0.25));
  close((200 - pan.x) / zoom, 360);
  close((200 - pan.y) / zoom, 340);
  for (let i = 0; i < 100; i++) view.send("wheel", { deltaX: 0.5, deltaY: 0.25 });
  close(view.camera().pan.x, pan.x - 50);
  close(view.camera().pan.y, pan.y - 25);
});

test("WebKit pinch scales and pans without applying simultaneous wheel input twice", () => {
  const view = fixture();
  view.send("gesturestart", { scale: 1 });
  view.send("wheel", { deltaY: -50, ctrlKey: true });
  assert.equal(view.camera().zoom, 0.5);
  view.send("gesturechange", { scale: 1.2, clientX: 310, clientY: 255 });
  view.send("gesturechange", { scale: 1.5, clientX: 320, clientY: 260 });
  const { zoom, pan } = view.camera();
  close(zoom, 0.75);
  close((220 - pan.x) / zoom, 360);
  close((210 - pan.y) / zoom, 340);
  assert.ok(view.send("gestureend", {}).defaultPrevented);
  view.send("wheel", { deltaX: 10 });
  close(view.camera().pan.x, pan.x - 10);
});

test("mouse line/page deltas, zoom limits and listener cleanup work", () => {
  const view = fixture();
  view.send("wheel", { deltaY: 2, deltaMode: 1 });
  close(view.camera().pan.y, -2);
  view.send("wheel", { deltaX: 1, deltaMode: 2 });
  close(view.camera().pan.x, -780);
  view.send("wheel", { deltaY: -10000, ctrlKey: true });
  close(view.camera().zoom, 8);
  view.send("wheel", { deltaY: 10000, ctrlKey: true });
  close(view.camera().zoom, 0.05);
  const before = view.camera();
  view.unbind();
  assert.equal(view.send("wheel", { deltaY: 30 }).defaultPrevented, false);
  assert.equal(view.camera(), before);
});
