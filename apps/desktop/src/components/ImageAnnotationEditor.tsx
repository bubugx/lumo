import { t as translate } from "../lib/i18n";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  Circle,
  Eraser,
  MousePointer2,
  PenLine,
  Redo2,
  Square,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { ToolIconButton, Tooltip } from "./Tooltip";
import {
  annotationBounds,
  cropBetween,
  paintImageAnnotation,
  type ImageAnnotation,
  type ImagePoint,
  type ImageSize,
} from "../lib/image-edits";

const annotationTools = () =>
  [
    ["select", translate("选择并拖动", "Select and drag"), MousePointer2],
    ["stroke", translate("画笔", "Brush"), PenLine],
    ["text", translate("文本", "Text"), Type],
    ["rectangle", translate("矩形", "Rectangle"), Square],
    ["ellipse", translate("椭圆", "Ellipse"), Circle],
  ] as const;
type Tool = ReturnType<typeof annotationTools>[number][0] | "erase";
type Gesture = {
  pointer: number;
  start: ImagePoint;
  item: ImageAnnotation;
  index?: number;
};

function offsetAnnotation(
  context: CanvasRenderingContext2D,
  item: ImageAnnotation,
  delta: ImagePoint,
): ImageAnnotation {
  const box = annotationBounds(context, item);
  const x = Math.max(-box.x, Math.min(1 - box.x - box.width, delta.x));
  const y = Math.max(-box.y, Math.min(1 - box.y - box.height, delta.y));
  const offset = (point: ImagePoint) => ({ x: point.x + x, y: point.y + y });
  if (item.kind === "stroke") return { ...item, points: item.points.map(offset) };
  if (item.kind === "text") return { ...item, point: offset(item.point) };
  return { ...item, area: { ...item.area, ...offset(item.area) } };
}

function hitsStroke(points: ImagePoint[], point: ImagePoint, width: number, height: number) {
  let previous = points[0];
  for (const current of points) {
    const x = (point.x - previous.x) * width,
      y = (point.y - previous.y) * height;
    const dx = (current.x - previous.x) * width,
      dy = (current.y - previous.y) * height;
    const lengthSquared = dx * dx + dy * dy;
    const fraction = lengthSquared
      ? Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared))
      : 0;
    if (Math.hypot(x - fraction * dx, y - fraction * dy) <= 8) return true;
    previous = current;
  }
  return false;
}

