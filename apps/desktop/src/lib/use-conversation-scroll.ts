import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createConversationScroll } from "@lumo/ui/conversation-scroll";
import { useMessageFocus } from "./message-focus";
import { useHub } from "./store";

export function useConversationScroll(
  sessionId: string | undefined,
  messages: readonly unknown[] | undefined,
  hidden = false,
) {
  const focus = useMessageFocus();
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const controller = useRef<ReturnType<typeof createConversationScroll>>(undefined);
  const [atBottom, setAtBottom] = useState(true);
  useLayoutEffect(() => {
    if (!scroll.current || !content.current) return;
    const viewport = scroll.current;
    const current = createConversationScroll(viewport, content.current, {
      rowSelector: ".messages > .message",
      readingSelector: "[data-conversation-reading]",
      onChange: ({ follow, height }) => setAtBottom(follow || height <= viewport.clientHeight),
    });
    controller.current = current;
    // The browser may deliver the last scroll event after the pane is hidden.
    const unsubscribe = useHub.subscribe((state, previous) => {
      if (state.page !== previous.page && previous.page === "workbench") current.reconcile();
    });
    return () => {
      unsubscribe();
      current.destroy();
      controller.current = undefined;
    };
  }, [sessionId]);
  useLayoutEffect(() => {
    if (!hidden) controller.current?.reconcile();
    // The observers handle composer height changes. Typing on the same line
    // must not force a layout of the transcript to measure the scroll position.
  }, [hidden, messages]);
  useLayoutEffect(() => {
    if (hidden || focus.sessionId !== sessionId || !focus.messageId) return;
    const element = scroll.current?.querySelector<HTMLElement>(
      `article.message[data-message-id="${CSS.escape(focus.messageId)}"]`,
    );
    if (!element) return;
    const approvalId = typeof focus.target === "object" ? focus.target.approvalId : undefined;
    const target =
      (approvalId &&
        element.querySelector<HTMLElement>(`[data-approval-id="${CSS.escape(approvalId)}"]`)) ||
      element;
    controller.current?.focus(target);
    if (focus.target) target.focus({ preventScroll: true });
    useMessageFocus.setState({ sessionId: "", messageId: "", target: undefined });
  }, [sessionId, focus.revision, messages, hidden]);
  const pause = useCallback(() => controller.current?.pause(), []);
  return { scroll, content, atBottom, pause, bottom: () => controller.current?.bottom() };
}
