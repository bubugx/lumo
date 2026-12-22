import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";

export function ResizeHandle({
  label,
  value,
  onChange,
  min,
  max,
  reverse = false,
  orientation = "vertical",
  onCollapse,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  reverse?: boolean;
  orientation?: "vertical" | "horizontal";
  onCollapse?: () => void;
}) {
  const cleanup = useRef<(() => void) | undefined>(undefined);
  const horizontal = orientation === "horizontal";
  useEffect(() => () => cleanup.current?.(), []);
  return (
    <div
      className="resize-handle"
      role="separator"
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onDoubleClick={onCollapse}
      onKeyDown={(e) => {
        if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          onChange(e.key === "Home" ? min : max);
        }
        const decrease = horizontal ? "ArrowUp" : "ArrowLeft";
        const increase = horizontal ? "ArrowDown" : "ArrowRight";
        if (e.key === decrease || e.key === increase) {
          e.preventDefault();
          onChange(
            Math.max(
              min,
              Math.min(max, value + (e.key === increase ? 1 : -1) * (reverse ? -1 : 1) * 16),
            ),
          );
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.blur();
        cleanup.current?.();
        e.currentTarget.setPointerCapture(e.pointerId);
        const start = horizontal ? e.clientY : e.clientX;
        const target = e.currentTarget;
        const pointer = e.pointerId;
        // The shield keeps the drag above iframes without resetting their scroll hit testing.
        const shield = document.createElement("div");
        shield.className = "resize-shield";
        shield.setAttribute("aria-hidden", "true");
        document.body.append(shield);
        let frame = 0;
        let next = value;
        document.body.classList.add("resizing");
        document.body.dataset.resizeAxis = horizontal ? "y" : "x";
        const move = (ev: PointerEvent) => {
          if (ev.pointerId !== pointer) return;
          if (!(ev.buttons & 1)) {
            end();
            return;
          }
          const position = horizontal ? ev.clientY : ev.clientX;
          next = Math.max(min, Math.min(max, value + (position - start) * (reverse ? -1 : 1)));
          if (!frame)
            frame = requestAnimationFrame(() => {
              frame = 0;
              flushSync(() => onChange(next));
            });
        };
        const end = () => {
          const pending = frame !== 0;
          cancelAnimationFrame(frame);
          frame = 0;
          cleanup.current = undefined;
          document.body.classList.remove("resizing");
          delete document.body.dataset.resizeAxis;
          shield.remove();
          window.removeEventListener("pointermove", move, true);
          window.removeEventListener("pointerup", finish, true);
          window.removeEventListener("pointercancel", finish, true);
          window.removeEventListener("wheel", recoverScroll, true);
          window.removeEventListener("blur", end);
          window.removeEventListener("pagehide", end);
          document.removeEventListener("visibilitychange", hidden);
          target.removeEventListener("lostpointercapture", end);
          if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer);
          if (pending) onChange(next);
        };
        const finish = (event: PointerEvent) => {
          if (event.pointerId === pointer) end();
        };
        const recoverScroll = (event: WheelEvent) => {
          if (!(event.buttons & 1)) end();
        };
        const hidden = () => {
          if (document.hidden) end();
        };
        cleanup.current = () => {
          cancelAnimationFrame(frame);
          frame = 0;
          end();
        };
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", finish, true);
        window.addEventListener("pointercancel", finish, true);
        if (e.pointerType === "mouse") {
          // A wheel gesture without the drag button is another signal to
          // release the shield if the pointer-up event never reached us.
          window.addEventListener("wheel", recoverScroll, { capture: true, passive: true });
        }
        window.addEventListener("blur", end);
        window.addEventListener("pagehide", end);
        document.addEventListener("visibilitychange", hidden);
        target.addEventListener("lostpointercapture", end);
      }}
    />
  );
}
