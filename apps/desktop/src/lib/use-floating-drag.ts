import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";

type Position = { x: number; y: number };

function constrain(position: Position, box: DOMRect): Position {
  return {
    x: Math.max(12, Math.min(position.x, Math.max(12, window.innerWidth - box.width - 12))),
    y: Math.max(40, Math.min(position.y, Math.max(40, window.innerHeight - box.height - 12))),
  };
}

/** Pointer capture keeps dragging reliable when the pointer crosses an iframe. */
export function useFloatingDrag() {
  const ref = useRef<HTMLDivElement>(null);
  const origin = useRef<{
    pointer: number;
    target: HTMLDivElement;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const [position, setPosition] = useState<Position>();
  const stop = () => {
    const current = origin.current;
    if (!current) return;
    origin.current = null;
    document.documentElement.classList.remove("is-dragging-float");
    if (current.target.hasPointerCapture(current.pointer))
      current.target.releasePointerCapture(current.pointer);
  };
  useEffect(() => {
    const adjust = () => {
      if (!ref.current) return;
      const box = ref.current.getBoundingClientRect();
      setPosition((previous) => {
        if (!previous) return previous;
        const next = constrain(previous, box);
        return next.x === previous.x && next.y === previous.y ? previous : next;
      });
    };
    const observer = new ResizeObserver(adjust);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener("resize", adjust);
    window.addEventListener("blur", stop);
    window.addEventListener("pagehide", stop);
    const released = (event: globalThis.PointerEvent) => {
      if (event.pointerId === origin.current?.pointer) stop();
    };
    const hidden = () => {
      if (document.hidden) stop();
    };
    window.addEventListener("pointerup", released, true);
    window.addEventListener("pointercancel", released, true);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", adjust);
      window.removeEventListener("blur", stop);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pointerup", released, true);
      window.removeEventListener("pointercancel", released, true);
      document.removeEventListener("visibilitychange", hidden);
      stop();
    };
  }, []);
  return {
    ref,
    style: position
      ? ({
          left: position.x,
          top: position.y,
          right: "auto",
          bottom: "auto",
          margin: 0,
          transform: "none",
          translate: "none",
        } as CSSProperties)
      : undefined,
    handle: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (
          event.button !== 0 ||
          !ref.current ||
          (event.target as Element).closest(
            "button,a,input,textarea,select,[role=combobox],[data-no-drag]",
          )
        )
          return;
        event.preventDefault();
        const box = ref.current.getBoundingClientRect();
        origin.current = {
          pointer: event.pointerId,
          target: event.currentTarget,
          x: event.clientX,
          y: event.clientY,
          left: box.left,
          top: box.top,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        document.documentElement.classList.add("is-dragging-float");
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const start = origin.current;
        if (!start || start.pointer !== event.pointerId || !ref.current) return;
        if (!(event.buttons & 1)) {
          stop();
          return;
        }
        setPosition(
          constrain(
            { x: start.left + event.clientX - start.x, y: start.top + event.clientY - start.y },
            ref.current.getBoundingClientRect(),
          ),
        );
      },
      onPointerUp: stop,
      onPointerCancel: stop,
      onLostPointerCapture: stop,
    },
  };
}
