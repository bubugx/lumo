import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMessageFocus } from "./message-focus";

export function useConversationScroll(
  sessionId: string | undefined,
  revision: unknown,
) {
  const focus = useMessageFocus();
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    frame = useRef(0);
  const activating = useRef(false);
  const [atBottom, setAtBottom] = useState(true);
  const bottom = () => {
    follow.current = true;
    setAtBottom(true);
    const el = scroll.current;
    if (el) el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
  };
  const schedule = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (follow.current) bottom();
    });
  };
  useLayoutEffect(() => {
    activating.current = true;
    follow.current = true;
    bottom();
    // Message layout and native WebView scroll events can arrive after commit.
    // Keep following during activation until the second measured frame.
    let nextFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      if (follow.current) bottom();
      nextFrame = requestAnimationFrame(() => {
        if (follow.current) bottom();
        activating.current = false;
      });
    });
    return () => { cancelAnimationFrame(firstFrame); cancelAnimationFrame(nextFrame); cancelAnimationFrame(frame.current); };
  }, [sessionId]);
  useLayoutEffect(() => {
    if (focus.sessionId !== sessionId || !focus.messageId) return;
    const element = document.getElementById(`message-${focus.messageId}`);
    if (!element || !scroll.current?.contains(element)) return;
    follow.current = false;
    cancelAnimationFrame(frame.current);
    element.scrollIntoView({ block: "center" });
    const el = scroll.current;
    const near = !el || el.scrollHeight - el.clientHeight - Math.max(0, el.scrollTop) < 40;
    follow.current = near;
    setAtBottom(near);
    useMessageFocus.setState({ sessionId: "", messageId: "" });
  }, [sessionId, focus.revision]);
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    let readingAnchor: { element: HTMLElement; offset: number } | undefined;
    let measuredHeight = el.scrollHeight, measuredViewport = el.clientHeight;
    const rememberAnchor = () => {
      if (follow.current) { readingAnchor = undefined; return; }
      const messages = el.querySelector(".messages")?.children;
      if (!messages?.length) return;
      const top = el.getBoundingClientRect().top;
      // Message positions are ordered. Avoid measuring every old message on
      // every scroll event, including content hidden by content-visibility.
      let low = 0, high = messages.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (messages[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
        else high = mid;
      }
      const element = messages[low] as HTMLElement | undefined;
      if (element?.classList.contains("message")) readingAnchor = { element, offset: element.getBoundingClientRect().top - top };
    };
    const sync = () => {
      const resized = el.scrollHeight !== measuredHeight || el.clientHeight !== measuredViewport;
      measuredHeight = el.scrollHeight; measuredViewport = el.clientHeight;
      // Native scroll notifications can precede ResizeObserver when Markdown
      // grows. A layout change is not a request to leave follow mode.
      if (resized && follow.current) { bottom(); return; }
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      if (activating.current) return;
      setAtBottom(near);
      follow.current = near;
      rememberAnchor();
    };
    const wheel = (e: WheelEvent) => {
      if (e.deltaY < 0 && el.scrollHeight - el.clientHeight > 40) {
        activating.current = false;
        follow.current = false;
        cancelAnimationFrame(frame.current);
        // Pause following before the browser applies the wheel, but only show
        // the return button after measuring a real distance from the bottom.
        frame.current = requestAnimationFrame(sync);
      }
    };
    const touch = () => { activating.current = false; follow.current = false; cancelAnimationFrame(frame.current); };
    const keyboard = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target?.closest("input,textarea,[contenteditable=true]")) return;
      if (["ArrowUp", "PageUp", "Home"].includes(e.key)) touch();
    };
    const resize = new ResizeObserver(() => {
      // Worker formatting and offscreen layout can change heights above the
      // reader. Preserve the visible message, also on WebViews without native
      // scroll anchoring. Native anchoring, when present, yields a zero delta.
      if (!follow.current && readingAnchor?.element.isConnected) {
        const delta = readingAnchor.element.getBoundingClientRect().top - el.getBoundingClientRect().top - readingAnchor.offset;
        if (Math.abs(delta) > 0.5) el.scrollTop += delta;
      }
      // ResizeObserver runs before paint. Waiting for another animation frame
      // exposes one frame at the old scroll offset after cards/Markdown resize.
      if (follow.current) bottom();
      else sync();
      measuredHeight = el.scrollHeight; measuredViewport = el.clientHeight;
    });
    const observe = () => {
      resize.disconnect();
      resize.observe(el);
      for (const child of el.children) resize.observe(child);
    };
    const mutation = new MutationObserver(() => {
      observe();
      if (follow.current) schedule();
    });
    observe();
    mutation.observe(el, { childList: true });
    el.addEventListener("scroll", sync, { passive: true });
    el.addEventListener("wheel", wheel, { passive: true });
    el.addEventListener("touchstart", touch, { passive: true });
    el.addEventListener("keydown", keyboard);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      cancelAnimationFrame(frame.current);
      el.removeEventListener("scroll", sync);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchstart", touch);
      el.removeEventListener("keydown", keyboard);
    };
  }, [sessionId]);
  useEffect(() => {
    if (follow.current) schedule();
  }, [revision]);
  return { scroll, atBottom, bottom };
}
