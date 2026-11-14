export function ResizeHandle({
  label,
  value,
  onChange,
  min,
  max,
  reverse = false,
  onCollapse,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  reverse?: boolean;
  onCollapse?: () => void;
}) {
  return (
    <div
      className="resize-handle"
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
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
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          onChange(
            Math.max(
              min,
              Math.min(
                max,
                value +
                  (e.key === "ArrowRight" ? 1 : -1) * (reverse ? -1 : 1) * 16,
              ),
            ),
          );
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        const start = e.clientX;
        const target = e.currentTarget;
        document.body.classList.add("resizing");
        const move = (ev: PointerEvent) =>
          onChange(
            Math.max(
              min,
              Math.min(max, value + (ev.clientX - start) * (reverse ? -1 : 1)),
            ),
          );
        const end = () => {
          document.body.classList.remove("resizing");
          target.removeEventListener("pointermove", move);
          target.removeEventListener("pointerup", end);
          target.removeEventListener("pointercancel", end);
        };
        target.addEventListener("pointermove", move);
        target.addEventListener("pointerup", end);
        target.addEventListener("pointercancel", end);
      }}
    />
  );
}
