import { useRef } from "react";

export function SplitHandle({ label, minimumLeft = 172, minimumRight = 172 }: any) {
  const drag = useRef<any>(null);

  function measure(handle: HTMLElement) {
    const layout = handle.parentElement;
    const panes = Array.from(layout.children).filter(
      (pane) =>
        !pane.classList.contains("git-split-handle") && pane.getBoundingClientRect().width > 0,
    );
    const left = panes.indexOf(handle.previousElementSibling);
    const widths = panes.map((pane) => pane.getBoundingClientRect().width);
    return { layout, widths, left };
  }

  function resize({ layout, widths, left }: any, delta) {
    const right = left + 1;
    const total = widths[left] + widths[right];
    const next = Math.max(minimumLeft, Math.min(total - minimumRight, widths[left] + delta));
    if (total < minimumLeft + minimumRight) return;
    widths
      .map((width, i) => (i === left ? next : i === right ? total - next : width))
      .forEach((width, i) => layout.style.setProperty("--git-column-" + (i + 1), width + "fr"));
  }

  return (
    <div
      className="git-split-handle"
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.blur();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          ...measure(event.currentTarget),
          pointer: event.pointerId,
          x: event.clientX,
        };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointer === event.pointerId) resize(start, event.clientX - start.x);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const delta = { ArrowLeft: -16, ArrowRight: 16, Home: -Infinity, End: Infinity }[event.key];
        if (delta === undefined) return;
        event.preventDefault();
        resize(measure(event.currentTarget), delta);
      }}
    />
  );
}
