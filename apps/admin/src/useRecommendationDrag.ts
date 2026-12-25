import { useEffect, useRef, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import { canAnimate, subscribeMotion } from "@lumo/ui/motion";

type SortRow = { id: number; element: HTMLTableRowElement; bounds: DOMRect };
type Drag = {
  pointerId: number;
  handle: HTMLButtonElement;
  rows: SortRow[];
  source: number;
  target: number;
  startY: number;
  startScroll: number;
  y: number;
  started: boolean;
  frame?: number;
};

export function useRecommendationDrag(disabled: boolean, view: string) {
  const table = useRef<HTMLTableElement>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const animations = useRef(new Set<Animation>());

  function stopAnimations() {
    for (const animation of animations.current) animation.cancel();
    animations.current.clear();
  }

  function clearDrag() {
    const gesture = drag.current;
    if (!gesture) return;
    drag.current = null;
    cancelAnimationFrame(gesture.frame);
    delete table.current?.dataset.sorting;
    for (const row of gesture.rows) {
      row.element.style.removeProperty("transform");
      delete row.element.dataset.dragging;
    }
    if (gesture.handle.hasPointerCapture(gesture.pointerId))
      gesture.handle.releasePointerCapture(gesture.pointerId);
  }

  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearDrag();
    };
    const unsubscribe = subscribeMotion(() => {
      if (!canAnimate()) stopAnimations();
      if (document.hidden) clearDrag();
    });
    window.addEventListener("blur", clearDrag);
    document.addEventListener("keydown", cancel);
    return () => {
      unsubscribe();
      window.removeEventListener("blur", clearDrag);
      document.removeEventListener("keydown", cancel);
      clearDrag();
      stopAnimations();
    };
  }, []);

  useEffect(() => {
    clearDrag();
  }, [disabled, view]);

  function rowElements() {
    return [...(table.current?.tBodies[0]?.rows ?? [])];
  }

  function animateMove(update: () => void) {
    const activeTable = table.current;
    if (!activeTable || !canAnimate()) {
      clearDrag();
      update();
      return;
    }

    const before = new Map(rowElements().map((row) => [row, row.getBoundingClientRect().top]));
    stopAnimations();
    clearDrag();
    flushSync(update);
    const after = rowElements().map((row) => ({
      row,
      offset:
        (before.get(row) ?? row.getBoundingClientRect().top) - row.getBoundingClientRect().top,
    }));
    const style = getComputedStyle(activeTable);
    const time = style.getPropertyValue("--motion-enter").trim();
    const duration = parseFloat(time) * (time.endsWith("ms") ? 1 : 1000) || 180;
    const easing = style.getPropertyValue("--motion-ease-out").trim() || "ease-out";
    for (const { row, offset } of after) {
      if (Math.abs(offset) < 1) continue;
      const animation = row.animate(
        [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0)" }],
        { duration, easing },
      );
      animations.current.add(animation);
      const remove = () => animations.current.delete(animation);
      void animation.finished.then(remove, remove);
    }
  }

  function paint(gesture: Drag) {
    const { rows, source } = gesture;
    const origin = rows[source].bounds;
    const delta = gesture.y - gesture.startY + window.scrollY - gesture.startScroll;
    const center = origin.top + origin.height / 2 + delta;
    let target = source;
    while (target > 0 && center < rows[target - 1].bounds.top + rows[target - 1].bounds.height / 2)
      target--;
    while (
      target < rows.length - 1 &&
      center > rows[target + 1].bounds.top + rows[target + 1].bounds.height / 2
    )
      target++;
    for (let index = 0; index < rows.length; index++) {
      let shift = 0;
      if (index === source) shift = delta;
      else if (index > source && index <= target) shift = -origin.height;
      else if (index < source && index >= target) shift = origin.height;
      rows[index].element.style.transform = shift ? `translateY(${shift}px)` : "";
    }
    gesture.target = target;
  }

  return {
    table,
    onPointerDown(event: PointerEvent<HTMLButtonElement>, id: number) {
      suppressClick.current = false;
      if (disabled || drag.current || !event.isPrimary || event.button !== 0) return;
      stopAnimations();
      const rows = rowElements().map((element) => ({
        id: Number(element.dataset.itemId),
        element,
        bounds: element.getBoundingClientRect(),
      }));
      const source = rows.findIndex((row) => row.id === id);
      if (source < 0 || rows.length < 2) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        pointerId: event.pointerId,
        handle: event.currentTarget,
        rows,
        source,
        target: source,
        startY: event.clientY,
        startScroll: window.scrollY,
        y: event.clientY,
        started: false,
      };
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const gesture = drag.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gesture.y = event.clientY;
      if (!gesture.started) {
        if (Math.abs(gesture.y - gesture.startY) < 6) return;
        gesture.started = true;
        suppressClick.current = true;
        table.current.dataset.sorting = "";
        gesture.rows[gesture.source].element.dataset.dragging = "";
      }
      gesture.frame ??= requestAnimationFrame(() => {
        gesture.frame = undefined;
        paint(gesture);
      });
    },
    onPointerUp(
      event: PointerEvent<HTMLButtonElement>,
      move: (id: number, targetId: number) => void,
    ) {
      const gesture = drag.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (!gesture.started) return clearDrag();
      gesture.y = event.clientY;
      paint(gesture);
      const bounds = table.current.tBodies[0].getBoundingClientRect();
      const inside =
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom;
      animateMove(() => {
        if (inside && gesture.source !== gesture.target)
          move(gesture.rows[gesture.source].id, gesture.rows[gesture.target].id);
      });
    },
    cancelPointer(event: PointerEvent<HTMLButtonElement>) {
      if (drag.current?.pointerId === event.pointerId) clearDrag();
    },
    canOpenMove(clickDetail: number) {
      return !clickDetail || !suppressClick.current;
    },
  };
}