export function ImageAnnotationEditor({
  initialItems,
  frameSize,
  toolbarHost,
  onSave,
  onCancel,
}: {
  initialItems: ImageAnnotation[];
  frameSize: ImageSize;
  toolbarHost: HTMLElement;
  onSave: (items: ImageAnnotation[]) => void;
  onCancel: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const gesture = useRef<Gesture>(null);
  const pendingFrame = useRef(0);
  const redraw = useRef(() => {});
  const [tool, setTool] = useState<Tool>("stroke");
  const [color, setColor] = useState("#ec3e54");
  const [selected, setSelected] = useState<number>();
  const [text, setText] = useState<{ point: ImagePoint; value: string }>();
  const [history, setHistory] = useState(() => ({ versions: [initialItems], cursor: 0 }));
  const items = history.versions[history.cursor];

  redraw.current = () => {
    const layer = canvas.current;
    const context = layer?.getContext("2d");
    if (!layer || !context) return;
    context.clearRect(0, 0, layer.width, layer.height);
    const draft = gesture.current;
    for (const [index, item] of items.entries()) {
      paintImageAnnotation(context, draft?.index === index ? draft.item : item);
    }
    if (draft && draft.index === undefined) paintImageAnnotation(context, draft.item);
    const marked =
      draft?.index !== undefined
        ? draft.item
        : selected === undefined
          ? undefined
          : items[selected];
    if (!marked || tool !== "select") return;
    const { x, y, width, height } = annotationBounds(context, marked);
    const inset = 5 * (layer.width / layer.clientWidth);
    context.strokeStyle = "#3579fa";
    context.lineWidth = Math.max(1, inset / 4);
    context.setLineDash([inset, inset]);
    context.strokeRect(
      x * layer.width - inset,
      y * layer.height - inset,
      width * layer.width + 2 * inset,
      height * layer.height + 2 * inset,
    );
    context.setLineDash([]);
  };

  useLayoutEffect(() => {
    const layer = canvas.current!;
    const resize = () => {
      const box = layer.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const density = Math.min(
        window.devicePixelRatio || 1,
        1600 / Math.max(box.width, box.height),
      );
      layer.width = Math.round(box.width * density);
      layer.height = Math.round(box.height * density);
      redraw.current();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(layer);
    resize();
    canvas.current?.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(pendingFrame.current);
    };
  }, []);

  useLayoutEffect(() => {
    redraw.current();
  }, [items, selected, tool]);
  const writingText = !!text;
  useLayoutEffect(() => {
    if (writingText) input.current?.focus({ preventScroll: true });
  }, [writingText]);

  function schedulePaint() {
    if (pendingFrame.current) return;
    pendingFrame.current = requestAnimationFrame(() => {
      pendingFrame.current = 0;
      redraw.current();
    });
  }

  function commit(next: ImageAnnotation[]) {
    setHistory((previous) => ({
      versions: [...previous.versions.slice(0, previous.cursor + 1), next],
      cursor: previous.cursor + 1,
    }));
  }

  function stepHistory(direction: number) {
    if (gesture.current) return;
    setSelected(undefined);
    setText(undefined);
    setHistory((previous) => ({
      ...previous,
      cursor: Math.max(0, Math.min(previous.versions.length - 1, previous.cursor + direction)),
    }));
  }

  function update(index: number, item: ImageAnnotation) {
    commit(items.map((entry, position) => (position === index ? item : entry)));
  }

  function selectTool(next: Tool) {
    setTool(next);
    setSelected(undefined);
    setText(undefined);
    canvas.current?.focus({ preventScroll: true });
  }

  function pointAt(event: PointerEvent<HTMLCanvasElement>): ImagePoint {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
  }

  function hit(point: ImagePoint) {
    const layer = canvas.current!;
    const context = layer.getContext("2d");
    if (!context) return -1;
    const dx = 8 / layer.clientWidth,
      dy = 8 / layer.clientHeight;
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      const box = annotationBounds(context, item);
      if (
        point.x >= box.x - dx &&
        point.x <= box.x + box.width + dx &&
        point.y >= box.y - dy &&
        point.y <= box.y + box.height + dy &&
        (item.kind !== "stroke" ||
          hitsStroke(item.points, point, layer.clientWidth, layer.clientHeight))
      )
        return index;
    }
    return -1;
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 || gesture.current) return;
    event.preventDefault();
    const layer = event.currentTarget;
    const start = pointAt(event);
    const thickness = 4 / Math.min(layer.clientWidth, layer.clientHeight);
    let item: ImageAnnotation;
    let index: number | undefined;
    if (tool === "text") {
      finishText();
      setText({ point: start, value: "" });
      input.current?.focus({ preventScroll: true });
      return;
    }
    layer.focus({ preventScroll: true });
    if (tool === "select" || tool === "erase") {
      index = hit(start);
      if (tool === "select") setSelected(index < 0 ? undefined : index);
      if (index < 0) return;
      if (tool === "erase") {
        commit(items.filter((_, position) => position !== index));
        return;
      }
      item = items[index];
    } else if (tool === "stroke") {
      item = { kind: "stroke", points: [start], thickness, color };
    } else {
      item = { kind: tool, area: cropBetween(start, start), thickness, color };
    }
    layer.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, start, item, index };
    schedulePaint();
  }

  function drag(event: PointerEvent<HTMLCanvasElement>) {
    const active = gesture.current;
    if (active?.pointer !== event.pointerId) return;
    const point = pointAt(event);
    const item = active.item;
    if (active.index !== undefined) {
      const context = event.currentTarget.getContext("2d");
      if (context)
        active.item = offsetAnnotation(context, items[active.index], {
          x: point.x - active.start.x,
          y: point.y - active.start.y,
        });
    } else if (item.kind === "stroke") {
      const last = item.points.at(-1)!;
      if (point.x !== last.x || point.y !== last.y) item.points.push(point);
    } else if (item.kind !== "text") {
      item.area = cropBetween(active.start, point);
    }
    schedulePaint();
  }

  function end(event: PointerEvent<HTMLCanvasElement>, apply: boolean) {
    const active = gesture.current;
    if (active?.pointer !== event.pointerId) return;
    if (apply) drag(event);
    gesture.current = null;
    if (apply) {
      if (active.index !== undefined) {
        const point = pointAt(event);
        if (point.x !== active.start.x || point.y !== active.start.y)
          update(active.index, active.item);
      } else if (
        active.item.kind === "stroke" ||
        (active.item.kind !== "text" && active.item.area.width > 0 && active.item.area.height > 0)
      ) {
        commit([...items, active.item]);
      }
    }
    schedulePaint();
  }

  function layoutText() {
    const context = canvas.current?.getContext("2d");
    const { width, height } = frameSize;
    if (!text || !context || !width || !height) return;
    const shortSide = Math.min(width, height);
    const item: Extract<ImageAnnotation, { kind: "text" }> = {
      kind: "text",
      point: text.point,
      text: text.value.trim(),
      color,
      size: 23 / shortSide,
    };
    const box = annotationBounds(context, item);
    if (box.width > 0.96) item.size *= 0.96 / box.width;
    const fitted = annotationBounds(context, item);
    const inputWidth = Math.max(6, Math.ceil(fitted.width * width) + 4);
    item.point = {
      x: Math.max(0, Math.min(text.point.x, 1 - inputWidth / width)),
      y: Math.max(0, Math.min(text.point.y, 1 - fitted.height)),
    };
    return { item, inputWidth, fontSize: item.size * shortSide };
  }

  const inline = layoutText();

  function withText() {
    return inline?.item.text ? [...items, inline.item] : items;
  }

  function finishText() {
    const next = withText();
    if (next !== items) commit(next);
    setText(undefined);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.target instanceof HTMLInputElement) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && key === "z") {
      event.preventDefault();
      stepHistory(event.shiftKey ? 1 : -1);
      return;
    }
    if (event.target !== canvas.current) return;
    if (tool === "text" && key === "enter") setText({ point: { x: 0.5, y: 0.5 }, value: "" });
    if (tool === "select" && key === "enter" && items.length) {
      setSelected(selected === undefined ? 0 : (selected + 1) % items.length);
    }
    if (selected === undefined) return;
    if (key === "delete" || key === "backspace") {
      event.preventDefault();
      commit(items.filter((_, index) => index !== selected));
      setSelected(undefined);
    }
    const movements: Record<string, ImagePoint> = {
      arrowleft: { x: -1, y: 0 },
      arrowright: { x: 1, y: 0 },
      arrowup: { x: 0, y: -1 },
      arrowdown: { x: 0, y: 1 },
    };
    const delta = movements[key];
    const layer = canvas.current;
    const context = layer?.getContext("2d");
    if (delta && layer && context) {
      event.preventDefault();
      const distance = event.shiftKey ? 10 : 1;
      update(
        selected,
        offsetAnnotation(context, items[selected], {
          x: (delta.x * distance) / layer.clientWidth,
          y: (delta.y * distance) / layer.clientHeight,
        }),
      );
    }
  }

  return (
    <>
      <canvas
        ref={canvas}
        className="image-annotation-layer"
        data-tool={tool}
        data-selected={selected !== undefined || undefined}
        tabIndex={0}
        aria-label={translate("图片标注画布", "Image annotation canvas")}
        onKeyDown={onKeyDown}
        onPointerDown={start}
        onPointerMove={drag}
        onPointerUp={(event) => end(event, true)}
        onPointerCancel={(event) => end(event, false)}
        onLostPointerCapture={(event) => end(event, false)}
      />
      {text && inline && (
        <input
          ref={input}
          className="image-annotation-text"
          data-inline-image-editor
          type="text"
          aria-label={translate("标注文本", "Annotation text")}
          maxLength={120}
          spellCheck={false}
          style={{
            left: `${inline.item.point.x * 100}%`,
            top: `${inline.item.point.y * 100}%`,
            width: inline.inputWidth,
            fontSize: inline.fontSize,
            color,
          }}
          value={text.value}
          onChange={(event) => setText({ ...text, value: event.target.value })}
          onBlur={finishText}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter" || event.key === "Escape") {
              event.preventDefault();
              if (event.key === "Enter") finishText();
              else setText(undefined);
              requestAnimationFrame(() => canvas.current?.focus({ preventScroll: true }));
            }
          }}
        />
      )}
      {createPortal(
        <div
          className="image-viewer-tools image-annotation-tools"
          role="group"
          aria-label={translate("标注工具", "Annotation tool")}
          onKeyDown={onKeyDown}
        >
          {annotationTools().map(([id, label, Icon]) => (
            <ToolIconButton
              key={id}
              tooltip={label}
              tooltipSide="top"
              aria-pressed={tool === id}
              onClick={() => selectTool(id)}
            >
              <Icon size={17} aria-hidden="true" />
            </ToolIconButton>
          ))}
          <Tooltip label={translate("标注颜色", "Annotation Color")} side="top">
            <input
              className="image-annotation-color"
              type="color"
              aria-label={translate("标注颜色", "Annotation Color")}
              value={selected === undefined ? color : items[selected].color}
              onChange={(event) => {
                const next = event.target.value;
                setColor(next);
                if (selected !== undefined) update(selected, { ...items[selected], color: next });
              }}
            />
          </Tooltip>
          <ToolIconButton
            tooltip={translate("擦除标注", "Erase annotation")}
            tooltipSide="top"
            aria-pressed={tool === "erase"}
            onClick={() => selectTool("erase")}
          >
            <Eraser size={17} aria-hidden="true" />
          </ToolIconButton>
          <span className="image-viewer-divider" aria-hidden="true" />
          <ToolIconButton
            tooltip={translate("撤销标注", "Undo annotation")}
            tooltipSide="top"
            disabled={!history.cursor}
            onClick={() => stepHistory(-1)}
          >
            <Undo2 size={17} aria-hidden="true" />
          </ToolIconButton>
          <ToolIconButton
            tooltip={translate("重做标注", "Redo annotation")}
            tooltipSide="top"
            disabled={history.cursor === history.versions.length - 1}
            onClick={() => stepHistory(1)}
          >
            <Redo2 size={17} aria-hidden="true" />
          </ToolIconButton>
          <ToolIconButton
            className="image-annotation-save"
            tooltip={translate("保存标注", "Save Tags")}
            tooltipSide="top"
            onClick={() => onSave(withText())}
          >
            {translate("保存", "Save")}
          </ToolIconButton>
          <ToolIconButton
            tooltip={translate("取消标注", "Cancel annotation")}
            tooltipSide="top"
            onClick={onCancel}
          >
            <X size={17} aria-hidden="true" />
          </ToolIconButton>
        </div>,
        toolbarHost,
      )}
    </>
  );
}
