import { Button as UiButton } from "@lumo/ui";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Focus, Minus, Plus } from "lucide-react";
import "../graph-canvas.css";
export interface GraphCanvasHandle {
  focus: (x: number, y: number) => void;
  fit: () => void;
}
export const GraphCanvas = forwardRef<
  GraphCanvasHandle,
  { width: number; height: number; label: string; children: ReactNode }
>(function GraphCanvas({ width, height, label, children }, ref) {
  const host = useRef<HTMLDivElement>(null),
    drag = useRef<
      | { x: number; y: number; left: number; top: number; moved: boolean }
      | undefined
    >(undefined);
  const [size, setSize] = useState({ width: 600, height: 500 });
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const state = useRef(view);
  state.current = view;
  const fit = () => {
    const el = host.current;
    if (!el) return;
    const scale = Math.max(
      0.15,
      Math.min(
        1,
        (el.clientWidth - 48) / width,
        (el.clientHeight - 48) / height,
      ),
    );
    setView({
      x: (el.clientWidth - width * scale) / 2,
      y: (el.clientHeight - height * scale) / 2,
      scale,
    });
  };
  const zoom = (factor: number, x = size.width / 2, y = size.height / 2) =>
    setView((old) => {
      const scale = Math.max(0.15, Math.min(2.5, old.scale * factor));
      return {
        scale,
        x: x - ((x - old.x) * scale) / old.scale,
        y: y - ((y - old.y) * scale) / old.scale,
      };
    });
  useImperativeHandle(
    ref,
    () => ({
      fit,
      focus: (x, y) =>
        setView((old) => ({
          ...old,
          x: size.width / 2 - x * old.scale,
          y: size.height / 2 - y * old.scale,
        })),
    }),
    [size, width, height],
  );
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    fit();
  }, [width, height, size.width, size.height]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      zoom(
        Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * 0.002),
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [size]);
  return (
    <div className="graph-canvas-shell">
      <div
        className="graph-canvas-controls"
        role="group"
        aria-label={`${label}视图控制`}
      >
        <UiButton
          className="icon-button"
          aria-label={`缩小${label}`}
          onClick={() => zoom(1 / 1.2)}
        >
          <Minus size={14} />
        </UiButton>
        <span>{Math.round(view.scale * 100)}%</span>
        <UiButton
          className="icon-button"
          aria-label={`放大${label}`}
          onClick={() => zoom(1.2)}
        >
          <Plus size={14} />
        </UiButton>
        <UiButton
          className="icon-button"
          aria-label={`适应${label}`}
          onClick={fit}
        >
          <Focus size={14} />
        </UiButton>
      </div>
      <div
        ref={host}
        className="graph-canvas-viewport"
        tabIndex={0}
        aria-label={`${label}，拖动平移、滚轮缩放，方向键移动，零键复位`}
        onKeyDown={(event) => {
          if ((event.target as Element).closest("button")) return;
          const delta: Record<string, [number, number]> = {
            ArrowLeft: [40, 0],
            ArrowRight: [-40, 0],
            ArrowUp: [0, 40],
            ArrowDown: [0, -40],
          };
          if (delta[event.key]) {
            event.preventDefault();
            const [x, y] = delta[event.key];
            setView((old) => ({ ...old, x: old.x + x, y: old.y + y }));
          } else if (event.key === "+" || event.key === "=") {
            event.preventDefault();
            zoom(1.2);
          } else if (event.key === "-") {
            event.preventDefault();
            zoom(1 / 1.2);
          } else if (event.key === "0") {
            event.preventDefault();
            fit();
          }
        }}
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            (event.target as Element).closest("button,[role=button]")
          )
            return;
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            left: state.current.x,
            top: state.current.y,
            moved: false,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const d = drag.current;
          if (!d) return;
          d.moved ||= Math.hypot(event.clientX - d.x, event.clientY - d.y) > 3;
          setView((old) => ({
            ...old,
            x: d.left + event.clientX - d.x,
            y: d.top + event.clientY - d.y,
          }));
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
          drag.current = undefined;
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
        }}
      >
        <div
          className="graph-canvas-content"
          style={{
            width,
            height,
            transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`,
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
});
