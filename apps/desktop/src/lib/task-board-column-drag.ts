import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { canAnimate, subscribeMotion } from "@lumo/ui/motion";
import { inboxStages, type InboxBoardStage } from "./task-board-columns";

type Column = {
  stage: InboxBoardStage;
  element: HTMLElement;
  bounds: DOMRect;
  transform: string;
  transition: string;
};
type Gesture = {
  pointerId: number;
  handle: HTMLElement;
  columns: Column[];
  source: Column;
  index: number;
  target: number;
  x: number;
  y: number;
  point: { x: number; y: number };
  scrollLeft: number;
  started: boolean;
  settling: boolean;
  preview?: HTMLElement;
};

/** Keep the live columns in place until a handle drag commits its new order. */
export function useTaskBoardColumnDrag(
  board: RefObject<HTMLDivElement | null>,
  options: {
    disabled: boolean;
    order: InboxBoardStage[];
    onReorder: (stage: InboxBoardStage, target: InboxBoardStage) => void;
    onStart: () => void;
  },
) {
  const [dragging, setDragging] = useState<InboxBoardStage>();
  const [announcement, setAnnouncement] = useState("");
  const gesture = useRef<Gesture | undefined>(undefined);
  const latest = useRef(options);
  latest.current = options;
  const cancel = useRef<() => void>(() => {});
  const suppressClick = useRef(false);

  useEffect(() => {
    const scroller = board.current;
    if (!scroller) return;
    let frame: number | undefined;
    let landing: Animation | undefined;
    const shifting = new Set<Animation>();
    const label = (stage: InboxBoardStage) =>
      inboxStages.find((entry) => entry.id === stage)!.label;
    const timing = () => {
      const style = getComputedStyle(scroller);
      const time = style.getPropertyValue("--motion-enter").trim();
      return {
        duration: parseFloat(time) * (time.endsWith("ms") ? 1 : 1000) || 180,
        easing: style.getPropertyValue("--motion-ease-out").trim() || "ease-out",
      };
    };
    const restore = (active: Gesture) => {
      for (const column of active.columns) {
        column.element.style.transition = "none";
        column.element.style.transform = column.transform;
      }
    };
    const cleanup = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      const active = gesture.current;
      gesture.current = undefined;
      landing?.cancel();
      landing = undefined;
      for (const animation of shifting) animation.cancel();
      shifting.clear();
      if (!active) return;
      restore(active);
      for (const column of active.columns) column.element.style.transition = column.transition;
      active.source.element.classList.remove("is-column-dragging");
      active.preview?.remove();
      if (active.handle.hasPointerCapture(active.pointerId))
        active.handle.releasePointerCapture(active.pointerId);
      if (active.started && active.handle.isConnected && document.hasFocus())
        active.handle.focus({ preventScroll: true });
      setDragging(undefined);
    };
    cancel.current = cleanup;
    const place = (active: Gesture) => {
      const { duration, easing } = timing();
      const source = active.source.bounds;
      const destination = active.columns[active.target].bounds;
      for (let index = 0; index < active.columns.length; index++) {
        const column = active.columns[index];
        let x = 0;
        if (index === active.index) x = destination.left - source.left;
        else if (index > active.index && index <= active.target)
          x = active.columns[index - 1].bounds.left - column.bounds.left;
        else if (index < active.index && index >= active.target)
          x = active.columns[index + 1].bounds.left - column.bounds.left;
        column.element.style.transition = canAnimate()
          ? `transform ${duration}ms ${easing}`
          : "none";
        column.element.style.transform = `translate3d(${x}px, 0, 0)`;
      }
    };
    const paint = () => {
      frame = undefined;
      const active = gesture.current;
      if (!active?.started || active.settling) return;
      const { x, y } = active.point;
      const bounds = scroller.getBoundingClientRect();
      const inside = y >= bounds.top && y <= bounds.bottom;
      const before = scroller.scrollLeft;
      if (inside && x < bounds.left + 40)
        scroller.scrollLeft -= Math.min(18, (bounds.left + 40 - x) / 2);
      else if (inside && x > bounds.right - 40)
        scroller.scrollLeft += Math.min(18, (x - bounds.right + 40) / 2);
      const center = active.source.bounds.left + active.source.bounds.width / 2 + x - active.x;
      const scroll = scroller.scrollLeft - active.scrollLeft;
      let target = active.index;
      let distance = Infinity;
      for (let index = 0; index < active.columns.length; index++) {
        const column = active.columns[index].bounds;
        const delta = Math.abs(center - (column.left + column.width / 2 - scroll));
        if (delta < distance) {
          target = index;
          distance = delta;
        }
      }
      if (active.target !== target) {
        active.target = target;
        place(active);
      }
      if (active.preview)
        active.preview.style.transform = `translate3d(${active.source.bounds.left + x - active.x}px, ${active.source.bounds.top + y - active.y}px, 0)`;
      if (scroller.scrollLeft !== before) frame = requestAnimationFrame(paint);
    };
    const begin = (active: Gesture) => {
      active.started = true;
      active.handle.setPointerCapture(active.pointerId);
      suppressClick.current = true;
      const preview = active.source.element.cloneNode(true) as HTMLElement;
      for (const node of [preview, ...preview.querySelectorAll<HTMLElement>("*")])
        for (const attr of ["id", "data-board-column", "data-inbox-card", "data-task-id"])
          node.removeAttribute(attr);
      preview.classList.add("inbox-column-drag-preview");
      preview.setAttribute("aria-hidden", "true");
      preview.inert = true;
      Object.assign(preview.style, {
        width: `${active.source.bounds.width}px`,
        height: `${active.source.bounds.height}px`,
        minHeight: "0",
        transform: `translate3d(${active.source.bounds.left}px, ${active.source.bounds.top}px, 0)`,
      });
      scroller.parentElement!.append(preview);
      const sourceList = active.source.element.querySelector<HTMLElement>(".inbox-column-items");
      const previewList = preview.querySelector<HTMLElement>(".inbox-column-items");
      if (sourceList && previewList) previewList.scrollTop = sourceList.scrollTop;
      active.preview = preview;
      active.source.element.classList.add("is-column-dragging");
      setDragging(active.source.stage);
      setAnnouncement(`正在移动${label(active.source.stage)}列，松开以放置，按 Escape 取消`);
      latest.current.onStart();
    };
    const move = (event: globalThis.PointerEvent) => {
      const active = gesture.current;
      if (!active || active.settling || active.pointerId !== event.pointerId) return;
      if (!active.started) {
        if (Math.hypot(event.clientX - active.x, event.clientY - active.y) < 6) return;
        begin(active);
      }
      event.preventDefault();
      active.point = { x: event.clientX, y: event.clientY };
      frame ??= requestAnimationFrame(paint);
    };
    const finish = (commit: boolean, immediate = false) => {
      const active = gesture.current;
      if (!active || active.settling) return;
      if (!active.started) return cleanup();
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      active.settling = true;
      const target = active.columns[active.target];
      const before = active.columns.map((column) => column.element.getBoundingClientRect());
      if (commit && target.stage !== active.source.stage) {
        flushSync(() => latest.current.onReorder(active.source.stage, target.stage));
      }
      restore(active);
      const destination = active.source.element.getBoundingClientRect();
      if (!immediate && canAnimate())
        for (let index = 0; index < active.columns.length; index++) {
          const column = active.columns[index];
          if (column === active.source) continue;
          const x = before[index].left - column.element.getBoundingClientRect().left;
          if (Math.abs(x) < 1) continue;
          const animation = column.element.animate(
            [{ transform: `translate3d(${x}px, 0, 0)` }, { transform: "none" }],
            timing(),
          );
          shifting.add(animation);
          void animation.finished.then(
            () => shifting.delete(animation),
            () => {},
          );
        }
      setAnnouncement(
        commit
          ? `${label(active.source.stage)}列已移至第 ${active.target + 1} 位`
          : `已取消移动${label(active.source.stage)}列`,
      );
      if (!immediate && canAnimate() && active.preview) {
        landing = active.preview.animate(
          [
            { transform: active.preview.style.transform, opacity: 1 },
            {
              transform: `translate3d(${destination.left}px, ${destination.top}px, 0)`,
              opacity: 1,
            },
          ],
          { ...timing(), fill: "forwards" },
        );
        void landing.finished.then(cleanup, () => {});
      } else cleanup();
    };
    const up = (event: globalThis.PointerEvent) => {
      const active = gesture.current;
      if (!active || active.pointerId !== event.pointerId || active.settling) return;
      active.point = { x: event.clientX, y: event.clientY };
      if (active.started) paint();
      const bounds = scroller.getBoundingClientRect();
      finish(
        !latest.current.disabled &&
          event.clientX >= bounds.left &&
          event.clientX <= bounds.right &&
          event.clientY >= bounds.top &&
          event.clientY <= bounds.bottom,
      );
    };
    const lost = (event: globalThis.PointerEvent) => {
      if (gesture.current?.pointerId === event.pointerId) finish(false, true);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") finish(false);
    };
    const blur = () => finish(false, true);
    const unsubscribe = subscribeMotion(() => {
      if (document.hidden || document.documentElement.dataset.surface === "hidden") cleanup();
      else if (!canAnimate()) {
        if (gesture.current?.settling) cleanup();
        else if (gesture.current?.started) place(gesture.current);
      }
    });
    const scroll = () => {
      if (gesture.current?.started && !gesture.current.settling)
        frame ??= requestAnimationFrame(paint);
    };
    const resize = new ResizeObserver(() => {
      if (gesture.current && !gesture.current.settling) cleanup();
    });
    resize.observe(scroller);
    scroller.addEventListener("scroll", scroll, { passive: true });
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", lost);
    document.addEventListener("lostpointercapture", lost);
    document.addEventListener("keydown", escape);
    window.addEventListener("blur", blur);
    return () => {
      unsubscribe();
      resize.disconnect();
      scroller.removeEventListener("scroll", scroll);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", lost);
      document.removeEventListener("lostpointercapture", lost);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("blur", blur);
      cleanup();
    };
  }, [board]);

  useEffect(() => {
    if (gesture.current && !gesture.current.settling) cancel.current();
  }, [options.order, options.disabled]);

  return {
    dragging,
    announcement,
    onPointerDown(event: PointerEvent<HTMLButtonElement>, stage: InboxBoardStage) {
      suppressClick.current = false;
      if (event.button !== 0 || !event.isPrimary || options.disabled || gesture.current) return;
      const scroller = board.current;
      if (!scroller) return;
      const columns = [...scroller.querySelectorAll<HTMLElement>("[data-board-column]")].map(
        (element) => ({
          stage: element.dataset.boardColumn as InboxBoardStage,
          element,
          bounds: element.getBoundingClientRect(),
          transform: element.style.transform,
          transition: element.style.transition,
        }),
      );
      if (columns.length < 2) return;
      const index = columns.findIndex((column) => column.stage === stage);
      if (index < 0) return;
      gesture.current = {
        pointerId: event.pointerId,
        handle: event.currentTarget,
        columns,
        source: columns[index],
        index,
        target: index,
        x: event.clientX,
        y: event.clientY,
        point: { x: event.clientX, y: event.clientY },
        scrollLeft: scroller.scrollLeft,
        started: false,
        settling: false,
      };
    },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>, stage: InboxBoardStage) {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key) || options.disabled || gesture.current)
        return;
      event.preventDefault();
      const columns = [
        ...(board.current?.querySelectorAll<HTMLElement>("[data-board-column]") || []),
      ];
      const index = columns.findIndex((column) => column.dataset.boardColumn === stage);
      const position = index + (event.key === "ArrowLeft" ? -1 : 1);
      const target = columns[position]?.dataset.boardColumn as InboxBoardStage | undefined;
      if (!target) return;
      flushSync(() => options.onReorder(stage, target));
      setAnnouncement(
        `${inboxStages.find((entry) => entry.id === stage)!.label}列已移至第 ${position + 1} 位`,
      );
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      if (suppressClick.current && event.detail !== 0) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick.current = false;
      }
    },
  };
}
