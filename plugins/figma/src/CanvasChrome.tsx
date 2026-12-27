import { t as tr } from "./locale.ts";
import { useEffect, useRef, useState } from "react";
import { GripVertical } from "lucide-react";

export function PanelResize({ side, width, onChange }: any) {
  const drag = useRef<any>(null);
  function limit(element, value) {
    const body = element.parentElement;
    const other = body.querySelector(side === "left" ? ".inspector" : ".layers-panel");
    const minimum = body.clientWidth < 720 ? 140 : 200;
    const max = Math.max(
      minimum,
      Math.min(480, body.clientWidth - (other?.getBoundingClientRect().width || 0) - 160),
    );
    return Math.round(Math.max(minimum, Math.min(max, value)));
  }
  return (
    <div
      className="design-panel-resize"
      role="separator"
      aria-label={
        side === "left"
          ? tr("调整图层面板宽度", "Resize layers panel")
          : tr("调整属性面板宽度", "Resize properties panel")
      }
      aria-orientation="vertical"
      aria-valuemin={200}
      aria-valuemax={480}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.blur();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          x: event.clientX,
          width: event.currentTarget.previousElementSibling?.getBoundingClientRect().width || width,
        };
        if (side === "right")
          drag.current.width = event.currentTarget.nextElementSibling.getBoundingClientRect().width;
      }}
      onPointerMove={(event) => {
        if (drag.current)
          onChange(
            limit(
              event.currentTarget,
              drag.current.width + (side === "left" ? 1 : -1) * (event.clientX - drag.current.x),
            ),
          );
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const delta = { ArrowLeft: -16, ArrowRight: 16 }[event.key];
        if (delta === undefined && event.key !== "Home" && event.key !== "End") return;
        event.preventDefault();
        const next =
          event.key === "Home"
            ? 200
            : event.key === "End"
              ? 480
              : width + delta * (side === "left" ? 1 : -1);
        onChange(limit(event.currentTarget, next));
      }}
    />
  );
}

export function FloatingToolbar({ children }: any) {
  const root = useRef<any>(null),
    drag = useRef<any>(null);
  const [position, setPosition] = useState<any>(null);
  const constrain = (x, y) => {
    const e = root.current,
      p = e.parentElement;
    return {
      x: Math.max(10, Math.min(p.clientWidth - e.offsetWidth - 10, x)),
      y: Math.max(10, Math.min(p.clientHeight - e.offsetHeight - 10, y)),
    };
  };
  useEffect(() => {
    const observer = new ResizeObserver(() =>
      setPosition((previous) => (previous ? constrain(previous.x, previous.y) : null)),
    );
    observer.observe(root.current.parentElement);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={root}
      className="design-controls"
      style={
        position
          ? { left: position.x, top: position.y, bottom: "auto", transform: "none" }
          : undefined
      }
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="design-toolbar-grip"
        aria-label={tr("拖动工具栏", "Drag toolbar")}
        title={tr(
          "拖动调整工具栏位置；方向键移动，Home 复位",
          "Drag or use the arrow keys to move the toolbar. Press Home to reset.",
        )}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          const r = root.current.getBoundingClientRect(),
            p = root.current.parentElement.getBoundingClientRect();
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            left: r.left - p.left,
            top: r.top - p.top,
          };
        }}
        onPointerMove={(event) => {
          const d = drag.current;
          if (d) setPosition(constrain(d.left + event.clientX - d.x, d.top + event.clientY - d.y));
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onKeyDown={(event) => {
          if (event.key === "Home") {
            event.preventDefault();
            setPosition(null);
            return;
          }
          const delta = {
            ArrowLeft: [-16, 0],
            ArrowRight: [16, 0],
            ArrowUp: [0, -16],
            ArrowDown: [0, 16],
          }[event.key];
          if (!delta) return;
          event.preventDefault();
          const r = root.current.getBoundingClientRect(),
            p = root.current.parentElement.getBoundingClientRect();
          setPosition(constrain(r.left - p.left + delta[0], r.top - p.top + delta[1]));
        }}
      >
        <GripVertical size={15} aria-hidden="true" />
      </button>
      {children}
    </div>
  );
}
