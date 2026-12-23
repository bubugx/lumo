import { useEffect, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { TextSelection } from "./conversation-share";

type Selection = TextSelection & { id: string; left: number; top: number };

function shareTextNode(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    "[data-share-text]",
  );
}

export function hasShareTextSelection(id: string) {
  const selection = window.getSelection();
  return !!(
    selection?.anchorNode &&
    !selection.isCollapsed &&
    shareTextNode(selection.anchorNode)?.dataset.shareText === id
  );
}

export function ShareSelection({
  host,
  onEdit,
  className,
  style,
}: {
  host: RefObject<HTMLElement | null>;
  onEdit: (id: string, selection: TextSelection, mode: "mask" | "keep") => void;
  className?: string;
  style?: CSSProperties;
}) {
  const [selection, setSelection] = useState<Selection>();
  useEffect(() => {
    const root = host.current;
    if (!root) return;
    let frame = 0;
    let selecting = false;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (selecting) return;
        const active = window.getSelection();
        if (!active?.rangeCount || active.isCollapsed) return setSelection(undefined);
        const range = active.getRangeAt(0);
        const text = shareTextNode(range.startContainer);
        const id = text?.dataset.shareText;
        if (!text || !id || !root.contains(text) || text !== shareTextNode(range.endContainer))
          return setSelection(undefined);
        const position = range.getBoundingClientRect();
        const viewport = text.closest("[data-share-scroll]")?.getBoundingClientRect();
        if (
          !position.height ||
          (viewport && (position.bottom < viewport.top || position.top > viewport.bottom))
        )
          return setSelection(undefined);
        const prefix = document.createRange();
        prefix.selectNodeContents(text);
        prefix.setEnd(range.startContainer, range.startOffset);
        const start = prefix.toString().length;
        const end = start + range.toString().length;
        const top =
          position.top >= (viewport?.top ?? 0) + 44
            ? position.top - 42
            : Math.min(position.bottom + 4, window.innerHeight - 44);
        setSelection({
          id,
          start,
          end,
          top,
          left: Math.max(8, Math.min(position.left, window.innerWidth - 192)),
        });
      });
    };
    const down = () => {
      selecting = true;
      setSelection(undefined);
    };
    const up = () => {
      selecting = false;
      update();
    };
    document.addEventListener("selectionchange", update);
    root.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", update);
      root.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [host]);
  if (!selection) return null;
  function apply(mode: "mask" | "keep") {
    if (!selection) return;
    onEdit(selection.id, selection, mode);
    window.getSelection()?.removeAllRanges();
    setSelection(undefined);
  }
  return createPortal(
    <div
      className={className}
      style={{ ...style, position: "fixed", left: selection.left, top: selection.top }}
      role="group"
      aria-label="处理选中文字"
      onPointerDown={(event) => event.preventDefault()}
    >
      <button type="button" onClick={() => apply("mask")}>
        遮盖
      </button>
      <button type="button" onClick={() => apply("keep")}>
        仅保留选区
      </button>
    </div>,
    document.body,
  );
}
