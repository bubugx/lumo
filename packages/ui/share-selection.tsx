import { uiText, useUiLocale } from "./locale.ts";
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  shareMaskRanges,
  shareMasksInSelection,
  sharePreviewText,
  shareSelectionInSource,
  type DraftMessage,
  type RenderedShareSelection,
  type TextSelection,
  type useShareDraft,
} from "./conversation-share";

type Menu = {
  id: string;
  left: number;
  top: number;
} & (
  | { kind: "selection"; rendered: RenderedShareSelection }
  | { kind: "hover" | "click"; mask: TextSelection }
);
type MaskFragment = { mask: TextSelection; range: Range };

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
  if (!element?.closest("button, [role=button], [aria-hidden=true], [data-share-exclude]")) {
    return element?.closest<HTMLElement>("[data-message-body]");
  }
}

function bodyText(row: HTMLElement) {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; offset: number }[] = [];
  let text = "";
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!messageBody(node) || shareRow(node) !== row) continue;
    nodes.push({ node, offset: text.length });
    text += node.data;
  }
  return { nodes, text };
}

function withContext(text: string, start: number, end: number, pieces = [text.slice(start, end)]) {
  return {
    pieces,
    prefix: text.slice(Math.max(0, start - 64), start),
    suffix: text.slice(end, end + 64),
  };
}

function renderedSelection(row: HTMLElement, range: Range) {
  const { nodes, text } = bodyText(row);
  const pieces: string[] = [];
  let start: number | undefined;
  let end = 0;
  for (const { node, offset } of nodes) {
    if (!range.intersectsNode(node)) continue;
    const left = node === range.startContainer ? range.startOffset : 0;
    const right = node === range.endContainer ? range.endOffset : node.length;
    if (left >= right) continue;
    start ??= offset + left;
    end = offset + right;
    pieces.push(node.data.slice(left, right));
  }
  if (start === undefined) return;
  return withContext(text, start, end, pieces);
}

function maskFragments(
  root: HTMLElement,
  draft: ReadonlyMap<string, DraftMessage>,
  preview: boolean,
) {
  const rows = new Map<HTMLElement, MaskFragment[]>();
  for (const row of root.querySelectorAll<HTMLElement>("[data-share-row]")) {
    const message = draft.get(row.dataset.shareRow!);
    if (!message?.included || !message.masks.length) continue;
    const source = preview ? sharePreviewText(message) : message.text;
    const fragments: MaskFragment[] = [];
    rows.set(row, fragments);
    const { nodes, text } = bodyText(row);
    const mark = (node: Text, start: number, end: number, mask: TextSelection) => {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      fragments.push({ range, mask });
    };
    // A redacted address or a kept excerpt can change the rest of the same text node.
    const unresolved = [];
    for (const displayed of shareMaskRanges(message, preview)) {
      const { start, end, mask } = displayed;
      const span =
        source === text
          ? displayed
          : shareSelectionInSource(
              text,
              withContext(source, start, end),
              preview ? false : "source",
            );
      const part =
        span &&
        nodes.find(({ node, offset }) => offset <= span.start && span.end <= offset + node.length);
      if (span && part) mark(part.node, span.start - part.offset, span.end - part.offset, mask);
      else unresolved.push(displayed);
    }
    if (!unresolved.length) continue;
    for (const { node, offset } of nodes) {
      const piece = node.data.trim();
      if (!piece) continue;
      const start = offset + node.data.indexOf(piece);
      const end = start + piece.length;
      const span = shareSelectionInSource(source, withContext(text, start, end), false);
      if (!span) continue;
      for (const displayed of unresolved) {
        const left = Math.max(span.start, displayed.start);
        const right = Math.min(span.end, displayed.end);
        if (left >= right) continue;
        const delta = start - offset - span.start;
        mark(node, left + delta, right + delta, displayed.mask);
      }
    }
  }
  return rows;
}

function menuPosition(row: HTMLElement, anchor: DOMRect) {
  const viewport = row
    .closest("[data-share-scroll], .conversation-scroll")
    ?.getBoundingClientRect();
  if (
    !anchor.height ||
    (viewport && (anchor.bottom < viewport.top || anchor.top > viewport.bottom))
  )
    return;
  return {
    left: Math.max(8, Math.min(anchor.left, window.innerWidth - 192)),
    top:
      anchor.top >= (viewport?.top ?? 0) + 44
        ? anchor.top - 42
        : Math.min(anchor.bottom + 4, window.innerHeight - 44),
  };
}

