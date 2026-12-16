export type ConversationScrollPosition = {
  y: number;
  height: number;
  follow: boolean;
  anchorId?: string;
  anchorOffset?: number;
};
type Anchor = { element?: HTMLElement; id: string; offset: number };
type LayoutAnchor = { id: string; offset: number } | "bottom";
const controllers = new WeakMap<
  HTMLElement,
  { reconcile: () => void; preserve: (anchor: LayoutAnchor) => void }
>();

/** Virtual history commits restore the viewport in the same layout phase. */
export function reconcileConversationScroll(viewport: HTMLElement) {
  controllers.get(viewport)?.reconcile();
}
export function preserveConversationScroll(viewport: HTMLElement, anchor: LayoutAnchor) {
  controllers.get(viewport)?.preserve(anchor);
}

/** Layout changes preserve reader intent. Only scrolling changes follow mode. */
export function createConversationScroll(
  viewport: HTMLElement,
  content: HTMLElement,
  options: {
    rowSelector?: string;
    initial?: ConversationScrollPosition;
    onChange?: (position: ConversationScrollPosition) => void;
  } = {},
) {
  let follow = options.initial?.follow ?? true;
  let anchor: Anchor | undefined;
  let y = options.initial?.y ?? viewport.scrollTop;
  let height = viewport.scrollHeight;
  let width = viewport.clientWidth;
  let viewportHeight = viewport.clientHeight;
  let hidden = !width || !viewportHeight;
  let touchY = 0;
  let scrollIntent = false;
  const rows = () => content.querySelectorAll<HTMLElement>(options.rowSelector || ".message");
  const nearBottom = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 40;
  const publish = () =>
    options.onChange?.({ y, height, follow, anchorId: anchor?.id, anchorOffset: anchor?.offset });
  const remember = () => {
    anchor = undefined;
    if (follow) return;
    const items = rows();
    const top = viewport.getBoundingClientRect().top;
    let low = 0,
      high = items.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (items[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
      else high = mid;
    }
    const element = items[low];
    if (element)
      anchor = { element, id: element.id, offset: element.getBoundingClientRect().top - top };
  };
  const write = (next: number) => {
    viewport.scrollTop = Math.max(0, next);
    y = viewport.scrollTop;
  };
  const reconcile = () => {
    if (!viewport.clientWidth || !viewport.clientHeight) {
      hidden = true;
      return;
    }
    const restoring = hidden;
    hidden = false;
    // WebKit can change scrollTop while a tab has no layout. Its first visible
    // layout restores the saved reading position instead of adopting that move.
    // A stream commit can precede the browser's scroll event. Adopt that
    // movement before restoring layout, so reading never snaps backwards.
    const end = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const clamped = y > end && Math.abs(viewport.scrollTop - end) < 1;
    if (!restoring && Math.abs(viewport.scrollTop - y) > 1 && (scrollIntent || !clamped)) {
      follow = nearBottom();
      y = viewport.scrollTop;
      remember();
      scrollIntent = false;
    }
    if (follow) write(viewport.scrollHeight - viewport.clientHeight);
    else {
      const element = anchor?.element?.isConnected
        ? anchor.element
        : anchor?.id
          ? document.getElementById(anchor.id)
          : undefined;
      if (element && viewport.contains(element) && anchor) {
        const bounds = element.getBoundingClientRect();
        // A parsed message or collapsed trace can become shorter than the
        // saved position inside it. Keep the reader in that message instead
        // of restoring an offset beyond its end into a virtual spacer.
        if (anchor.offset < 0 && bounds.height + anchor.offset <= 0)
          anchor.offset = -Math.max(0, bounds.height - viewport.clientHeight);
        const delta = bounds.top - viewport.getBoundingClientRect().top - anchor.offset;
        if (Math.abs(delta) > 0.5) write(viewport.scrollTop + delta);
      } else write(y);
    }
    height = viewport.scrollHeight;
    width = viewport.clientWidth;
    viewportHeight = viewport.clientHeight;
    y = viewport.scrollTop;
    publish();
  };
  const geometryChanged = () =>
    height !== viewport.scrollHeight ||
    width !== viewport.clientWidth ||
    viewportHeight !== viewport.clientHeight;
  const scroll = () => {
    if (!viewport.clientHeight || !viewport.clientWidth) {
      hidden = true;
      return;
    }
    if (geometryChanged()) {
      reconcile();
      return;
    }
    // Restoring an anchor emits a scroll event too. Re-selecting the first
    // visible row here can lose the original row when a wider layout makes
    // it shorter than its saved negative offset.
    if (Math.abs(viewport.scrollTop - y) <= 1 && !scrollIntent) return;
    if (Math.abs(viewport.scrollTop - y) > 1) follow = nearBottom();
    y = viewport.scrollTop;
    remember();
    scrollIntent = false;
    publish();
  };
  const pause = () => {
    if (follow) {
      follow = false;
      remember();
    }
  };
  const wheel = (event: WheelEvent) => {
    if (event.deltaY) scrollIntent = true;
    if (event.deltaY < 0 && viewport.scrollTop > 0) pause();
  };
  const touchStart = (event: TouchEvent) => {
    touchY = event.touches[0]?.clientY || 0;
  };
  const touchMove = (event: TouchEvent) => {
    const next = event.touches[0]?.clientY || touchY;
    if (next > touchY && viewport.scrollTop > 0) pause();
    if (next !== touchY) scrollIntent = true;
    touchY = next;
  };
  const keyboard = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement)?.closest("input,textarea,[contenteditable=true]")) return;
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key))
      scrollIntent = true;
    if (["ArrowUp", "PageUp", "Home"].includes(event.key) && viewport.scrollTop > 0) pause();
  };
  const resize = new ResizeObserver(reconcile);
  resize.observe(viewport);
  resize.observe(content);
  const mutations = new MutationObserver(reconcile);
  mutations.observe(content, { childList: true, characterData: true, subtree: true });
  viewport.addEventListener("scroll", scroll, { passive: true, capture: true });
  viewport.addEventListener("wheel", wheel, { passive: true });
  viewport.addEventListener("touchstart", touchStart, { passive: true });
  viewport.addEventListener("touchmove", touchMove, { passive: true });
  viewport.addEventListener("keydown", keyboard);
  controllers.set(viewport, {
    reconcile,
    preserve(next) {
      scrollIntent = false;
      y = viewport.scrollTop;
      follow = next === "bottom";
      anchor =
        next === "bottom"
          ? undefined
          : { ...next, element: document.getElementById(next.id) || undefined };
    },
  });
  if (!follow) {
    const element = options.initial?.anchorId
      ? document.getElementById(options.initial.anchorId)
      : null;
    if (element && content.contains(element))
      anchor = { element, id: element.id, offset: options.initial?.anchorOffset || 0 };
    else {
      write(y);
      remember();
    }
  }
  // The saved position is a restoration target, not a scroll the reader made
  // in this newly mounted viewport.
  y = viewport.scrollTop;
  reconcile();
  return {
    reconcile,
    capture: remember,
    bottom() {
      follow = true;
      anchor = undefined;
      reconcile();
    },
    focus(element: HTMLElement) {
      follow = false;
      element.scrollIntoView({ block: "center" });
      y = viewport.scrollTop;
      follow = nearBottom();
      remember();
      publish();
    },
    destroy() {
      controllers.delete(viewport);
      resize.disconnect();
      mutations.disconnect();
      viewport.removeEventListener("scroll", scroll, true);
      viewport.removeEventListener("wheel", wheel);
      viewport.removeEventListener("touchstart", touchStart);
      viewport.removeEventListener("touchmove", touchMove);
      viewport.removeEventListener("keydown", keyboard);
    },
  };
}
