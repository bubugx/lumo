import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Keep the tool mounted at its expanded viewport size while its mirror covers
 * the actual card body. Measuring the body also handles cards compressed by
 * the available sidebar height. */
export function ToolSurface({
  mirrored,
  surfaceSize,
  fit = "cover",
  children,
}: {
  mirrored: boolean;
  surfaceSize: { width: number; height: number };
  fit?: "cover" | "contain";
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!mirrored || !node) return;
    const measure = () =>
      setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [mirrored]);
  const scale = (fit === "contain" ? Math.min : Math.max)(
    size.width / surfaceSize.width,
    size.height / surfaceSize.height,
  );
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
                left: "50%",
                top: "50%",
                transform: `translate(-50%, -50%) scale(${scale || 1})`,
                transformOrigin: "center",
              }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  );
}
