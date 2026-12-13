import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Keep the expanded viewport mounted, mapping its full contents to both axes
 * of the mirror, including cards compressed by the available sidebar height. */
export function ToolSurface({
  mirrored,
  surfaceSize,
  children,
}: {
  mirrored: boolean;
  surfaceSize: { width: number; height: number };
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!mirrored || !node) return;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [mirrored]);
  return (
    <div className="tool-surface-viewport" ref={viewport}>
      <div
        className={`tool-instance ${mirrored ? "tool-scaled-mirror" : ""}`}
        style={
          mirrored
            ? {
                position: "absolute",
                width: surfaceSize.width,
                height: surfaceSize.height,
                left: 0,
                top: 0,
                transform: `scale(${size.width / surfaceSize.width || 1}, ${size.height / surfaceSize.height || 1})`,
                transformOrigin: "top left",
              }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  );
}
