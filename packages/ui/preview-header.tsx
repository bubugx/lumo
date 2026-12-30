import { Minus, Plus, X } from "lucide-react";
import type { ReactNode } from "react";
import { uiText, useUiLocale } from "./locale.ts";
import { ToolIconButton } from "./tooltip";
import "./preview-header.css";

export function PreviewHeader({
  title,
  position,
  scale,
  minScale,
  maxScale,
  labels,
  onZoom,
  onFit,
  onClose,
  closeDisabled,
  children,
}: {
  title: ReactNode;
  position?: string;
  scale: number;
  minScale: number;
  maxScale: number;
  labels: { actions: string; zoomOut: string; zoomIn: string; close: string };
  onZoom: (direction: -1 | 1) => void;
  onFit: () => void;
  onClose: () => void;
  closeDisabled?: boolean;
  children?: ReactNode;
}) {
  useUiLocale();
  const fitLabel = uiText("适合窗口", "Fit Window");
  return (
    <header className="image-viewer-header">
      <div className="image-viewer-title">
        {title}
        {position && (
          <span className="image-viewer-position" role="status" aria-live="polite">
            {position}
          </span>
        )}
      </div>
      <div className="image-viewer-actions" role="group" aria-label={labels.actions}>
        <ToolIconButton
          className="icon-button"
          tooltip={labels.zoomOut}
          disabled={scale <= minScale}
          onClick={() => onZoom(-1)}
        >
          <Minus size={16} aria-hidden="true" />
        </ToolIconButton>
        <ToolIconButton className="image-viewer-fit" tooltip={fitLabel} onClick={onFit}>
          {Math.abs(scale - 1) > 0.001 ? `${Math.round(scale * 100)}%` : fitLabel}
        </ToolIconButton>
        <ToolIconButton
          className="icon-button"
          tooltip={labels.zoomIn}
          disabled={scale >= maxScale}
          onClick={() => onZoom(1)}
        >
          <Plus size={16} aria-hidden="true" />
        </ToolIconButton>
        {children}
        <ToolIconButton
          className="icon-button"
          tooltip={labels.close}
          disabled={closeDisabled}
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </ToolIconButton>
      </div>
    </header>
  );
}
