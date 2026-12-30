import { useLayoutEffect, useRef, useState } from "react";
import { Modal } from "./dialog";
import { uiText } from "./locale.ts";
import { PreviewHeader } from "./preview-header";

const scales = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
const fitScale = scales.indexOf(1);
const padding = 16;

export type MermaidPreviewProps = {
  svg: string;
  width: number;
  height: number;
  onClose: () => void;
};

export function MermaidPreview({ svg, width, height, onClose }: MermaidPreviewProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined);
  const center = useRef({ x: 0.5, y: 0.5 });
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(fitScale);
  const scale = scales[zoom];
  const fit = Math.max(
    0,
    Math.min((bounds.width - padding * 2) / width, (bounds.height - padding * 2) / height),
  );
  const image = { width: width * fit * scale, height: height * fit * scale };
  const canPan =
    image.width + padding * 2 > bounds.width + 1 || image.height + padding * 2 > bounds.height + 1;

  useLayoutEffect(() => {
    const view = viewport.current!;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = view;
      setBounds((size) =>
        size.width === width && size.height === height ? size : { width, height },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const view = viewport.current!;
    view.scrollTo(
      center.current.x * view.scrollWidth - view.clientWidth / 2,
      center.current.y * view.scrollHeight - view.clientHeight / 2,
    );
  }, [image.width, image.height]);

  function changeZoom(next: number) {
    const view = viewport.current!;
    center.current =
      next === fitScale
        ? { x: 0.5, y: 0.5 }
        : {
            x: (view.scrollLeft + view.clientWidth / 2) / view.scrollWidth,
            y: (view.scrollTop + view.clientHeight / 2) / view.scrollHeight,
          };
    setZoom(next);
  }

  const title = uiText("流程图预览", "Diagram preview");
  return (
    <Modal
      title={title}
      className="lumo-mermaid-preview"
      onClose={onClose}
      initialFocus=".lumo-mermaid-preview-viewport"
      header={
        <PreviewHeader
          title={<h2>{title}</h2>}
          scale={scale}
          minScale={scales[0]}
          maxScale={scales.at(-1)!}
          labels={{
            actions: uiText("流程图操作", "Diagram actions"),
            zoomOut: uiText("缩小流程图", "Zoom out diagram"),
            zoomIn: uiText("放大流程图", "Zoom in diagram"),
            close: uiText("关闭窗口", "Close dialog"),
          }}
          onZoom={(direction) => changeZoom(zoom + direction)}
          onFit={() => changeZoom(fitScale)}
          onClose={onClose}
        />
      }
    >
      <div
        ref={viewport}
        className="lumo-mermaid-preview-viewport"
        role="region"
        aria-label={uiText("流程图画布", "Diagram canvas")}
        tabIndex={0}
        data-pan={canPan || undefined}
        onPointerDown={(event) => {
          if (!canPan || event.button !== 0 || event.pointerType !== "mouse") return;
          const view = event.currentTarget;
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            left: view.scrollLeft,
            top: view.scrollTop,
          };
          view.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start)
            event.currentTarget.scrollTo(
              start.left + start.x - event.clientX,
              start.top + start.y - event.clientY,
            );
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
        }}
      >
        <div className="lumo-mermaid-preview-stage" style={{ padding }}>
          <div
            className="lumo-mermaid-preview-art"
            role="img"
            aria-label={uiText("Mermaid 流程图", "Mermaid diagram")}
            style={image}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      </div>
    </Modal>
  );
}
