import { useLayoutEffect, useRef, useState } from "react";
import { useMessageFocus } from "./message-focus";

export function useConversationScroll(sessionId: string | undefined) {
  const focus = useMessageFocus();
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const bottom = () => {
    follow.current = true;
    setAtBottom(true);
    const el = scroll.current;
    if (el && el.clientHeight > 0) {
      const end = Math.max(0, el.scrollHeight - el.clientHeight);
      if (Math.abs(el.scrollTop - end) > 1) el.scrollTop = end;
    }
  };
  useLayoutEffect(() => {
    bottom();
  }, [sessionId]);
  useLayoutEffect(() => {
    if (focus.sessionId !== sessionId || !focus.messageId) return;
    const element = document.getElementById(`message-${focus.messageId}`);
    if (!element || !scroll.current?.contains(element)) return;
    follow.current = false;
    element.scrollIntoView({ block: "center" });
    const el = scroll.current;
    const near = !el || el.scrollHeight - el.clientHeight - Math.max(0, el.scrollTop) < 40;
    follow.current = near;
    setAtBottom(near);
    useMessageFocus.setState({ sessionId: "", messageId: "" });
  }, [sessionId, focus.revision]);
  useLayoutEffect(() => {
    const el = scroll.current;
    const body = content.current;
    if (!el || !body) return;
    let readingAnchor: { element: HTMLElement; offset: number } | undefined;
    let measuredHeight = el.scrollHeight;
    let measuredViewport = el.clientHeight;
    const rememberAnchor = () => {
      if (follow.current) {
        readingAnchor = undefined;
        return;
      }
      const messages = body.querySelector(".messages")?.children;
      if (!messages?.length) return;
      const top = el.getBoundingClientRect().top;
      // Message positions are ordered. Avoid measuring every old message on
      // every scroll event, including content hidden by content-visibility.
      let low = 0,
        high = messages.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (messages[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
        else high = mid;
      }
      const element = messages[low] as HTMLElement | undefined;
      if (element?.classList.contains("message"))
        readingAnchor = { element, offset: element.getBoundingClientRect().top - top };
    };
    const sync = () => {
      if (!el.clientHeight || !el.clientWidth) return;
      // WebKit can report an intermediate scroll offset before the layout
      // notification. ResizeObserver owns scroll writes for geometry changes.
      if (el.scrollHeight !== measuredHeight || el.clientHeight !== measuredViewport) return;
      const near = measuredHeight - Math.max(0, el.scrollTop) - measuredViewport < 40;
      setAtBottom(near);
      follow.current = near;
      rememberAnchor();
    };
    const wheel = (e: WheelEvent) => {
      if (e.deltaY < 0 && el.scrollTop > 0) pauseFollowing();
    };
    const pauseFollowing = () => {
      if (!follow.current) return;
      follow.current = false;
      rememberAnchor();
    };
    const keyboard = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target?.closest("input,textarea,[contenteditable=true]")) return;
      if (["ArrowUp", "PageUp", "Home"].includes(e.key) && el.scrollTop > 0) pauseFollowing();
    };
    const resize = new ResizeObserver(() => {
      if (!el.clientHeight || !el.clientWidth) return;
      measuredHeight = el.scrollHeight;
      measuredViewport = el.clientHeight;
      if (follow.current) {
        bottom();
        return;
      }
      // Preserve the visible message when a worker formats history or older
      // rows mount. Leave user-initiated scrolling to the browser.
      if (readingAnchor?.element.isConnected) {
        const delta =
          readingAnchor.element.getBoundingClientRect().top -
          el.getBoundingClientRect().top -
          readingAnchor.offset;
        if (Math.abs(delta) > 0.5) el.scrollTop += delta;
      }
    });
    resize.observe(el);
    resize.observe(body);
    el.addEventListener("scroll", sync, { passive: true });
    el.addEventListener("wheel", wheel, { passive: true });
    el.addEventListener("touchmove", pauseFollowing, { passive: true });
    el.addEventListener("keydown", keyboard);
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", sync);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchmove", pauseFollowing);
      el.removeEventListener("keydown", keyboard);
    };
  }, [sessionId]);
  return { scroll, content, atBottom, bottom };
}
