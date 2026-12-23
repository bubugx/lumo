import { useEffect, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { RenderedShareSelection } from "./conversation-share";

type Selection = {
  id: string;
  left: number;
  top: number;
  rendered: RenderedShareSelection;
  range: Range;
};

function shareRow(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    "[data-share-row]",
  );
}

export function hasShareTextSelection(id: string) {
  const selection = window.getSelection();
  return !!(
    selection?.rangeCount &&
    !selection.isCollapsed &&
    (shareRow(selection.getRangeAt(0).startContainer)?.dataset.shareRow === id ||
      shareRow(selection.getRangeAt(0).endContainer)?.dataset.shareRow === id)
  );
}

function messageBody(node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  if (!element?.closest("button, [role=button], [aria-hidden=true]")) {
    return element?.closest<HTMLElement>("[data-message-body]");
  }
}

function renderedSelection(host: HTMLElement, range: Range): RenderedShareSelection {
  const parts = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const pieces: string[] = [];
  let node = parts.root.nodeType === Node.TEXT_NODE ? parts.root : parts.nextNode();
  for (; node; node = parts.nextNode()) {
    if (!range.intersectsNode(node) || !messageBody(node)) continue;
    pieces.push(
      node.textContent!.slice(
        node === range.startContainer ? range.startOffset : 0,
        node === range.endContainer ? range.endOffset : undefined,
      ),
    );
  }
  const prefix = document.createRange();
  prefix.selectNodeContents(host);
  prefix.setEnd(range.startContainer, range.startOffset);
  const suffix = document.createRange();
  suffix.selectNodeContents(host);
  suffix.setStart(range.endContainer, range.endOffset);
  return { pieces, prefix: prefix.toString().slice(-64), suffix: suffix.toString().slice(0, 64) };
}

export function ShareSelection({
  host,
  onEdit,
  highlight = false,
  className,
  style,
}: {
  host: RefObject<HTMLElement | null>;
  onEdit: (id: string, rendered: RenderedShareSelection, mode: "mask" | "keep") => boolean | void;
  highlight?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const [selection, setSelection] = useState<Selection>();
  useEffect(
    () => () => {
      if (highlight) CSS.highlights?.delete("share-annotation");
    },
    [highlight],
  );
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
        const text = shareRow(range.startContainer);
        const id = text?.dataset.shareRow;
        if (
          !text ||
          !id ||
          !root.contains(text) ||
          text !== shareRow(range.endContainer) ||
          !messageBody(range.startContainer) ||
          !messageBody(range.endContainer)
        )
          return setSelection(undefined);
        const position = range.getBoundingClientRect();
        const viewport = text
          .closest("[data-share-scroll], .conversation-scroll")
          ?.getBoundingClientRect();
        if (
          !position.height ||
          (viewport && (position.bottom < viewport.top || position.top > viewport.bottom))
        )
          return setSelection(undefined);
        const top =
          position.top >= (viewport?.top ?? 0) + 44
            ? position.top - 42
            : Math.min(position.bottom + 4, window.innerHeight - 44);
        setSelection({
          id,
          range: range.cloneRange(),
          rendered: renderedSelection(text, range),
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
    const edited = onEdit(selection.id, selection.rendered, mode);
    if (edited !== false && highlight && typeof Highlight !== "undefined" && CSS.highlights) {
      const ranges = CSS.highlights.get("share-annotation") ?? new Highlight();
      ranges.add(selection.range);
      CSS.highlights.set("share-annotation", ranges);
    }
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
