import { useLayoutEffect, useRef, type RefObject } from "react";
import { canAnimate, subscribeMotion } from "@lumo/ui/motion";

type Position = { x: number; y: number; state: string };

/** Animate committed status/order changes without delaying task state or controls. */
export function useTaskBoardMotion(
  root: RefObject<HTMLDivElement | null>,
  scope: string,
  dragging: boolean,
) {
  const previous = useRef(new Map<string, Position>());
  const running = useRef(new Map<string, { animation: Animation; from: Position; to: Position }>());
  const context = useRef("");
  const wasDragging = useRef(false);
  const cancel = () => {
    for (const { animation } of running.current.values()) animation.cancel();
    running.current.clear();
  };
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const reset = () => {
      cancel();
      previous.current.clear();
    };
    element.addEventListener("scroll", reset, { capture: true, passive: true });
    const unsubscribe = subscribeMotion(reset);
    return () => {
      element.removeEventListener("scroll", reset, true);
      unsubscribe();
      reset();
    };
  }, []);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const last = new Map(previous.current);
    for (const [id, { animation, from, to }] of running.current) {
      // A newly queued animation has no start time yet. A second commit must
      // resume from its first position, rather than mistaking it for finished.
      const progress = Number(
        animation.effect?.getComputedTiming().progress ??
          (animation.playState === "finished" ? 1 : 0),
      );
      last.set(id, {
        ...to,
        x: from.x + (to.x - from.x) * progress,
        y: from.y + (to.y - from.y) * progress,
      });
    }
    cancel();
    const boardRect = element.getBoundingClientRect();
    // A changing board width can resize the columns without reordering any tasks.
    const stamp = `${scope}:${innerWidth}:${innerHeight}:${boardRect.width}:${element.scrollLeft}:${element.scrollTop}`;
    // Positions measured during the drag still belong to the original column.
    const enabled =
      context.current === stamp &&
      canAnimate() &&
      !dragging &&
      !wasDragging.current &&
      !document.querySelector('.modal[data-state="open"]');
    wasDragging.current = dragging;
    context.current = stamp;
    const positions = [...element.querySelectorAll<HTMLElement>("[data-inbox-card]")].map(
      (node) => {
        const rect = node.getBoundingClientRect();
        return {
          node,
          rect,
          position: {
            // The page entrance and sidebar transition also move the board in the viewport.
            x: rect.x - boardRect.x,
            y: rect.y - boardRect.y,
            state: node.dataset.executionState || "",
          },
        };
      },
    );
    previous.current = new Map(
      positions.map(({ node, position }) => [node.dataset.inboxCard!, position]),
    );
    if (!enabled) return;
    const style = getComputedStyle(element);
    const time = style.getPropertyValue("--motion-enter").trim();
    // Production CSS can shorten 180ms to .18s; Web Animations uses milliseconds.
    const duration = parseFloat(time) * (time.endsWith("ms") ? 1 : 1000) || 180;
    const easing = style.getPropertyValue("--motion-ease-out").trim() || "ease-out";
    for (const { node, rect, position } of positions) {
      const id = node.dataset.inboxCard!;
      const before = last.get(id);
      if (
        !before ||
        rect.left >= innerWidth ||
        rect.right <= 0 ||
        rect.top >= innerHeight ||
        rect.bottom <= 0
      )
        continue;
      const dx = before.x - position.x,
        dy = before.y - position.y;
      const moved = Math.abs(dx) > 1 || Math.abs(dy) > 1;
      if (!moved && before.state === position.state) continue;
      const target = moved ? node : node.querySelector<HTMLElement>(".inbox-status-badge");
      if (!target) continue;
      const animation = target.animate(
        moved
          ? [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }]
          : [{ opacity: 0.45 }, { opacity: 1 }],
        { duration, easing },
      );
      running.current.set(id, { animation, from: moved ? before : position, to: position });
      animation.onfinish = () => {
        if (running.current.get(id)?.animation === animation) running.current.delete(id);
      };
    }
  });
}