export function ShareSelection({
  host,
  draft,
  preview = false,
  className,
  style,
}: {
  host: RefObject<HTMLElement | null>;
  draft: Pick<ReturnType<typeof useShareDraft>, "byId" | "editRendered" | "unmask" | "working">;
  preview?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  useUiLocale();
  const [menu, setMenu] = useState<Menu>();
  const toolbar = useRef<HTMLDivElement>(null);
  const fragments = useRef(new Map<HTMLElement, MaskFragment[]>());
  const { byId, working } = draft;
  useEffect(() => {
    const root = host.current;
    if (!root || !Array.from(byId.values()).some((row) => row.included && row.masks.length)) return;
    const name = preview ? "share-preview-annotation" : "share-annotation";
    const marks = typeof Highlight !== "undefined" && CSS.highlights ? new Highlight() : undefined;
    const draw = () => {
      fragments.current = maskFragments(root, byId, preview);
      if (!marks) return;
      marks.clear();
      for (const spans of fragments.current.values()) {
        for (const { range } of spans) marks.add(range);
      }
    };
    draw();
    if (marks) CSS.highlights.set(name, marks);
    const observer = new MutationObserver(draw);
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      fragments.current.clear();
      if (marks && CSS.highlights.get(name) === marks) CSS.highlights.delete(name);
    };
  }, [host, byId, preview]);
  useEffect(() => {
    const root = host.current;
    if (!root || working) return;
    let frame = 0;
    let dismiss = 0;
    let selecting = false;
    const clearSelectionMenu = () =>
      setMenu((current) => (current?.kind === "selection" ? undefined : current));
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (selecting || root.closest("[inert]")) return;
        const active = window.getSelection();
        if (!active?.rangeCount || active.isCollapsed) return clearSelectionMenu();
        const range = active.getRangeAt(0);
        const text = shareRow(range.startContainer);
        const id = text?.dataset.shareRow;
        const body = messageBody(range.startContainer);
        if (
          !text ||
          !id ||
          !root.contains(text) ||
          text !== shareRow(range.endContainer) ||
          !body ||
          body !== messageBody(range.endContainer)
        )
          return clearSelectionMenu();
        const rendered = renderedSelection(text, range);
        const position = menuPosition(text, range.getBoundingClientRect());
        if (!rendered || !position) return clearSelectionMenu();
        setMenu({ kind: "selection", id, rendered, ...position });
      });
    };
    const down = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || toolbar.current?.contains(event.target)) return;
      selecting = root.contains(event.target);
      setMenu(undefined);
    };
    const up = () => {
      selecting = false;
      update();
    };
    const atPoint = (event: MouseEvent) => {
      if (!(event.target instanceof Node) || !messageBody(event.target)) return;
      const row = shareRow(event.target);
      const id = row?.dataset.shareRow;
      if (!row || !id) return;
      for (const { range, mask } of fragments.current.get(row) ?? []) {
        for (const rect of range.getClientRects()) {
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            continue;
          const position = menuPosition(row, rect);
          if (position) return { id, mask, ...position };
        }
      }
    };
    const click = (event: MouseEvent) => {
      if (event.detail === 0 || window.getSelection()?.isCollapsed === false) return;
      const target = atPoint(event);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu({ kind: "click", ...target });
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || selecting || !fragments.current.size) return;
      window.clearTimeout(dismiss);
      if (event.target instanceof Node && toolbar.current?.contains(event.target)) return;
      const target = atPoint(event);
      if (target && window.getSelection()?.isCollapsed !== false) {
        setMenu((current) =>
          !current || current.kind === "hover" ? { kind: "hover", ...target } : current,
        );
        return;
      }
      dismiss = window.setTimeout(() => {
        setMenu((current) => (current?.kind === "hover" ? undefined : current));
      }, 220);
    };
    const reposition = () => {
      setMenu((current) => (current?.kind === "selection" ? current : undefined));
      update();
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointermove", move);
    root.addEventListener("click", click, true);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(dismiss);
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointermove", move);
      root.removeEventListener("click", click, true);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [host, working]);
  if (!menu || working) return null;
  const row = byId.get(menu.id);
  let masks: TextSelection[] = [];
  if (menu.kind === "selection") {
    if (row?.masks.length) {
      const selection = shareSelectionInSource(
        preview ? sharePreviewText(row) : row.text,
        menu.rendered,
      );
      if (selection) masks = shareMasksInSelection(row, selection, preview);
    }
  } else {
    if (!row?.masks.includes(menu.mask)) return null;
    masks = [menu.mask];
  }
  function clear() {
    window.getSelection()?.removeAllRanges();
    setMenu(undefined);
  }
  function apply(mode: "mask" | "keep") {
    if (menu?.kind !== "selection") return;
    draft.editRendered(menu.id, menu.rendered, mode, preview);
    clear();
  }
  return createPortal(
    <div
      ref={toolbar}
      className={className}
      style={{ ...style, position: "fixed", left: menu.left, top: menu.top }}
      role="group"
      aria-label={
        masks.length
          ? uiText("处理遮盖内容", "Manage redaction")
          : uiText("处理选中文字", "Manage selected text")
      }
      onPointerDown={(event) => event.preventDefault()}
    >
      {masks.length ? (
        <button
          type="button"
          onClick={() => {
            draft.unmask(menu.id, masks);
            clear();
          }}
        >
          {uiText("取消遮盖", "Remove redaction")}
        </button>
      ) : (
        <>
          <button type="button" onClick={() => apply("mask")}>
            {uiText("遮盖", "Redact")}
          </button>
          <button type="button" onClick={() => apply("keep")}>
            {uiText("仅保留选区", "Keep selection only")}
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
