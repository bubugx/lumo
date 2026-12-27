import { uiText } from "@lumo/ui/locale";
import React, { useLayoutEffect, useRef, useState } from "react";

export function DeckResizeHandle() {
  const handle = useRef<any>(null);
  const drag = useRef<any>(null);
  const [requested, setRequested] = useState<any>(null);
  const [bounds, setBounds] = useState<any>({ min: 96, max: 400, height: 202 });
  const clamp = (height) => Math.round(Math.min(bounds.max, Math.max(bounds.min, height)));
  const height = clamp(requested ?? bounds.height);
  useLayoutEffect(() => {
    const element = handle.current.parentElement;
    const console = element.closest("main");
    const header = console.querySelector(".console-header");
    const measure = () => {
      const available = console.clientHeight - header.offsetHeight;
      const max = Math.max(54, Math.min(available - 96, available * 0.72));
      const min = Math.min(max, 96);
      const height = parseFloat(getComputedStyle(element).getPropertyValue("--deck-default"));
      setBounds({ min: Math.ceil(min), max: Math.floor(max), height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(console);
    observer.observe(header);
    measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    handle.current.parentElement.style.setProperty("--deck-height", height + "px");
  }, [height]);

  return (
    <div
      className="deck-resize-handle"
      ref={handle}
      role="separator"
      tabIndex={0}
      aria-label={uiText("调整运行监控高度", "Resize runtime monitor")}
      aria-orientation="horizontal"
      aria-controls="runtime-deck-content"
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={height}
      aria-valuetext={height + uiText(" 像素", " px")}
      title={uiText("拖动调整高度，双击恢复", "Drag to resize. Double-click to reset.")}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.blur();
        drag.current = { id: event.pointerId, y: event.clientY, height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.id === event.pointerId) {
          setRequested(clamp(start.height + start.y - event.clientY));
        }
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onDoubleClick={() => setRequested(null)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 48 : 16;
        const keys: Record<string, any> = {
          ArrowUp: height + step,
          ArrowDown: height - step,
          Home: bounds.min,
          End: bounds.max,
        };
        if (!Object.hasOwn(keys, event.key)) return;
        event.preventDefault();
        setRequested(clamp(keys[event.key]));
      }}
    />
  );
}
