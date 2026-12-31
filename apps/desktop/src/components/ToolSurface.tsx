import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

export type MirrorViewport = { width: number; height: number; snapshotWidth: number };

export function ToolSurface({
  mirrored,
  surfaceSize,
  fitMirror,
  children,
}: {
  mirrored: boolean;
  surfaceSize: { width: number; height: number };
  fitMirror: boolean;
  children: (mirrorViewport: MirrorViewport | undefined) => ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!mirrored || !node) return;
    const measure = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [mirrored]);
  // Match the card's aspect ratio while the page is still laid out at dock width.
  const mirrorViewport =
    mirrored && fitMirror && size.width > 0 && size.height > 0
      ? {
          width: surfaceSize.width,
          height: Math.max(1, Math.round((surfaceSize.width * size.height) / size.width)),
          snapshotWidth: size.width,
        }
      : undefined;
  const fitScale = (view: { width: number; height: number }) =>
    Math.min(size.width / view.width, size.height / view.height) || 1;
  const style = mirrored
    ? ({
        position: "absolute",
        width: surfaceSize.width,
        left: "50%",
        top: "50%",
        height: `var(--tool-frame-height, ${surfaceSize.height}px)`,
        transform: `translate(-50%, -50%) scale(var(--tool-frame-scale, ${fitScale(surfaceSize)}))`,
        "--tool-snapshot-height": mirrorViewport && `${mirrorViewport.height}px`,
        "--tool-snapshot-scale": mirrorViewport && fitScale(mirrorViewport),
      } as CSSProperties)
    : undefined;
  return (
    <div className="tool-surface-viewport" ref={viewport}>
      <div className={`tool-instance ${mirrored ? "tool-scaled-mirror" : ""}`} style={style}>
        {children(mirrorViewport)}
      </div>
    </div>
  );
}
