import { useEffect, useMemo, useRef } from "react";
import { Dimensions, PanResponder, Platform, type View } from "react-native";

/** Also embedded in sandboxed HTML previews; keep this function self contained. */
export function listenForArtifactSwipe(
  root: HTMLElement | Document,
  onSwipe: (direction: -1 | 1) => void,
  relayId?: string,
) {
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument!;
  const win = doc.defaultView!;
  let start: { id: number; x: number; y: number; time: number; target: Element } | undefined;
  let horizontal = false;
  const reset = () => {
    start = undefined;
    horizontal = false;
  };
  const selected = () => !!win.getSelection()?.toString();
  const begin = (event: TouchEvent) => {
    reset();
    if (event.touches.length !== 1 || selected() || (win.visualViewport?.scale || 1) > 1.05) return;
    const node = event.target as Node;
    const target = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!target) return;
    if (
      target.closest(
        'a,button,input,textarea,select,iframe,video,audio,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="slider"],[data-artifact-no-swipe]',
      )
    )
      return;
    const touch = event.touches[0];
    // Leave the system's back/forward edge gestures available.
    if (touch.clientX < 24 || touch.clientX > win.innerWidth - 24) return;
    start = {
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      target,
    };
  };
  const move = (event: TouchEvent) => {
    if (!start) return;
    if (event.touches.length !== 1 || selected() || Date.now() - start.time > 700) {
      reset();
      return;
    }
    const touch = Array.from(event.touches).find((entry) => entry.identifier === start!.id);
    if (!touch) {
      reset();
      return;
    }
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (!horizontal) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 12) return;
      if (Math.abs(dx) <= Math.abs(dy) * 1.5) {
        reset();
        return;
      }
      for (let element: Element | null = start.target; element; element = element.parentElement) {
        const style = win.getComputedStyle(element);
        if (element.scrollWidth > element.clientWidth + 2 && /auto|scroll/.test(style.overflowX)) {
          reset();
          return;
        }
        if (element === root || element === doc.documentElement) break;
      }
      horizontal = true;
    }
    if (event.cancelable) event.preventDefault();
  };
  const end = (event: TouchEvent) => {
    const gesture = start;
    const accepted = horizontal;
    reset();
    if (!gesture || !accepted || selected() || Date.now() - gesture.time > 700) return;
    const touch = Array.from(event.changedTouches).find((entry) => entry.identifier === gesture.id);
    if (!touch) return;
    const dx = touch.clientX - gesture.x;
    const dy = touch.clientY - gesture.y;
    if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5) onSwipe(dx < 0 ? 1 : -1);
  };
  const receiveTouch = (event: MessageEvent) => {
    const data = event.data;
    if (
      !relayId ||
      event.source !== win.parent ||
      data?.type !== "lumo-artifact-touch" ||
      data.id !== relayId ||
      !Array.isArray(data.touches) ||
      !Array.isArray(data.changedTouches)
    )
      return;
    const point = data.touches[0] || data.changedTouches[0];
    const target = point && doc.elementFromPoint(point.clientX, point.clientY);
    const touch = { ...data, target, cancelable: false } as unknown as TouchEvent;
    if (data.phase === "touchstart" && target) begin(touch);
    else if (data.phase === "touchmove") move(touch);
    else if (data.phase === "touchend") end(touch);
    else if (data.phase === "touchcancel") reset();
  };
  root.addEventListener("touchstart", begin as EventListener, { passive: true });
  root.addEventListener("touchmove", move as EventListener, { passive: false });
  root.addEventListener("touchend", end as EventListener);
  root.addEventListener("touchcancel", reset);
  if (relayId) win.addEventListener("message", receiveTouch);
  return () => {
    root.removeEventListener("touchstart", begin as EventListener);
    root.removeEventListener("touchmove", move as EventListener);
    root.removeEventListener("touchend", end as EventListener);
    root.removeEventListener("touchcancel", reset);
    if (relayId) win.removeEventListener("message", receiveTouch);
  };
}

export function useArtifactSwipe(enabled: boolean, onSwipe: (direction: -1 | 1) => void) {
  const ref = useRef<View>(null);
  const latest = useRef({ enabled, onSwipe });
  latest.current = { enabled, onSwipe };
  const started = useRef(0);
  const interrupted = useRef(false);
  const gesture = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponderCapture: (event) => {
          started.current = Date.now();
          const x = event.nativeEvent.pageX;
          interrupted.current =
            event.nativeEvent.touches.length !== 1 ||
            x < 24 ||
            x > Dimensions.get("window").width - 24;
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_, state) => {
          if (state.numberActiveTouches !== 1) interrupted.current = true;
          if (
            Math.max(Math.abs(state.dx), Math.abs(state.dy)) >= 12 &&
            Math.abs(state.dx) <= Math.abs(state.dy) * 1.5
          )
            interrupted.current = true;
          return (
            latest.current.enabled &&
            !interrupted.current &&
            Date.now() - started.current < 700 &&
            Math.abs(state.dx) > 12 &&
            Math.abs(state.dx) > Math.abs(state.dy) * 1.5
          );
        },
        onPanResponderMove: (_, state) => {
          if (state.numberActiveTouches !== 1) interrupted.current = true;
        },
        onPanResponderRelease: (_, state) => {
          if (
            latest.current.enabled &&
            !interrupted.current &&
            Date.now() - started.current < 700 &&
            Math.abs(state.dx) >= 50 &&
            Math.abs(state.dx) > Math.abs(state.dy) * 1.5
          )
            latest.current.onSwipe(state.dx < 0 ? 1 : -1);
        },
        onPanResponderTerminate: () => {
          interrupted.current = true;
        },
      }),
    [],
  );
  useEffect(() => {
    if (Platform.OS !== "web" || !enabled || !ref.current) return;
    return listenForArtifactSwipe(ref.current as unknown as HTMLElement, (direction) => {
      if (latest.current.enabled) latest.current.onSwipe(direction);
    });
  }, [enabled]);
  return { ref, ...(Platform.OS === "web" ? {} : gesture.panHandlers) };
}
