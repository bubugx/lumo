import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  historyIndexAt,
  historyOffsets,
  historyViewportRange,
  historyWindowStart,
} from "../lib/history-window";
import { useMessageFocus } from "../lib/message-focus";
import type { TextReference } from "../lib/text-references";
import type { Session } from "../lib/types";
import { MessageView } from "./Message";
import { MessageSelection } from "./MessageSelection";
import { TeamPreparation } from "./TeamProgress";

export const MessageHistory = memo(function MessageHistory({
  session,
  onReference,
}: {
  session: Session;
  onReference: (reference: TextReference) => void;
}) {
  const { messages } = session;
  const host = useRef<HTMLDivElement>(null);
  const topSpacer = useRef<HTMLDivElement>(null);
  const bottomSpacer = useRef<HTMLDivElement>(null);
  const measured = useRef(new Map<string, number>());
  const [width, setWidth] = useState(850);
  const [range, setRange] = useState(() => ({
    first: historyWindowStart(messages),
    end: Infinity,
  }));
  const focus = useMessageFocus((state) => (state.sessionId === session.id ? state.messageId : ""));
  const indices = useMemo(
    () => new Map(messages.map((message, index) => [message.id, index])),
    [messages],
  );
  const target = focus ? indices.get(focus) : undefined;
  const offsets = historyOffsets(messages, measured.current, width);
  const last = messages.length;
  const focused =
    target === undefined ? range : historyViewportRange(offsets, offsets[target], 800);
  const first = Math.min(focused.first, Math.max(0, last - 2));
  const end = Math.min(last, focused.end);
  const anchor = useRef<{ id: string; top: number } | "bottom" | undefined>(undefined);
  const pointerRow = useRef<string | undefined>(undefined);
  const updateRange = useRef<() => void>(() => {});
  const indexOf = (node: Node | null | undefined) => {
    const row = (node instanceof Element ? node : node?.parentElement)?.closest("article.message");
    return row && row.parentElement === host.current ? indices.get(row.id.slice(8)) : undefined;
  };

  updateRange.current = () => {
    const top = topSpacer.current;
    const bottom = bottomSpacer.current;
    const viewport = host.current?.closest<HTMLElement>(".conversation-scroll");
    if (!top || !bottom || !viewport || !viewport.clientHeight || !viewport.clientWidth) return;
    const viewportTop = viewport.getBoundingClientRect().top;
    const before = top.getBoundingClientRect();
    const after = bottom.getBoundingClientRect();
    const height = viewport.clientHeight;
    const atEnd = viewport.scrollHeight - viewport.scrollTop - height < 2;
    const forward = end < last && after.top - viewportTop - height < 2300;
    const backward = first > 0 && viewportTop - before.bottom < 2300;
    if (!forward && !backward && end - first < 96) return;

    const currentOffsets = historyOffsets(messages, measured.current, width);
    const rows = host.current!.children;
    let low = 1;
    let high = end - first + 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (rows[middle].getBoundingClientRect().bottom <= viewportTop) low = middle + 1;
      else high = middle;
    }
    const row = rows[low];
    const visible =
      row.getBoundingClientRect().top < viewportTop + height ? indexOf(row) : undefined;
    const estimate = currentOffsets[first] + viewportTop - before.bottom;
    const index = visible ?? historyIndexAt(currentOffsets, estimate);
    const position =
      visible === undefined
        ? estimate
        : currentOffsets[index] + viewportTop - row.getBoundingClientRect().top;
    let next = historyViewportRange(currentOffsets, position, height);
    if (atEnd) next = { first: Math.min(next.first, historyWindowStart(messages)), end: Infinity };

    // Rows spanning a DOM selection need to stay mounted for native copy and references.
    const selection = window.getSelection();
    const pinned = [
      pointerRow.current ? indices.get(pointerRow.current) : undefined,
      indexOf(document.activeElement),
    ];
    if (selection && !selection.isCollapsed)
      pinned.push(indexOf(selection.anchorNode), indexOf(selection.focusNode));
    for (const keep of pinned)
      if (keep !== undefined) {
        next.first = Math.min(next.first, keep);
        next.end = Math.max(next.end, keep + 1);
      }
    if (first === next.first && end === Math.min(last, next.end)) return;
    anchor.current = atEnd
      ? "bottom"
      : {
          id: messages[index].id,
          top:
            visible === undefined
              ? currentOffsets[index] - position
              : row.getBoundingClientRect().top - viewportTop,
        };
    flushSync(() => setRange(next));
  };

  useLayoutEffect(() => {
    const node = host.current;
    const viewport = node?.closest<HTMLElement>(".conversation-scroll");
    if (!node || !viewport) return;
    const scroll = () => updateRange.current();
    const startSelection = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      const row = target.closest(".markdown, .message-changes")?.closest("article.message");
      pointerRow.current = row?.parentElement === node ? row.id.slice(8) : undefined;
    };
    const stopSelection = () => {
      pointerRow.current = undefined;
    };
    const resize = new ResizeObserver(() => {
      if (node.clientWidth > 0) setWidth(node.clientWidth);
    });
    resize.observe(node);
    viewport.addEventListener("scroll", scroll, { passive: true });
    node.addEventListener("pointerdown", startSelection);
    window.addEventListener("pointerup", stopSelection);
    window.addEventListener("pointercancel", stopSelection);
    return () => {
      resize.disconnect();
      viewport.removeEventListener("scroll", scroll);
      node.removeEventListener("pointerdown", startSelection);
      window.removeEventListener("pointerup", stopSelection);
      window.removeEventListener("pointercancel", stopSelection);
    };
  }, []);

  useLayoutEffect(() => {
    if (target !== undefined) setRange(focused);
  }, [target]);

  useLayoutEffect(() => {
    const node = host.current;
    const viewport = node?.closest<HTMLElement>(".conversation-scroll");
    if (!node || !viewport) return;
    const rows = Array.from(node.querySelectorAll<HTMLElement>(":scope > .message"));
    const measure = (row: HTMLElement) => {
      const height = row.getBoundingClientRect().height;
      if (height > 0) measured.current.set(row.id.slice(8), height + 30);
    };
    const resize = new ResizeObserver((entries) =>
      entries.forEach((entry) => measure(entry.target as HTMLElement)),
    );
    for (const row of rows) {
      measure(row);
      resize.observe(row);
    }
    const previous = anchor.current;
    anchor.current = undefined;
    if (previous === "bottom") viewport.scrollTop = viewport.scrollHeight;
    else if (previous) {
      const row = rows.find((row) => row.id === `message-${previous.id}`);
      if (row)
        viewport.scrollTop +=
          row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - previous.top;
    }
    return () => resize.disconnect();
  }, [messages[first]?.id, messages[end - 1]?.id, first, end]);

  return (
    <div className="messages message-history" ref={host}>
      <MessageSelection host={host} sessionId={session.id} onReference={onReference} />
      <div ref={topSpacer} aria-hidden="true" style={{ height: offsets[first] }} />
      {messages.slice(first, end).map((message) => (
        <MessageView key={message.id} message={message} sessionId={session.id} />
      ))}
      <div ref={bottomSpacer} aria-hidden="true" style={{ height: offsets[last] - offsets[end] }} />
      <TeamPreparation session={session} />
    </div>
  );
});
