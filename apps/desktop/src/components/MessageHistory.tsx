import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  reconcileConversationScroll,
  preserveConversationScroll,
} from "@lumo/ui/conversation-scroll";
import {
  historyIndexAt,
  historyOffsets,
  historyViewportRange,
  historyWindowStart,
} from "../lib/history-window";
import { useMessageFocus } from "../lib/message-focus";
import { diagnostic } from "../lib/diagnostics";
import type { TextReference } from "../lib/text-references";
import type { Message, Session } from "../lib/types";
import { computerObjectId } from "../lib/computer-identity";
import { useConversationSource } from "../lib/conversation-source";
import { MessageView } from "./Message";
import { MessageSelection } from "./MessageSelection";
import { TeamPreparation } from "./TeamProgress";
import { visibleConversationMessages } from "@lumo/protocol/message-text";

export const MessageHistory = memo(function MessageHistory({
  session,
  onReference,
  onSideReference,
  sideDisabled,
  delegatedWork,
  footer,
}: {
  session: Session;
  onReference: (reference: TextReference) => void;
  onSideReference?: (reference: TextReference) => void;
  sideDisabled?: boolean;
  delegatedWork?: (message: Message) => ReactNode;
  footer?: ReactNode;
}) {
  const source = useConversationSource();
  const { messages, assignments } = useMemo(() => {
    const visible = visibleConversationMessages(session.messages);
    const assignments = new Map<string, Message[]>();
    if (source) return { messages: visible, assignments };
    const replies = new Map<string, string>();
    for (const message of visible)
      if (message.role === "assistant" && message.runId) replies.set(message.runId, message.id);
    const messages = visible.filter((message) => {
      const run = message.role === "system" && message.sessionAssignment?.sourceRunId;
      const reply = run ? replies.get(run) : undefined;
      if (!reply) return true;
      const receipts = assignments.get(reply);
      if (receipts) receipts.push(message);
      else assignments.set(reply, [message]);
      return false;
    });
    return { messages, assignments };
  }, [session.messages, source]);
  const host = useRef<HTMLDivElement>(null);
  const topSpacer = useRef<HTMLDivElement>(null);
  const bottomSpacer = useRef<HTMLDivElement>(null);
  const measured = useRef(new Map<string, number>());
  const [geometryRevision, setGeometryRevision] = useState(0);
  const [width, setWidth] = useState(850);
  const [range, setRange] = useState<{
    first: number;
    end: number;
    firstId?: string;
    retainedId?: string;
  }>(() => ({ first: historyWindowStart(messages), end: Infinity, firstId: messages[0]?.id }));
  const focus = useMessageFocus((state) => (state.sessionId === session.id ? state.messageId : ""));
  const indices = useMemo(
    () => new Map(messages.map((message, index) => [message.id, index])),
    [messages],
  );
  const target = focus ? indices.get(focus) : undefined;
  const offsets = useMemo(
    () => historyOffsets(messages, measured.current, width),
    [messages, width, geometryRevision],
  );
  const last = messages.length;
  const prepended = indices.get(range.firstId || "") || 0;
  const focused =
    target === undefined
      ? { first: range.first + prepended, end: range.end + prepended }
      : historyViewportRange(offsets, offsets[target], 800);
  const first = Math.min(focused.first, Math.max(0, last - 2));
  const end = Math.min(last, focused.end);
  const retained =
    target === undefined && range.retainedId ? indices.get(range.retainedId) : undefined;
  const pointerRow = useRef<string | undefined>(undefined);
  const lastSlowCommit = useRef(-Infinity);
  const updateRange = useRef<() => void>(() => {});
  const indexOf = (node: Node | null | undefined) => {
    const row = (node instanceof Element ? node : node?.parentElement)?.closest("article.message");
    return row instanceof HTMLElement && row.parentElement === host.current
      ? indices.get(row.dataset.messageId || "")
      : undefined;
  };
  const rowId = (index: number) =>
    `message-${source ? computerObjectId(source.deviceId, messages[index].id) : messages[index].id}`;

  updateRange.current = () => {
    const top = topSpacer.current;
    const bottom = bottomSpacer.current;
    const viewport = host.current?.closest<HTMLElement>(".conversation-scroll");
    if (!last || !top || !bottom || !viewport || !viewport.clientHeight || !viewport.clientWidth)
      return;
    const viewportTop = viewport.getBoundingClientRect().top;
    const before = top.getBoundingClientRect();
    const after = bottom.getBoundingClientRect();
    const height = viewport.clientHeight;
    const atEnd = viewport.scrollHeight - viewport.scrollTop - height < 2;
    const forward = end < last && after.top - viewportTop - height < 2300;
    const backward = first > 0 && viewportTop - before.bottom < 2300;
    const active = indexOf(document.activeElement);
    const retainedId =
      active !== undefined && (active < first || active >= end) ? messages[active].id : undefined;
    if (!forward && !backward && end - first < 96 && range.retainedId === retainedId) return;

    const currentOffsets = historyOffsets(messages, measured.current, width);
    const rows = host.current!.querySelectorAll<HTMLElement>(":scope > article.message");
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (rows[middle].getBoundingClientRect().bottom <= viewportTop) low = middle + 1;
      else high = middle;
    }
    const row = rows[low];
    const rowBounds = row?.getBoundingClientRect();
    const visible = rowBounds && rowBounds.top < viewportTop + height ? indexOf(row) : undefined;
    const estimate = currentOffsets[first] + viewportTop - before.bottom;
    const index = visible ?? historyIndexAt(currentOffsets, estimate);
    const position =
      visible === undefined ? estimate : currentOffsets[index] + viewportTop - rowBounds!.top;
    let next = historyViewportRange(currentOffsets, position, height);
    if (atEnd) next = { first: Math.min(next.first, historyWindowStart(messages)), end: Infinity };

    // Rows spanning a DOM selection need to stay mounted for native copy and references.
    const selection = window.getSelection();
    const pinned = [pointerRow.current ? indices.get(pointerRow.current) : undefined];
    if (selection && !selection.isCollapsed)
      pinned.push(indexOf(selection.anchorNode), indexOf(selection.focusNode));
    for (const keep of pinned)
      if (keep !== undefined) {
        next.first = Math.min(next.first, keep);
        next.end = Math.max(next.end, keep + 1);
      }
    // Keep the focused control itself, rather than mounting every heavy reply
    // between that control and the reader's new position.
    const nextRetainedId =
      active !== undefined && (active < next.first || active >= next.end)
        ? messages[active].id
        : undefined;
    if (
      first === next.first &&
      end === Math.min(last, next.end) &&
      range.retainedId === nextRetainedId
    )
      return;
    preserveConversationScroll(
      viewport,
      atEnd
        ? "bottom"
        : {
            id: rowId(index),
            offset:
              visible === undefined
                ? currentOffsets[index] - position
                : rowBounds!.top - viewportTop,
          },
    );
    const started = performance.now();
    flushSync(() => setRange({ ...next, firstId: messages[0]?.id, retainedId: nextRetainedId }));
    const elapsed = performance.now() - started;
    if (elapsed > 50 && started - lastSlowCommit.current > 30_000) {
      lastSlowCommit.current = started;
      diagnostic("native_ok", "history_window_commit", elapsed);
    }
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
      pointerRow.current =
        row instanceof HTMLElement && row.parentElement === node
          ? row.dataset.messageId
          : undefined;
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
    if (target !== undefined) setRange({ ...focused, firstId: messages[0]?.id });
  }, [target]);

  useLayoutEffect(() => {
    const node = host.current;
    const viewport = node?.closest<HTMLElement>(".conversation-scroll");
    if (!node || !viewport) return;
    const rows = Array.from(node.querySelectorAll<HTMLElement>(":scope > .message"));
    let frame = 0;
    const refresh = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        // Height changes do not necessarily emit scroll events. Recompute the
        // spacers and visible range together, outside ResizeObserver delivery.
        flushSync(() => setGeometryRevision((revision) => revision + 1));
        updateRange.current();
      });
    };
    const measure = (row: HTMLElement) => {
      const height = row.getBoundingClientRect().height;
      const id = row.dataset.messageId;
      if (!id) return;
      if (height > 0 && Math.abs((measured.current.get(id) || 0) - height - 30) > 0.5) {
        measured.current.set(id, height + 30);
        refresh();
      }
    };
    const resize = new ResizeObserver((entries) =>
      entries.forEach((entry) => measure(entry.target as HTMLElement)),
    );
    for (const row of rows) {
      measure(row);
      resize.observe(row);
    }
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [messages[first]?.id, messages[end - 1]?.id, first, end, retained]);

  useLayoutEffect(() => {
    const viewport = host.current?.closest<HTMLElement>(".conversation-scroll");
    if (viewport) reconcileConversationScroll(viewport);
  });

  const rows: ReactNode[] = [];
  const append = (index: number) =>
    rows.push(
      <MessageView
        key={messages[index].id}
        message={messages[index]}
        sessionId={session.id}
        delegatedWork={delegatedWork?.(messages[index])}
        assignmentReceipts={assignments.get(messages[index].id)}
      />,
    );
  const retainedBefore = retained !== undefined && retained < first;
  const retainedAfter = retained !== undefined && retained >= end;
  if (retainedBefore) {
    rows.push(
      <div key="retained-before" aria-hidden="true" style={{ height: offsets[retained] }} />,
    );
    append(retained);
  }
  rows.push(
    <div
      key="history-top"
      ref={topSpacer}
      aria-hidden="true"
      style={{ height: offsets[first] - (retainedBefore ? offsets[retained + 1] : 0) }}
    />,
  );
  for (let index = first; index < end; index++) append(index);
  rows.push(
    <div
      key="history-bottom"
      ref={bottomSpacer}
      aria-hidden="true"
      style={{ height: (retainedAfter ? offsets[retained] : offsets[last]) - offsets[end] }}
    />,
  );
  if (retainedAfter) {
    append(retained);
    rows.push(
      <div
        key="retained-after"
        aria-hidden="true"
        style={{ height: offsets[last] - offsets[retained + 1] }}
      />,
    );
  }
  return (
    <div className="messages message-history" ref={host}>
      <MessageSelection
        host={host}
        sessionId={session.id}
        source={source ? session.name : undefined}
        onReference={onReference}
        onSideReference={onSideReference}
        sideDisabled={sideDisabled}
      />
      {rows}
      {footer}
      {!source && <TeamPreparation session={session} />}
    </div>
  );
});
