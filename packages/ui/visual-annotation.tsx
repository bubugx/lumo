/** @jsxRuntime automatic */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Check, Undo2, X } from "lucide-react";

type Point = { x: number; y: number };
type Stroke = Point[];
const ink = "#ed4057";
const path = (stroke: Stroke) =>
  stroke.map(({ x, y }, i) => `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`).join(" ");

export function VisualAnnotation({
  source, onClose, onAttach,
}: {
  source: string;
  onClose: () => void;
  onAttach: (data: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const currentPath = useRef<SVGPathElement>(null);
  const current = useRef<{ id: number; points: Stroke } | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scale, setScale] = useState(0);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);

  useEffect(() => {
    const box = viewport.current!;
    const resize = () => setScale(Math.min(box.clientWidth / size.width, box.clientHeight / size.height, 1));
    if (!size.width) return;
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    resize();
    return () => observer.disconnect();
  }, [size]);

  const addPoint = (e: PointerEvent<SVGSVGElement>) => {
    const stroke = current.current;
    if (!stroke || stroke.id !== e.pointerId || stroke.points.length >= 4096) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const point = {
      x: Math.max(0, Math.min(size.width, (e.clientX - rect.left) * size.width / rect.width)),
      y: Math.max(0, Math.min(size.height, (e.clientY - rect.top) * size.height / rect.height)),
    };
    const previous = stroke.points.at(-1);
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) * scale < 1.4) return;
    stroke.points.push(point);
    currentPath.current?.setAttribute("d", path(stroke.points));
  };

  const end = (e: PointerEvent<SVGSVGElement>, commit: boolean) => {
    if (current.current?.id !== e.pointerId) return;
    if (commit) addPoint(e);
    const { points } = current.current;
    current.current = null;
    currentPath.current?.removeAttribute("d");
    if (commit && points.length > 1) setStrokes(previous => [...previous, points]);
  };

  const attach = async () => {
    if (submitting.current || !strokes.length || !image.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const canvas = document.createElement("canvas");
      const ratio = Math.min(1, 1920 / Math.max(size.width, size.height));
      canvas.width = Math.ceil(size.width * ratio);
      canvas.height = Math.ceil(size.height * ratio);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("无法生成标注图");
      ctx.scale(ratio, ratio);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, size.width, size.height);
      ctx.drawImage(image.current, 0, 0, size.width, size.height);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = ink;
      ctx.lineWidth = 4 / scale;
      for (const stroke of strokes) ctx.stroke(new Path2D(path(stroke)));
      await onAttach(canvas.toDataURL("image/png").split(",")[1]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <div ref={dialog} tabIndex={-1} className="lumo-visual-annotation" role="dialog" aria-label="圈画提问"
      onPointerDown={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape" && !busy) { e.preventDefault(); onClose(); }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !busy && !current.current) {
          e.preventDefault();
          setStrokes(previous => previous.slice(0, -1));
        }
      }}>
      <div className="lumo-visual-annotation-toolbar">
        <span>圈画要提问的位置</span>
        <button type="button" title="撤销上一笔" aria-label="撤销上一笔" disabled={!strokes.length || busy}
          onClick={() => setStrokes(previous => previous.slice(0, -1))}><Undo2 size={15} /></button>
        <button type="button" className="lumo-visual-annotation-submit" disabled={!strokes.length || busy}
          onClick={() => void attach()}><Check size={15} />{busy ? "正在添加…" : "加入会话"}</button>
        <button type="button" title="取消 · Esc" aria-label="取消圈画" disabled={busy} onClick={onClose}><X size={16} /></button>
      </div>
      {error && <div role="alert" className="lumo-visual-annotation-error">{error}</div>}
      <div className="lumo-visual-annotation-viewport" ref={viewport}>
        <div className="lumo-visual-annotation-stage" style={{ width: size.width * scale, height: size.height * scale }}>
          <img ref={image} src={source} draggable={false} alt="待圈画的图片"
            onLoad={e => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
            onError={() => setError("无法读取画面，请关闭后重试")} />
          {size.width > 0 && scale > 0 && (
            <svg aria-label="圈画区域" className="lumo-visual-annotation-ink" viewBox={`0 0 ${size.width} ${size.height}`}
              fill="none" stroke={ink} strokeWidth={4 / scale} strokeLinecap="round" strokeLinejoin="round"
              onPointerDown={e => {
                if (busy || current.current || e.button !== 0 || strokes.length >= 64) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                current.current = { id: e.pointerId, points: [] };
                addPoint(e);
              }}
              onPointerMove={addPoint} onPointerUp={e => end(e, true)}
              onPointerCancel={e => end(e, false)} onLostPointerCapture={e => end(e, false)}>
              {strokes.map((stroke, i) => <path key={i} d={path(stroke)} />)}
              <path ref={currentPath} />
            </svg>
          )}
        </div>
      </div>
    </div>
  );
}
