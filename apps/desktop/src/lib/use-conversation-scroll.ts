import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createConversationScroll } from "@lumo/ui/conversation-scroll";
import { useMessageFocus } from "./message-focus";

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
    const current = createConversationScroll(scroll.current, content.current, {
      rowSelector: ".messages > .message",
      readingSelector: "[data-conversation-reading]",
      onChange: (position) => setAtBottom(position.follow),
    });
    controller.current = current;
    return () => {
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
    if (focus.sessionId !== sessionId || !focus.messageId) return;
    const element = scroll.current?.querySelector<HTMLElement>(
      `article.message[data-message-id="${CSS.escape(focus.messageId)}"]`,
    );
    if (!element) return;
    controller.current?.focus(element);
    useMessageFocus.setState({ sessionId: "", messageId: "" });
  }, [sessionId, focus.revision, messages]);
  const pause = useCallback(() => controller.current?.pause(), []);
  return { scroll, content, atBottom, pause, bottom: () => controller.current?.bottom() };
}
