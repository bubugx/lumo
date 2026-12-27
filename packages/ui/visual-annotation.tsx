import { uiText, useUiLocale } from "./locale.ts";
/** @jsxRuntime automatic */
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Check, Undo2, X } from "lucide-react";

type Point = { x: number; y: number };
type Stroke = Point[];
type Size = { width: number; height: number };
const ink = "#ed4057";

function drawStroke(context: CanvasRenderingContext2D, points: Stroke) {
  const first = points[0];
  if (!first) return;
  context.beginPath();
  context.moveTo(first.x, first.y);
  for (let index = 1; index < points.length; index++) {
    context.lineTo(points[index].x, points[index].y);
  }
  context.stroke();
}

function configureInk(context: CanvasRenderingContext2D, scale: number) {
  context.lineCap = "round";
  context.lineJoin = "round";
  context.strokeStyle = ink;
  context.lineWidth = 4 / scale;
}

export function VisualAnnotation({
  source,
  onClose,
  onAttach,
}: {
  source: string;
  onClose: () => void;
  onAttach: (image: Blob) => Promise<void>;
}) {
  useUiLocale();
  const dialog = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef<{ id: number; bounds: DOMRect; points: Stroke } | null>(null);
  const strokes = useRef<Stroke[]>([]);
  const [count, setCount] = useState(0);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [scale, setScale] = useState(0);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useLayoutEffect(() => {
    const box = viewport.current!;
    if (!size.width) return;
    const resize = () =>
      setScale(Math.min(box.clientWidth / size.width, box.clientHeight / size.height, 1));
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    resize();
    return () => observer.disconnect();
  }, [size]);

  useLayoutEffect(() => {
    const layer = canvas.current;
    if (!layer || !scale) return;
    current.current = null;
    const density = Math.min(window.devicePixelRatio || 1, 2);
    layer.width = Math.max(1, Math.round(size.width * scale * density));
    layer.height = Math.max(1, Math.round(size.height * scale * density));
    const context = layer.getContext("2d");
    if (!context) return;
    context.setTransform(layer.width / size.width, 0, 0, layer.height / size.height, 0, 0);
    configureInk(context, scale);
    for (const stroke of strokes.current) drawStroke(context, stroke);
  }, [scale, size]);

  const redraw = () => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, size.width, size.height);
    for (const stroke of strokes.current) drawStroke(context, stroke);
  };
  const undo = () => {
    if (submitting.current || current.current) return;
    strokes.current.pop();
    setCount(strokes.current.length);
    redraw();
  };
  const addPoint = (event: PointerEvent<HTMLCanvasElement>) => {
    const stroke = current.current;
    if (!stroke || stroke.id !== event.pointerId) return;
    const { bounds, points } = stroke;
    const point = {
      x: Math.max(
        0,
        Math.min(size.width, ((event.clientX - bounds.left) * size.width) / bounds.width),
      ),
      y: Math.max(
        0,
        Math.min(size.height, ((event.clientY - bounds.top) * size.height) / bounds.height),
      ),
    };
    const previous = points.at(-1);
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) * scale < 1.4) return;
    points.push(point);
    const context = event.currentTarget.getContext("2d");
    if (previous && context) drawStroke(context, [previous, point]);
  };
  const end = (event: PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const stroke = current.current;
    if (!stroke || stroke.id !== event.pointerId) return;
    if (commit) addPoint(event);
    current.current = null;
    if (commit && stroke.points.length > 1) {
      strokes.current.push(stroke.points);
      setCount(strokes.current.length);
    } else if (!commit) redraw();
  };
  const attach = async () => {
    const original = image.current;
    if (submitting.current || current.current || !strokes.current.length || !original || !scale)
      return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const output = document.createElement("canvas");
      const ratio = Math.min(1, 1920 / Math.max(size.width, size.height));
      output.width = Math.ceil(size.width * ratio);
      output.height = Math.ceil(size.height * ratio);
      const context = output.getContext("2d");
      if (!context) throw Error(uiText("无法生成标注图", "Could not generate an annotated image."));
      context.scale(ratio, ratio);
      context.fillStyle = "#fff";
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(original, 0, 0, size.width, size.height);
      configureInk(context, scale);
      for (const stroke of strokes.current) drawStroke(context, stroke);
      const blob = await new Promise<Blob>((resolve, reject) =>
        output.toBlob(
          (value) =>
            value
              ? resolve(value)
              : reject(Error(uiText("无法生成标注图", "Could not generate an annotated image."))),
          "image/png",
        ),
      );
      await onAttach(blob);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className="lumo-visual-annotation"
      role="dialog"
      aria-label={uiText("圈画提问", "Annotate and ask")}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !submitting.current) {
          event.preventDefault();
          onClose();
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
          event.preventDefault();
          undo();
        }
      }}
    >
      <div className="lumo-visual-annotation-toolbar">
        <span>{uiText("圈画要提问的位置", "Mark the area you want to ask about")}</span>
        <button
          type="button"
          title={uiText("撤销上一笔", "Undo last stroke")}
          aria-label={uiText("撤销上一笔", "Undo last stroke")}
          disabled={!count || busy}
          onClick={undo}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          className="lumo-visual-annotation-submit"
          disabled={!count || busy}
          onClick={() => void attach()}
        >
          <Check size={15} />
          {busy ? uiText("正在添加…", "Adding…") : uiText("加入会话", "Add to chat")}
        </button>
        <button
          type="button"
          title={uiText("取消 · Esc", "Cancel · Esc")}
          aria-label={uiText("取消圈画", "Cancel annotation")}
          disabled={busy}
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>
      {error && (
        <div role="alert" className="lumo-visual-annotation-error">
          {error}
        </div>
      )}
      <div className="lumo-visual-annotation-viewport" ref={viewport}>
        {!size.width && !error && (
          <span role="status">{uiText("正在加载画面…", "Loading image…")}</span>
        )}
        <div
          className="lumo-visual-annotation-stage"
          style={{ width: size.width * scale, height: size.height * scale }}
          hidden={!scale}
        >
          <img
            ref={image}
            crossOrigin="anonymous"
            src={source}
            draggable={false}
            alt={uiText("待圈画的图片", "Image to annotate")}
            onLoad={(event) =>
              setSize({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
            onError={() =>
              setError(
                uiText(
                  "无法读取画面，请关闭后重试",
                  "Could not load the image. Close this view and try again.",
                ),
              )
            }
          />
          {scale > 0 && (
            <canvas
              ref={canvas}
              aria-label={uiText("圈画区域", "Annotation area")}
              className="lumo-visual-annotation-ink"
              onPointerDown={(event) => {
                if (submitting.current || current.current || event.button !== 0) return;
                event.preventDefault();
                const bounds = event.currentTarget.getBoundingClientRect();
                if (!bounds.width || !bounds.height) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                current.current = { id: event.pointerId, bounds, points: [] };
                addPoint(event);
              }}
              onPointerMove={addPoint}
              onPointerUp={(event) => end(event, true)}
              onPointerCancel={(event) => end(event, false)}
              onLostPointerCapture={(event) => end(event, false)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
